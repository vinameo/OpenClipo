// Prevents an extra console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

/// Wraps the unbundled debug binary inside a local `.app` bundle on macOS dev runs so
/// LaunchServices and the Dock display "OpenClipo" instead of the raw binary filename.
#[cfg(all(target_os = "macos", debug_assertions))]
fn ensure_macos_dev_bundle_name() {
    use std::fs;
    use std::os::unix::process::CommandExt;
    use std::process::Command;

    if std::env::var_os("OPENCLIPO_DOCK_REEXEC").is_some() {
        return;
    }
    let Ok(exe_path) = std::env::current_exe() else {
        return;
    };
    if exe_path.to_string_lossy().contains(".app/Contents/MacOS/") {
        return;
    }
    let Some(exe_dir) = exe_path.parent() else {
        return;
    };

    let contents_dir = exe_dir.join("OpenClipo.app").join("Contents");
    let macos_dir = contents_dir.join("MacOS");
    let resources_dir = contents_dir.join("Resources");
    let bundle_exe = macos_dir.join("OpenClipo");
    let info_plist_path = contents_dir.join("Info.plist");
    let icon_path = resources_dir.join("icon.icns");

    if fs::create_dir_all(&macos_dir).is_err() || fs::create_dir_all(&resources_dir).is_err() {
        return;
    }

    let plist = r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>OpenClipo</string>
  <key>CFBundleDisplayName</key>
  <string>OpenClipo</string>
  <key>CFBundleIdentifier</key>
  <string>com.openclipo.app</string>
  <key>CFBundleExecutable</key>
  <string>OpenClipo</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>0.1.0</string>
  <key>CFBundleVersion</key>
  <string>0.1.0</string>
  <key>CFBundleIconFile</key>
  <string>icon.icns</string>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
"#;
    let _ = fs::write(&info_plist_path, plist);
    if !icon_path.exists() {
        let _ = fs::write(&icon_path, include_bytes!("../icons/icon.icns"));
    }

    let _ = fs::remove_file(&bundle_exe);
    if fs::hard_link(&exe_path, &bundle_exe).is_err() && fs::copy(&exe_path, &bundle_exe).is_err() {
        return;
    }

    let mut cmd = Command::new(&bundle_exe);
    cmd.args(std::env::args_os().skip(1));
    cmd.env("OPENCLIPO_DOCK_REEXEC", "1");
    let _err = cmd.exec();
}

fn main() {
    openclipo_lib::legacy::migrate_webview_data(openclipo_lib::IDENTIFIER);

    #[cfg(all(target_os = "macos", debug_assertions))]
    ensure_macos_dev_bundle_name();

    openclipo_lib::run()
}
