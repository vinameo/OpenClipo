//! Legacy Open Studiony identifiers and one-time user data migration to OpenClipo.
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

pub const LEGACY_IDENTIFIER: &str = "com.openstudiony.app";
pub const LEGACY_KEYCHAIN_SERVICE: &str = "com.openstudiony.app";
pub const LEGACY_ENV_STUDIO_DIR: &str = "OPENSTUDIONY_STUDIO_DIR";

/// Copies webview user data (localStorage, IndexedDB, etc.) once from the legacy identifier
/// directory to the new identifier directory when the new directory does not yet exist.
/// Errors are logged and never stop app startup.
pub fn migrate_webview_data(current_identifier: &str) {
    let Some((legacy_dir, current_dir)) = webview_data_paths(current_identifier) else {
        return;
    };
    if let Err(err) = migrate_webview_dir(&legacy_dir, &current_dir) {
        eprintln!(
            "[OpenClipo] Failed to migrate webview data from {} to {}: {err}",
            legacy_dir.display(),
            current_dir.display()
        );
    }
}

pub fn webview_data_paths(current_identifier: &str) -> Option<(PathBuf, PathBuf)> {
    #[cfg(target_os = "macos")]
    {
        let home = std::env::var_os("HOME").map(PathBuf::from)?;
        let root = home.join("Library").join("WebKit");
        return Some((root.join(LEGACY_IDENTIFIER), root.join(current_identifier)));
    }

    #[cfg(target_os = "windows")]
    {
        let local_app_data = std::env::var_os("LOCALAPPDATA").map(PathBuf::from)?;
        return Some((
            local_app_data.join(LEGACY_IDENTIFIER).join("EBWebView"),
            local_app_data.join(current_identifier).join("EBWebView"),
        ));
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = current_identifier;
        None
    }
}

pub fn migrate_webview_dir(legacy_dir: &Path, current_dir: &Path) -> io::Result<bool> {
    if current_dir.exists() || !legacy_dir.is_dir() {
        return Ok(false);
    }
    if let Some(parent) = current_dir.parent() {
        fs::create_dir_all(parent)?;
    }

    let temp_dir = staging_temp_dir(current_dir);
    if temp_dir.exists() {
        fs::remove_dir_all(&temp_dir)?;
    }

    if let Err(err) = copy_dir_all(legacy_dir, &temp_dir) {
        let _ = fs::remove_dir_all(&temp_dir);
        return Err(err);
    }

    if let Err(err) = fs::rename(&temp_dir, current_dir) {
        let _ = fs::remove_dir_all(&temp_dir);
        return Err(err);
    }

    Ok(true)
}

fn staging_temp_dir(current_dir: &Path) -> PathBuf {
    let base_name = current_dir
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "openclipo-webview".to_owned());
    current_dir.with_file_name(format!("{base_name}.migrating"))
}

fn copy_dir_all(src: &Path, dst: &Path) -> io::Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        let from = entry.path();
        let to = dst.join(entry.file_name());
        if file_type.is_dir() {
            copy_dir_all(&from, &to)?;
        } else if file_type.is_file() {
            fs::copy(&from, &to)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn unique_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "openclipo-legacy-{label}-{}-{nanos}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create test temp dir");
        dir
    }

    #[test]
    fn migrates_when_legacy_exists_and_target_missing() {
        let root = unique_temp_dir("copy");
        let legacy = root.join(LEGACY_IDENTIFIER);
        let current = root.join("com.openclipo.app");
        fs::create_dir_all(&legacy).unwrap();
        fs::write(legacy.join("state.dat"), b"hello-openclipo").unwrap();

        let copied = migrate_webview_dir(&legacy, &current).unwrap();
        assert!(copied);
        assert_eq!(fs::read(current.join("state.dat")).unwrap(), b"hello-openclipo");
        assert!(legacy.join("state.dat").exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn skips_when_target_already_exists() {
        let root = unique_temp_dir("exists");
        let legacy = root.join(LEGACY_IDENTIFIER);
        let current = root.join("com.openclipo.app");
        fs::create_dir_all(&legacy).unwrap();
        fs::create_dir_all(&current).unwrap();
        fs::write(legacy.join("state.dat"), b"old").unwrap();
        fs::write(current.join("state.dat"), b"new").unwrap();

        let copied = migrate_webview_dir(&legacy, &current).unwrap();
        assert!(!copied);
        assert_eq!(fs::read(current.join("state.dat")).unwrap(), b"new");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn does_nothing_when_legacy_missing() {
        let root = unique_temp_dir("missing");
        let legacy = root.join(LEGACY_IDENTIFIER);
        let current = root.join("com.openclipo.app");

        let copied = migrate_webview_dir(&legacy, &current).unwrap();
        assert!(!copied);
        assert!(!current.exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn copies_nested_subdirectories_with_exact_contents() {
        let root = unique_temp_dir("nested");
        let legacy = root.join(LEGACY_IDENTIFIER);
        let current = root.join("com.openclipo.app");
        let nested_src = legacy.join("WebsiteData").join("LocalStorage");
        fs::create_dir_all(&nested_src).unwrap();
        fs::write(nested_src.join("tauri_localhost_0.localstorage"), [1u8, 2, 3, 4]).unwrap();

        let copied = migrate_webview_dir(&legacy, &current).unwrap();
        assert!(copied);
        assert_eq!(
            fs::read(
                current
                    .join("WebsiteData")
                    .join("LocalStorage")
                    .join("tauri_localhost_0.localstorage")
            )
            .unwrap(),
            vec![1u8, 2, 3, 4]
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn partial_failure_cleans_temp_dir_and_allows_retry_on_next_launch() {
        use std::os::unix::fs::PermissionsExt;

        let root = unique_temp_dir("atomic-retry");
        let legacy = root.join(LEGACY_IDENTIFIER);
        let current = root.join("com.openclipo.app");
        let sub = legacy.join("sub");
        fs::create_dir_all(&sub).unwrap();
        fs::write(sub.join("good.txt"), b"ok").unwrap();
        let locked_file = sub.join("locked.txt");
        fs::write(&locked_file, b"secret-state").unwrap();

        fs::set_permissions(&locked_file, fs::Permissions::from_mode(0o000)).unwrap();

        let err = migrate_webview_dir(&legacy, &current).expect_err("unreadable file should fail copy");
        assert_eq!(err.kind(), io::ErrorKind::PermissionDenied);
        assert!(!current.exists());
        assert!(!staging_temp_dir(&current).exists());

        fs::set_permissions(&locked_file, fs::Permissions::from_mode(0o644)).unwrap();

        let copied = migrate_webview_dir(&legacy, &current).unwrap();
        assert!(copied);
        assert_eq!(fs::read(current.join("sub").join("good.txt")).unwrap(), b"ok");
        assert_eq!(
            fs::read(current.join("sub").join("locked.txt")).unwrap(),
            b"secret-state"
        );
        assert!(!staging_temp_dir(&current).exists());

        let _ = fs::remove_dir_all(&root);
    }
}
