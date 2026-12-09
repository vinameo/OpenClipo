//! Tauri commands for inspecting and controlling Flow via the ai-media-kit Python sidecar.
use tauri::{AppHandle, State};

use crate::error::AppResult;
use crate::sidecar::{FlowServerInfo, SidecarConfig, SidecarManager};

#[tauri::command]
pub async fn flow_server_info(
    app: AppHandle,
    mgr: State<'_, SidecarManager>,
) -> AppResult<FlowServerInfo> {
    let cfg = SidecarConfig::load(Some(&app));
    Ok(mgr.flow_info(&cfg).await)
}

#[tauri::command]
pub async fn start_flow_server(
    app: AppHandle,
    mgr: State<'_, SidecarManager>,
) -> AppResult<FlowServerInfo> {
    let cfg = SidecarConfig::load(Some(&app));
    mgr.ensure_started(&cfg)?;
    Ok(mgr.flow_info(&cfg).await)
}

#[tauri::command]
pub async fn stop_flow_server(
    app: AppHandle,
    mgr: State<'_, SidecarManager>,
) -> AppResult<FlowServerInfo> {
    mgr.stop_sync();
    let cfg = SidecarConfig::load(Some(&app));
    Ok(mgr.flow_info(&cfg).await)
}
