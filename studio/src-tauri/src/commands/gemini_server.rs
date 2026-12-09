//! Tauri commands for inspecting and controlling Gemini via the ai-media-kit Python sidecar.
use tauri::{AppHandle, State};

use crate::error::AppResult;
use crate::sidecar::{GeminiServerInfo, SidecarConfig, SidecarManager};

#[tauri::command]
pub async fn gemini_server_info(
    app: AppHandle,
    mgr: State<'_, SidecarManager>,
) -> AppResult<GeminiServerInfo> {
    let cfg = SidecarConfig::load(Some(&app));
    Ok(mgr.gemini_info(&cfg).await)
}

#[tauri::command]
pub async fn start_gemini_server(
    app: AppHandle,
    mgr: State<'_, SidecarManager>,
) -> AppResult<GeminiServerInfo> {
    let cfg = SidecarConfig::load(Some(&app));
    mgr.ensure_started(&cfg)?;
    Ok(mgr.gemini_info(&cfg).await)
}

#[tauri::command]
pub async fn stop_gemini_server(
    app: AppHandle,
    mgr: State<'_, SidecarManager>,
) -> AppResult<GeminiServerInfo> {
    mgr.stop_sync();
    let cfg = SidecarConfig::load(Some(&app));
    Ok(mgr.gemini_info(&cfg).await)
}
