//! Tauri commands for inspecting and controlling Voice Colab via the ai-media-kit Python sidecar.
use tauri::{AppHandle, State};

use crate::error::AppResult;
use crate::sidecar::{SidecarConfig, SidecarManager, VoiceServerInfo};

#[tauri::command]
pub async fn voice_server_info(
    app: AppHandle,
    mgr: State<'_, SidecarManager>,
) -> AppResult<VoiceServerInfo> {
    let cfg = SidecarConfig::load(Some(&app));
    Ok(mgr.voice_info(&cfg).await)
}

#[tauri::command]
pub async fn start_voice_server(
    app: AppHandle,
    mgr: State<'_, SidecarManager>,
) -> AppResult<VoiceServerInfo> {
    let cfg = SidecarConfig::load(Some(&app));
    mgr.ensure_started(&cfg)?;
    Ok(mgr.voice_info(&cfg).await)
}

#[tauri::command]
pub async fn stop_voice_server(
    app: AppHandle,
    mgr: State<'_, SidecarManager>,
) -> AppResult<VoiceServerInfo> {
    mgr.stop_sync();
    let cfg = SidecarConfig::load(Some(&app));
    Ok(mgr.voice_info(&cfg).await)
}
