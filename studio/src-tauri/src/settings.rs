//! App-wide startup configuration in `<appDataDir>/settings.json`.
//!
//! Non-secret settings only (API keys stay in the OS keychain, `PS7`), readable before the
//! WebView boots and written atomically (`.json.tmp` + `rename`) so a crash never leaves a
//! half-written file. Replaces WebView `localStorage` as the source of truth; the one-time
//! legacy migration itself is `studio-web` work in a later ticket.

use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::db::{AuditLogEntry, ProjectIndexEntry, StudioDb};
use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaKitPorts {
    #[serde(default = "default_gemini_http")]
    pub gemini_http: u32,
    #[serde(default = "default_gemini_ws")]
    pub gemini_ws: u32,
    #[serde(default = "default_flow_http")]
    pub flow_http: u32,
    #[serde(default = "default_flow_ws")]
    pub flow_ws: u32,
    #[serde(default = "default_voice_http")]
    pub voice_http: u32,
    #[serde(default = "default_flow_mode")]
    pub flow_mode: String,
}

impl Default for MediaKitPorts {
    fn default() -> Self {
        Self {
            gemini_http: default_gemini_http(),
            gemini_ws: default_gemini_ws(),
            flow_http: default_flow_http(),
            flow_ws: default_flow_ws(),
            voice_http: default_voice_http(),
            flow_mode: default_flow_mode(),
        }
    }
}

fn default_gemini_http() -> u32 {
    8775
}
fn default_gemini_ws() -> u32 {
    9775
}
fn default_flow_http() -> u32 {
    8776
}
fn default_flow_ws() -> u32 {
    9776
}
fn default_voice_http() -> u32 {
    8777
}
fn default_flow_mode() -> String {
    "extension".into()
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportPrefs {
    #[serde(default)]
    pub capcut_drafts_dir: Option<String>,
    #[serde(default = "default_resolution")]
    pub resolution: String,
    #[serde(default)]
    pub include_srt: bool,
    #[serde(default)]
    pub include_metadata: bool,
}

impl Default for ExportPrefs {
    fn default() -> Self {
        Self {
            capcut_drafts_dir: None,
            resolution: default_resolution(),
            include_srt: false,
            include_metadata: false,
        }
    }
}

fn default_resolution() -> String {
    "1080p".into()
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    #[serde(default = "default_projects_dir")]
    pub default_projects_dir: String,
    #[serde(default)]
    pub last_active_project_root: Option<String>,
    #[serde(default = "default_language")]
    pub language: String,
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default = "default_aspect_ratio")]
    pub default_aspect_ratio: String,
    #[serde(default = "default_history_limit")]
    pub history_limit: u32,
    #[serde(default = "default_mcp_port")]
    pub mcp_port: u32,
    #[serde(default)]
    pub media_kit_ports: MediaKitPorts,
    #[serde(default)]
    pub export_prefs: ExportPrefs,
    /// Unknown fields from newer builds are preserved verbatim on save (`S10`).
    #[serde(flatten)]
    pub extra: BTreeMap<String, serde_json::Value>,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            default_projects_dir: default_projects_dir(),
            last_active_project_root: None,
            language: default_language(),
            theme: default_theme(),
            default_aspect_ratio: default_aspect_ratio(),
            history_limit: default_history_limit(),
            mcp_port: default_mcp_port(),
            media_kit_ports: MediaKitPorts::default(),
            export_prefs: ExportPrefs::default(),
            extra: BTreeMap::new(),
        }
    }
}

fn default_language() -> String {
    "en".into()
}
fn default_theme() -> String {
    "system".into()
}
fn default_aspect_ratio() -> String {
    "16:9".into()
}
fn default_history_limit() -> u32 {
    50
}
fn default_mcp_port() -> u32 {
    8778
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("USERPROFILE")
                .filter(|value| !value.is_empty())
                .map(PathBuf::from)
        })
}

/// `<OS Video Dir>/OpenClipo` (`~/Movies/OpenClipo` on macOS, `~/Videos/OpenClipo`
/// elsewhere), falling back to `<OS Document Dir>/OpenClipo` when no video dir exists.
pub fn default_projects_dir() -> String {
    let Some(home) = home_dir() else {
        return "OpenClipo".into();
    };
    let video_dir = if cfg!(target_os = "macos") {
        home.join("Movies")
    } else {
        home.join("Videos")
    };
    if video_dir.is_dir() {
        video_dir.join("OpenClipo").display().to_string()
    } else {
        home.join("Documents").join("OpenClipo").display().to_string()
    }
}

fn invalid_settings(message: String) -> AppError {
    AppError::InvalidSettings(message)
}

impl AppSettings {
    pub fn validate(&self) -> AppResult<()> {
        self.validate_with_home(home_dir().as_deref())
    }

    fn validate_with_home(&self, home: Option<&Path>) -> AppResult<()> {
        if !matches!(self.language.as_str(), "en" | "vi") {
            return Err(invalid_settings(format!(
                "language must be \"en\" or \"vi\", got {:?}",
                self.language
            )));
        }
        if !matches!(self.theme.as_str(), "system" | "light" | "dark") {
            return Err(invalid_settings(format!(
                "theme must be \"system\", \"light\" or \"dark\", got {:?}",
                self.theme
            )));
        }
        if !matches!(self.default_aspect_ratio.as_str(), "16:9" | "9:16") {
            return Err(invalid_settings(format!(
                "defaultAspectRatio must be \"16:9\" or \"9:16\", got {:?}",
                self.default_aspect_ratio
            )));
        }
        if !(10..=200).contains(&self.history_limit) {
            return Err(invalid_settings(format!(
                "historyLimit must be within 10..=200, got {}",
                self.history_limit
            )));
        }
        if !matches!(self.media_kit_ports.flow_mode.as_str(), "extension" | "api") {
            return Err(invalid_settings(format!(
                "mediaKitPorts.flowMode must be \"extension\" or \"api\", got {:?}",
                self.media_kit_ports.flow_mode
            )));
        }
        if !matches!(
            self.export_prefs.resolution.as_str(),
            "1080p" | "2k" | "4k"
        ) {
            return Err(invalid_settings(format!(
                "exportPrefs.resolution must be \"1080p\", \"2k\" or \"4k\", got {:?}",
                self.export_prefs.resolution
            )));
        }
        let ports = [
            ("mcpPort", self.mcp_port),
            ("mediaKitPorts.geminiHttp", self.media_kit_ports.gemini_http),
            ("mediaKitPorts.geminiWs", self.media_kit_ports.gemini_ws),
            ("mediaKitPorts.flowHttp", self.media_kit_ports.flow_http),
            ("mediaKitPorts.flowWs", self.media_kit_ports.flow_ws),
            ("mediaKitPorts.voiceHttp", self.media_kit_ports.voice_http),
        ];
        for (index, (name, port)) in ports.iter().enumerate() {
            if !(1024..=65535).contains(port) {
                return Err(invalid_settings(format!(
                    "{name} must be within 1024..=65535, got {port}"
                )));
            }
            if let Some((other, _)) = ports[..index].iter().find(|(_, taken)| taken == port) {
                return Err(invalid_settings(format!(
                    "{name} duplicates {other} (both {port}); ports must be pairwise distinct"
                )));
            }
        }
        validate_dir_inside_home("defaultProjectsDir", &self.default_projects_dir, home)?;
        if let Some(root) = &self.last_active_project_root {
            if root.contains('\0') {
                return Err(invalid_settings(
                    "lastActiveProjectRoot must not contain NUL bytes".into(),
                ));
            }
        }
        if let Some(dir) = &self.export_prefs.capcut_drafts_dir {
            if dir.contains('\0') {
                return Err(invalid_settings(
                    "exportPrefs.capcutDraftsDir must not contain NUL bytes".into(),
                ));
            }
        }
        Ok(())
    }
}

fn validate_dir_inside_home(field: &str, value: &str, home: Option<&Path>) -> AppResult<()> {
    if value.trim().is_empty() || value.contains('\0') {
        return Err(invalid_settings(format!(
            "{field} must be a non-empty path without NUL bytes"
        )));
    }
    if Path::new(value)
        .components()
        .any(|c| matches!(c, Component::ParentDir))
    {
        return Err(invalid_settings(format!(
            "{field} must not contain \"..\" components"
        )));
    }
    if let Some(home) = home {
        // Same $HOME sandbox as project paths, surfaced as INVALID_SETTINGS here.
        crate::workspace::validate_project_path_with_home(value, home)
            .map_err(|error| invalid_settings(format!("{field}: {error}")))?;
    }
    Ok(())
}

/// Load `<app_data_dir>/settings.json`, or the defaults when it does not exist yet.
/// A missing file is *not* written back, so first-boot legacy migration can still tell
/// an uncustomized install apart from a customized one.
pub fn load_settings(app_data_dir: &Path) -> AppResult<AppSettings> {
    let file = app_data_dir.join("settings.json");
    if !file.exists() {
        return Ok(AppSettings::default());
    }
    let text = std::fs::read_to_string(&file)?;
    let settings: AppSettings = serde_json::from_str(&text)
        .map_err(|e| invalid_settings(format!("settings.json is not valid settings: {e}")))?;
    settings.validate()?;
    Ok(settings)
}

/// Validate, then atomically replace `<app_data_dir>/settings.json`
/// (write `settings.json.tmp`, then `rename`). An invalid update leaves the file untouched.
pub fn save_settings(app_data_dir: &Path, settings: &AppSettings) -> AppResult<AppSettings> {
    settings.validate()?;
    std::fs::create_dir_all(app_data_dir)?;
    let file = app_data_dir.join("settings.json");
    let tmp = file.with_extension("json.tmp");
    let mut text = serde_json::to_string_pretty(settings)?;
    text.push('\n');
    std::fs::write(&tmp, text)?;
    std::fs::rename(&tmp, &file)?;
    Ok(settings.clone())
}

fn app_data_dir(app: &tauri::AppHandle) -> AppResult<PathBuf> {
    use tauri::Manager;
    app.path()
        .app_data_dir()
        .map_err(|e| AppError::Invalid(format!("app data dir unavailable: {e}")))
}

#[tauri::command]
pub async fn get_app_settings(app: tauri::AppHandle) -> AppResult<AppSettings> {
    let dir = app_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || load_settings(&dir))
        .await
        .map_err(|e| AppError::Invalid(format!("settings task failed: {e}")))?
}

#[tauri::command]
pub async fn update_app_settings(
    app: tauri::AppHandle,
    settings: AppSettings,
) -> AppResult<AppSettings> {
    let dir = app_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || save_settings(&dir, &settings))
        .await
        .map_err(|e| AppError::Invalid(format!("settings task failed: {e}")))?
}

#[tauri::command]
pub async fn list_recent_projects(
    db: tauri::State<'_, Arc<StudioDb>>,
    limit: Option<i64>,
) -> AppResult<Vec<ProjectIndexEntry>> {
    let db = Arc::clone(&db);
    tauri::async_runtime::spawn_blocking(move || {
        db.prune_missing_projects()?;
        db.list_recent_projects(limit.unwrap_or(50))
    })
    .await
    .map_err(|e| AppError::Invalid(format!("database task failed: {e}")))?
}

#[tauri::command]
pub async fn list_project_audit_logs(
    db: tauri::State<'_, Arc<StudioDb>>,
    project_root: String,
    limit: Option<i64>,
) -> AppResult<Vec<AuditLogEntry>> {
    let db = Arc::clone(&db);
    tauri::async_runtime::spawn_blocking(move || {
        db.list_audit_logs(&project_root, limit.unwrap_or(100))
    })
    .await
    .map_err(|e| AppError::Invalid(format!("database task failed: {e}")))?
}

#[cfg(test)]
#[path = "settings_test.rs"]
mod tests;
