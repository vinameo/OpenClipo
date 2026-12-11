use super::*;
use std::sync::atomic::{AtomicU64, Ordering};

fn temp_app_data_dir(tag: &str) -> PathBuf {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let dir = std::env::temp_dir().join(format!(
        "openclipo-settings-test-{tag}-{}-{}",
        std::process::id(),
        COUNTER.fetch_add(1, Ordering::SeqCst)
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// A settings value whose `defaultProjectsDir` is inside the real `$HOME`, so
/// validation passes on any developer/CI machine.
fn valid_settings() -> AppSettings {
    let mut settings = AppSettings::default();
    if let Some(home) = home_dir() {
        settings.default_projects_dir =
            home.join("Movies").join("OpenClipo").display().to_string();
    }
    settings
}

fn assert_invalid(settings: &AppSettings) {
    let error = settings.validate().unwrap_err();
    assert!(
        error.to_string().starts_with("INVALID_SETTINGS"),
        "expected INVALID_SETTINGS, got: {error}"
    );
}

/// TC03: valid settings persist across reload; invalid port updates are rejected
/// with `INVALID_SETTINGS` and leave the last valid file in place.
#[test]
fn settings_persist_and_invalid_ports_are_rejected() {
    let dir = temp_app_data_dir("tc03");
    let mut settings = valid_settings();
    settings.language = "vi".into();
    settings.history_limit = 50;
    settings.mcp_port = 1024;
    save_settings(&dir, &settings).unwrap();
    let loaded = load_settings(&dir).unwrap();
    assert_eq!(loaded.language, "vi");
    assert_eq!(loaded.mcp_port, 1024);
    assert_eq!(loaded.history_limit, 50);

    for bad_port in [1023, 65536] {
        let mut bad = settings.clone();
        bad.mcp_port = bad_port;
        assert_invalid(&bad);
        assert!(save_settings(&dir, &bad).is_err());
    }
    let mut duplicate = settings.clone();
    duplicate.mcp_port = 8775;
    duplicate.media_kit_ports.gemini_http = 8775;
    assert_invalid(&duplicate);
    assert!(save_settings(&dir, &duplicate).is_err());

    // The file still holds the last valid state.
    let loaded = load_settings(&dir).unwrap();
    assert_eq!(loaded.mcp_port, 1024);
    assert_eq!(loaded.language, "vi");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn port_and_history_boundaries() {
    let mut settings = valid_settings();
    settings.mcp_port = 65535;
    settings.validate().unwrap();
    settings.mcp_port = 1024;
    settings.validate().unwrap();

    settings.history_limit = 10;
    settings.validate().unwrap();
    settings.history_limit = 200;
    settings.validate().unwrap();
    settings.history_limit = 9;
    assert_invalid(&settings);
    settings.history_limit = 201;
    assert_invalid(&settings);
}

#[test]
fn missing_settings_file_yields_defaults_without_writing() {
    let dir = temp_app_data_dir("defaults");
    let settings = load_settings(&dir).unwrap();
    assert_eq!(settings.language, "en");
    assert_eq!(settings.theme, "system");
    assert_eq!(settings.history_limit, 50);
    assert_eq!(settings.mcp_port, 8778);
    assert_eq!(settings.media_kit_ports.gemini_http, 8775);
    assert_eq!(settings.media_kit_ports.voice_http, 8777);
    assert!(!dir.join("settings.json").exists());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn partial_settings_file_fills_defaults_and_keeps_unknown_fields() {
    let dir = temp_app_data_dir("partial");
    std::fs::write(
        dir.join("settings.json"),
        r#"{"language":"vi","futureField":{"x":1}}"#,
    )
    .unwrap();
    let settings = load_settings(&dir).unwrap();
    assert_eq!(settings.language, "vi");
    assert_eq!(settings.mcp_port, 8778);
    save_settings(&dir, &settings).unwrap();
    let text = std::fs::read_to_string(dir.join("settings.json")).unwrap();
    assert!(text.contains("\"futureField\""), "unknown field lost: {text}");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn default_projects_dir_must_stay_inside_home() {
    let home = Path::new("/home/example");
    let mut settings = valid_settings();
    settings.default_projects_dir = "/etc/openclipo".into();
    assert!(settings.validate_with_home(Some(home)).is_err());
    settings.default_projects_dir = "/home/example/../outside".into();
    assert!(settings.validate_with_home(Some(home)).is_err());
    settings.default_projects_dir = "/home/example/Movies/OpenClipo".into();
    settings.validate_with_home(Some(home)).unwrap();
}
