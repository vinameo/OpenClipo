//! ffmpeg / ffprobe helpers. The heavy video work happens here, not in the WebView.
//!
//! Resolution priority:
//! 1. Bundled sidecar binary next to the running OpenClipo executable (`bundle.externalBin`)
//! 2. Local development binary in `src-tauri/binaries/<tool>-<target-triple>[.exe]`
//! 3. System `PATH` and standard Homebrew locations on macOS
use std::env;
use std::path::{Path, PathBuf};

use serde::Serialize;
use tokio::process::Command;

use crate::error::{AppError, AppResult};
use crate::sidecar::{HOST_TARGET_TRIPLE, sidecar_triple_filename};

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn binary_name(name: &str) -> String {
    if cfg!(target_os = "windows") {
        format!("{name}.exe")
    } else {
        name.to_string()
    }
}

pub fn find_tool_optional(name: &str) -> Option<PathBuf> {
    // 1. Bundled binary alongside the current executable (.app/Contents/MacOS/ or Windows install dir)
    if let Ok(exe) = env::current_exe()
        && let Some(dir) = exe.parent()
    {
        let bundled = dir.join(binary_name(name));
        if bundled.is_file() {
            return Some(bundled);
        }
    }

    // 2. Staged externalBin in src-tauri/binaries/<name>-<target_triple> during dev
    let staged = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("binaries")
        .join(sidecar_triple_filename(name, HOST_TARGET_TRIPLE));
    if staged.is_file() {
        return Some(staged);
    }

    // 3. System PATH
    if let Ok(p) = which::which(name) {
        return Some(p);
    }

    // 4. macOS GUI fallback (Homebrew)
    for dir in ["/opt/homebrew/bin", "/usr/local/bin"] {
        let p = Path::new(dir).join(name);
        if p.is_file() {
            return Some(p);
        }
    }
    None
}

fn find_tool(name: &str) -> AppResult<PathBuf> {
    find_tool_optional(name).ok_or(AppError::FfmpegMissing)
}

async fn run(tool: &str, args: &[String]) -> AppResult<String> {
    let mut cmd = Command::new(find_tool(tool)?);
    cmd.args(args);
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let out = cmd.output().await?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        let tail: String = err
            .lines()
            .rev()
            .take(8)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<Vec<_>>()
            .join("\n");
        return Err(AppError::Ffmpeg(tail));
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FfmpegInfo {
    pub path: String,
    pub version: String,
}

#[tauri::command]
pub async fn ffmpeg_info() -> AppResult<FfmpegInfo> {
    let path = find_tool("ffmpeg")?;
    let out = run("ffmpeg", &["-version".into()]).await?;
    Ok(FfmpegInfo {
        path: path.display().to_string(),
        version: out.lines().next().unwrap_or_default().to_string(),
    })
}

/// ffprobe as JSON: duration, streams, codecs.
#[tauri::command]
pub async fn probe_media(path: String) -> AppResult<serde_json::Value> {
    let out = run(
        "ffprobe",
        &["-v", "error", "-print_format", "json", "-show_format", "-show_streams", &path]
            .map(String::from),
    )
    .await?;
    Ok(serde_json::from_str(&out)?)
}

/// Normalise any clip to an H.264/AAC MP4 that every WebView can play.
#[tauri::command]
pub async fn make_preview(input: String, output: String) -> AppResult<String> {
    run("ffmpeg", &preview_args(&input, &output)).await?;
    Ok(output)
}

/// Turn a still image into a clip of `seconds` (for the film timeline).
#[tauri::command]
pub async fn image_to_clip(image: String, seconds: f32, output: String) -> AppResult<String> {
    let args: Vec<String> = [
        "-y", "-loop", "1", "-i", &image, "-t", &format!("{seconds:.3}"),
        "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p",
        "-c:v", "libx264", "-preset", "veryfast", "-r", "30", &output,
    ]
    .map(String::from)
    .to_vec();
    run("ffmpeg", &args).await?;
    Ok(output)
}

/// Join clips in order into one film (re-encodes, so mixed sources are fine).
#[tauri::command]
pub async fn concat_clips(inputs: Vec<String>, output: String) -> AppResult<String> {
    if inputs.is_empty() {
        return Err(AppError::Invalid("no clips to join".into()));
    }
    run("ffmpeg", &concat_args(&inputs, &output)).await?;
    Ok(output)
}

pub fn preview_args(input: &str, output: &str) -> Vec<String> {
    [
        "-y", "-i", input,
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p",
        "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2",
        "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", output,
    ]
    .map(String::from)
    .to_vec()
}

pub fn concat_args(inputs: &[String], output: &str) -> Vec<String> {
    let mut args: Vec<String> = vec!["-y".into()];
    for i in inputs {
        args.extend(["-i".into(), i.clone()]);
    }
    let n = inputs.len();
    let streams: String = (0..n).map(|i| format!("[{i}:v:0]")).collect();
    args.extend([
        "-filter_complex".into(),
        format!("{streams}concat=n={n}:v=1:a=0[v]"),
        "-map".into(),
        "[v]".into(),
        "-c:v".into(),
        "libx264".into(),
        "-pix_fmt".into(),
        "yuv420p".into(),
        "-movflags".into(),
        "+faststart".into(),
        output.into(),
    ]);
    args
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn concat_builds_filter() {
        let a = concat_args(&["a.mp4".into(), "b.mp4".into()], "out.mp4");
        assert!(a.contains(&"[0:v:0][1:v:0]concat=n=2:v=1:a=0[v]".to_string()));
        assert_eq!(a.last().unwrap(), "out.mp4");
    }
}
