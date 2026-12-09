//! Unified Python sidecar (`ai-media-kit`) lifecycle manager and health probes.
//!
//! In packaged releases (`tauri.release.conf.json`), `ai-media-kit` is bundled alongside the
//! executable via Tauri's `bundle.externalBin`. During `tauri dev`, if no compiled sidecar binary
//! exists yet, `SidecarManager` automatically falls back to running `python -m ai_media_kit.main`
//! from `../../ai-media-kit`.
use std::env;
use std::fs;
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream as AsyncTcpStream;

use crate::commands::media::find_tool_optional;
use crate::error::{AppError, AppResult};

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub const HOST_TARGET_TRIPLE: &str = env!("TAURI_ENV_TARGET_TRIPLE");

#[derive(Debug, Clone)]
pub struct SidecarConfig {
    pub host: String,
    pub gemini_port: u16,
    pub gemini_ws_port: u16,
    pub flow_port: u16,
    pub flow_ws_port: u16,
    pub voice_port: u16,
    pub flow_type: String,
    pub data_dir: PathBuf,
    pub env_source: String,
}

impl SidecarConfig {
    pub fn load(app: Option<&AppHandle>) -> Self {
        let host = env::var("OPENCLIPO_KIT_HOST").unwrap_or_else(|_| "127.0.0.1".into());
        let gemini_port = env_u16("GEMINI_PORT", 8775);
        let gemini_ws_port = env_u16("EX_GEMINI_PORT", 9775);
        let flow_port = env_u16("FLOW_PORT", 8776);
        let flow_ws_port = env_u16("EX_FLOW_PORT", 9776);
        let voice_port = env_u16("VOICE_COLAB_PORT", 8777);
        let flow_type = env::var("FLOW_TYPE")
            .unwrap_or_else(|_| "ui".into())
            .trim()
            .to_ascii_lowercase();

        let data_dir = env::var("OPENCLIPO_DATA_DIR")
            .ok()
            .map(PathBuf::from)
            .or_else(|| {
                app.and_then(|h| h.path().app_data_dir().ok())
                    .map(|p| p.join("ai-media-kit"))
            })
            .unwrap_or_else(|| env::temp_dir().join("openclipo-ai-media-kit"));

        Self {
            host,
            gemini_port,
            gemini_ws_port,
            flow_port,
            flow_ws_port,
            voice_port,
            flow_type,
            data_dir,
            env_source: "sidecar".into(),
        }
    }
}

fn env_u16(key: &str, default: u16) -> u16 {
    env::var(key)
        .ok()
        .and_then(|s| s.trim().parse::<u16>().ok())
        .unwrap_or(default)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceServerInfo {
    pub host: String,
    pub port: u16,
    pub base_url: String,
    pub running: bool,
    pub managed_by_studio: bool,
    pub voices_dir: String,
    pub data_dir: String,
    pub env_source: String,
    pub engine: String,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeminiServerInfo {
    pub host: String,
    pub api_port: u16,
    pub ws_port: u16,
    pub base_url: String,
    pub ws_url: String,
    pub running: bool,
    pub managed_by_studio: bool,
    pub extension_connected: bool,
    pub flow_type: String,
    pub data_dir: String,
    pub env_source: String,
    pub engine: String,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowServerInfo {
    pub host: String,
    pub ws_host: String,
    pub api_port: u16,
    pub ws_port: u16,
    pub base_url: String,
    pub ws_url: String,
    pub running: bool,
    pub managed_by_studio: bool,
    pub extension_connected: bool,
    pub flow_type: String,
    pub data_dir: String,
    pub env_source: String,
    pub engine: String,
    pub last_error: Option<String>,
}

#[derive(Debug)]
enum SidecarLaunchSpec {
    Binary(PathBuf),
    PythonDev { python: PathBuf, kit_dir: PathBuf },
}

fn binary_filename(base: &str) -> String {
    if cfg!(target_os = "windows") {
        format!("{base}.exe")
    } else {
        base.to_string()
    }
}

pub fn sidecar_triple_filename(base: &str, triple: &str) -> String {
    if triple.contains("windows") {
        format!("{base}-{triple}.exe")
    } else {
        format!("{base}-{triple}")
    }
}

fn resolve_launch_spec() -> Result<SidecarLaunchSpec, String> {
    if let Ok(custom) = env::var("OPENCLIPO_SIDECAR_BIN") {
        let p = PathBuf::from(custom.trim());
        if p.is_file() {
            return Ok(SidecarLaunchSpec::Binary(p));
        }
    }

    // 1. Bundled Tauri externalBin next to the running application executable.
    if let Ok(exe) = env::current_exe()
        && let Some(dir) = exe.parent()
    {
        let adjacent = dir.join(binary_filename("ai-media-kit"));
        if adjacent.is_file() {
            return Ok(SidecarLaunchSpec::Binary(adjacent));
        }
    }

    // 2. Local PyInstaller binary in studio/src-tauri/binaries/ai-media-kit-<triple>[.exe].
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let dev_bin = manifest_dir
        .join("binaries")
        .join(sidecar_triple_filename("ai-media-kit", HOST_TARGET_TRIPLE));
    if dev_bin.is_file() {
        return Ok(SidecarLaunchSpec::Binary(dev_bin));
    }

    // 3. Development fallback: run directly from `<repo>/ai-media-kit` Python source.
    if let Some(repo_root) = manifest_dir.parent().and_then(Path::parent) {
        let kit_dir = repo_root.join("ai-media-kit");
        if kit_dir.join("ai_media_kit").join("main.py").is_file() {
            let venv_py = if cfg!(target_os = "windows") {
                kit_dir.join(".venv").join("Scripts").join("python.exe")
            } else {
                kit_dir.join(".venv").join("bin").join("python")
            };
            if venv_py.is_file() {
                return Ok(SidecarLaunchSpec::PythonDev {
                    python: venv_py,
                    kit_dir,
                });
            }
            for candidate in ["python3", "python"] {
                if let Ok(py) = which::which(candidate) {
                    return Ok(SidecarLaunchSpec::PythonDev {
                        python: py,
                        kit_dir,
                    });
                }
            }
        }
    }

    Err("ai-media-kit sidecar binary not found (run `ai-media-kit/scripts/build_sidecar.py` or set up `ai-media-kit/.venv`)".into())
}

fn port_reachable(host: &str, port: u16) -> bool {
    let Ok(mut addrs) = (host, port).to_socket_addrs() else {
        return false;
    };
    let Some(addr): Option<SocketAddr> = addrs.next() else {
        return false;
    };
    TcpStream::connect_timeout(&addr, Duration::from_millis(250)).is_ok()
}

pub fn parse_http_json_body(raw_http: &str) -> Option<Value> {
    let (_, body) = raw_http.split_once("\r\n\r\n")?;
    let trimmed = body.trim();
    if let Ok(v) = serde_json::from_str::<Value>(trimmed) {
        return Some(v);
    }
    let start = trimmed.find('{')?;
    let end = trimmed.rfind('}')?;
    serde_json::from_str::<Value>(&trimmed[start..=end]).ok()
}

async fn probe_health_json(host: &str, port: u16) -> Option<Value> {
    let addr = format!("{host}:{port}");
    let connect = tokio::time::timeout(Duration::from_millis(600), AsyncTcpStream::connect(&addr))
        .await
        .ok()?
        .ok()?;
    let mut stream = connect;
    let req = format!(
        "GET /health HTTP/1.1\r\nHost: {host}:{port}\r\nAccept: application/json\r\nConnection: close\r\n\r\n"
    );
    tokio::time::timeout(Duration::from_millis(600), stream.write_all(req.as_bytes()))
        .await
        .ok()?
        .ok()?;
    let mut buf = Vec::with_capacity(4096);
    tokio::time::timeout(Duration::from_millis(800), stream.read_to_end(&mut buf))
        .await
        .ok()?
        .ok()?;
    let text = String::from_utf8_lossy(&buf);
    parse_http_json_body(&text)
}

#[derive(Default)]
struct InnerState {
    child: Option<Child>,
    managed: bool,
    last_error: Option<String>,
}

#[derive(Default)]
pub struct SidecarManager {
    inner: Mutex<InnerState>,
}

impl SidecarManager {
    pub fn ensure_started(&self, cfg: &SidecarConfig) -> AppResult<()> {
        let mut guard = self.inner.lock().expect("sidecar lock poisoned");

        // Reap exited child if any.
        if let Some(child) = guard.child.as_mut()
            && let Ok(Some(status)) = child.try_wait()
        {
            guard.last_error = Some(format!("ai-media-kit exited with {status}"));
            guard.child = None;
            guard.managed = false;
        }

        if guard.child.is_some() {
            return Ok(());
        }

        // If all 3 ports are already served externally (e.g. developer started ai-media-kit manually), adopt cleanly.
        if port_reachable(&cfg.host, cfg.gemini_port)
            && port_reachable(&cfg.host, cfg.flow_port)
            && port_reachable(&cfg.host, cfg.voice_port)
        {
            guard.managed = false;
            guard.last_error = None;
            return Ok(());
        }

        let _ = fs::create_dir_all(&cfg.data_dir);
        let spec = match resolve_launch_spec() {
            Ok(s) => s,
            Err(msg) => {
                guard.last_error = Some(msg.clone());
                return Err(AppError::Invalid(msg));
            }
        };

        let mut cmd = match &spec {
            SidecarLaunchSpec::Binary(bin) => Command::new(bin),
            SidecarLaunchSpec::PythonDev { python, kit_dir } => {
                let mut c = Command::new(python);
                c.current_dir(kit_dir)
                    .env("PYTHONPATH", kit_dir)
                    .args(["-m", "ai_media_kit.main"]);
                c
            }
        };

        cmd.args([
            "--host",
            &cfg.host,
            "--data-dir",
            &cfg.data_dir.display().to_string(),
            "--gemini-port",
            &cfg.gemini_port.to_string(),
            "--gemini-ws-port",
            &cfg.gemini_ws_port.to_string(),
            "--flow-port",
            &cfg.flow_port.to_string(),
            "--flow-ws-port",
            &cfg.flow_ws_port.to_string(),
            "--voice-port",
            &cfg.voice_port.to_string(),
            "--parent-pid",
            &std::process::id().to_string(),
        ])
        .env("FLOW_TYPE", &cfg.flow_type)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

        if let Some(ffmpeg) = find_tool_optional("ffmpeg") {
            cmd.env("FFMPEG_BIN", ffmpeg);
        }
        if let Some(ffprobe) = find_tool_optional("ffprobe") {
            cmd.env("FFPROBE_BIN", ffprobe);
        }

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        match cmd.spawn() {
            Ok(child) => {
                guard.child = Some(child);
                guard.managed = true;
                guard.last_error = None;
                Ok(())
            }
            Err(err) => {
                let msg = format!("Failed to spawn ai-media-kit sidecar: {err}");
                guard.last_error = Some(msg.clone());
                Err(AppError::Invalid(msg))
            }
        }
    }

    pub fn stop_sync(&self) {
        let mut guard = self.inner.lock().expect("sidecar lock poisoned");
        if let Some(mut child) = guard.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        guard.managed = false;
    }

    fn meta(&self) -> (bool, Option<String>) {
        let mut guard = self.inner.lock().expect("sidecar lock poisoned");
        if let Some(child) = guard.child.as_mut()
            && let Ok(Some(status)) = child.try_wait()
        {
            guard.last_error = Some(format!("ai-media-kit exited with {status}"));
            guard.child = None;
            guard.managed = false;
        }
        (guard.managed, guard.last_error.clone())
    }

    pub async fn gemini_info(&self, cfg: &SidecarConfig) -> GeminiServerInfo {
        let (managed, last_error) = self.meta();
        let health = probe_health_json(&cfg.host, cfg.gemini_port).await;
        let running = health.is_some();
        let ext_connected = health
            .as_ref()
            .and_then(|v| v.get("extension_connected"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        GeminiServerInfo {
            host: cfg.host.clone(),
            api_port: cfg.gemini_port,
            ws_port: cfg.gemini_ws_port,
            base_url: format!("http://{}:{}", cfg.host, cfg.gemini_port),
            ws_url: format!("ws://{}:{}", cfg.host, cfg.gemini_ws_port),
            running,
            managed_by_studio: managed,
            extension_connected: ext_connected,
            flow_type: cfg.flow_type.clone(),
            data_dir: cfg.data_dir.join("gemini").display().to_string(),
            env_source: cfg.env_source.clone(),
            engine: "python-sidecar".into(),
            last_error,
        }
    }

    pub async fn flow_info(&self, cfg: &SidecarConfig) -> FlowServerInfo {
        let (managed, last_error) = self.meta();
        let health = probe_health_json(&cfg.host, cfg.flow_port).await;
        let running = health.is_some();
        let ext_connected = health
            .as_ref()
            .and_then(|v| v.get("connected").or_else(|| v.get("extension_connected")))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let flow_type = health
            .as_ref()
            .and_then(|v| v.get("flow_type"))
            .and_then(Value::as_str)
            .unwrap_or(&cfg.flow_type)
            .to_string();
        FlowServerInfo {
            host: cfg.host.clone(),
            ws_host: cfg.host.clone(),
            api_port: cfg.flow_port,
            ws_port: cfg.flow_ws_port,
            base_url: format!("http://{}:{}", cfg.host, cfg.flow_port),
            ws_url: format!("ws://{}:{}", cfg.host, cfg.flow_ws_port),
            running,
            managed_by_studio: managed,
            extension_connected: ext_connected,
            flow_type,
            data_dir: cfg.data_dir.join("flow").display().to_string(),
            env_source: cfg.env_source.clone(),
            engine: "python-sidecar".into(),
            last_error,
        }
    }

    pub async fn voice_info(&self, cfg: &SidecarConfig) -> VoiceServerInfo {
        let (managed, last_error) = self.meta();
        let health = probe_health_json(&cfg.host, cfg.voice_port).await;
        let running = health.is_some();
        VoiceServerInfo {
            host: cfg.host.clone(),
            port: cfg.voice_port,
            base_url: format!("http://{}:{}", cfg.host, cfg.voice_port),
            running,
            managed_by_studio: managed,
            voices_dir: cfg.data_dir.join("voices").display().to_string(),
            data_dir: cfg.data_dir.join("voice-colab").display().to_string(),
            env_source: cfg.env_source.clone(),
            engine: "python-sidecar".into(),
            last_error,
        }
    }
}

pub fn start_in_background(app: &AppHandle) {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let cfg = SidecarConfig::load(Some(&handle));
        let mgr = handle.state::<SidecarManager>();
        let _ = mgr.ensure_started(&cfg);
    });
}

pub fn shutdown_sync(app: &AppHandle) {
    let mgr = app.state::<SidecarManager>();
    mgr.stop_sync();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_sidecar_triple_names_for_unix_and_windows() {
        assert_eq!(
            sidecar_triple_filename("ai-media-kit", "aarch64-apple-darwin"),
            "ai-media-kit-aarch64-apple-darwin"
        );
        assert_eq!(
            sidecar_triple_filename("ai-media-kit", "x86_64-pc-windows-msvc"),
            "ai-media-kit-x86_64-pc-windows-msvc.exe"
        );
    }

    #[test]
    fn parses_http_health_json_response() {
        let raw = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n{\"status\":\"ok\",\"service\":\"openclipo-flow\",\"connected\":true}";
        let parsed = parse_http_json_body(raw).expect("valid JSON");
        assert_eq!(parsed["service"], "openclipo-flow");
        assert_eq!(parsed["connected"], true);
    }
}
