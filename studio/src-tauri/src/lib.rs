//! OpenClipo core (Tauri v2 Rust shell).
//!
//! Launches straight into the standalone Studio UI (React 19 in the OS WebView) with zero login.
//! Rust handles project folders on disk, bundled ffmpeg/ffprobe, OS Keychain secrets, and the
//! `ai-media-kit` Python sidecar lifecycle.
pub const IDENTIFIER: &str = "com.openclipo.app";

mod commands;
mod error;
pub mod legacy;
pub mod sidecar;

use commands::{flow_server, gemini_server, media, project, secrets, voice_server};
use sidecar::SidecarManager;

#[cfg(target_os = "macos")]
fn set_macos_dock_icon() {
    use objc2::AnyThread;
    use objc2_app_kit::{NSApplication, NSImage};
    use objc2_foundation::{MainThreadMarker, NSData};

    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let bytes: &[u8] = include_bytes!("../icons/icon.png");
    let data = NSData::with_bytes(bytes);
    if let Some(image) = NSImage::initWithData(NSImage::alloc(), &data) {
        let app = NSApplication::sharedApplication(mtm);
        unsafe { app.setApplicationIconImage(Some(&image)) };
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_http::init())
        .manage(SidecarManager::default())
        .setup(|app| {
            #[cfg(target_os = "macos")]
            set_macos_dock_icon();
            sidecar::start_in_background(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            project::create_project,
            project::load_project,
            project::save_project,
            project::write_asset,
            secrets::set_secret,
            secrets::get_secret,
            secrets::delete_secret,
            media::ffmpeg_info,
            media::probe_media,
            media::make_preview,
            media::image_to_clip,
            media::concat_clips,
            voice_server::voice_server_info,
            voice_server::start_voice_server,
            voice_server::stop_voice_server,
            gemini_server::gemini_server_info,
            gemini_server::start_gemini_server,
            gemini_server::stop_gemini_server,
            flow_server::flow_server_info,
            flow_server::start_flow_server,
            flow_server::stop_flow_server,
        ])
        .build(tauri::generate_context!())
        .expect("error while building OpenClipo");

    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            sidecar::shutdown_sync(app_handle);
        }
    });
}
