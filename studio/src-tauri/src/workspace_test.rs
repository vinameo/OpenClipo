use super::*;
use std::sync::atomic::AtomicU64;

fn temp_dir(tag: &str) -> PathBuf {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let dir = std::env::temp_dir().join(format!(
        "openclipo-workspace-test-{tag}-{}-{}",
        std::process::id(),
        COUNTER.fetch_add(1, Ordering::SeqCst)
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn document(revision: u64) -> ProjectDocument {
    let mut doc: ProjectDocument = serde_json::from_value(serde_json::json!({
        "version": 1,
        "name": "Demo Film",
        "root": "",
        "aspectRatio": "16:9",
        "idea": {"brief": "old brief", "expanded": ""},
        "script": "old script",
        "scenes": [
            {"id": "scene_01", "title": "One", "description": "", "narration": "",
             "imagePrompt": "", "motionPrompt": "", "durationSec": 5},
            {"id": "scene_02", "title": "Two", "description": "", "narration": "",
             "imagePrompt": "", "motionPrompt": "", "durationSec": 5}
        ],
        "providers": {},
        "updatedAt": "2026-12-11T00:00:00Z",
        "revision": revision,
        "activeStage": "script"
    }))
    .unwrap();
    doc.normalize();
    doc
}

/// TC04: a legacy project.json (no revision, stage "images", optional scene
/// metadata, assets/cutout/) loads at revision 1, normalizes to "assets",
/// preserves metadata/subdirectories, and upserts projects_index.
#[test]
fn legacy_project_opens_with_revision_1_and_normalized_stage() {
    let root = temp_dir("tc04");
    std::fs::create_dir_all(root.join("assets/cutout")).unwrap();
    std::fs::create_dir_all(root.join("tts")).unwrap();
    std::fs::create_dir_all(root.join(".history")).unwrap();
    std::fs::write(
        root.join(PROJECT_FILE),
        serde_json::json!({
            "version": 1,
            "name": "Legacy Film",
            "aspectRatio": "9:16",
            "idea": {"brief": "b", "expanded": "e"},
            "script": "s",
            "activeStage": "images",
            "scenes": [
                {"id": "scene_01", "title": "One", "chapter": "1", "page": "3",
                 "visualDesc": "rainy street", "emotion": "tense",
                 "shotType": "wide", "sfxCue": "thunder",
                 "stillAsset": "assets/cutout/scene_01.png", "stillMode": "static",
                 "futureField": {"x": 1}},
                {"id": "scene_02", "title": "Two", "chapter": "1",
                 "visualDesc": "rooftop"}
            ],
            "providers": {},
            "updatedAt": "2026-01-01T00:00:00Z"
        })
        .to_string(),
    )
    .unwrap();

    let text = std::fs::read_to_string(root.join(PROJECT_FILE)).unwrap();
    let doc: ProjectDocument = serde_json::from_str(&text).unwrap();
    let app_data = temp_dir("tc04-db");
    let db = Arc::new(StudioDb::open(&app_data).unwrap());
    let state = WorkspaceState::with_db(Arc::clone(&db));

    let snapshot = tauri::async_runtime::block_on(async {
        let snapshot = state.open(root.clone(), doc, "load").await;
        state.upsert_index(false).await.unwrap();
        snapshot
    });

    assert_eq!(snapshot.revision, 1);
    assert_eq!(snapshot.active_stage, StageId::Assets);
    assert_eq!(snapshot.project.scenes.len(), 2);
    assert_eq!(snapshot.project.scenes[0].chapter.as_deref(), Some("1"));
    assert_eq!(
        snapshot.project.scenes[0].visual_desc.as_deref(),
        Some("rainy street")
    );
    assert_eq!(
        snapshot.project.scenes[0].extra.get("futureField"),
        Some(&serde_json::json!({"x": 1}))
    );
    assert!(root.join("assets/cutout").is_dir());
    assert!(root.join("tts").is_dir());
    assert!(root.join(".history").is_dir());

    let recent = db.list_recent_projects(10).unwrap();
    assert_eq!(recent.len(), 1);
    assert_eq!(recent[0].scene_count, 2);
    assert_eq!(recent[0].chapter_count, 1);
    assert_eq!(recent[0].active_stage, "assets");
    assert_eq!(recent[0].revision, 1);

    let _ = std::fs::remove_dir_all(&root);
    let _ = std::fs::remove_dir_all(&app_data);
}

#[test]
fn legacy_stage_names_normalize() {
    for (legacy, expected) in [
        ("images", StageId::Assets),
        ("motion", StageId::Production),
        ("film", StageId::Production),
        ("assets", StageId::Assets),
        ("production", StageId::Production),
    ] {
        let stage: StageId = serde_json::from_value(Value::String(legacy.into())).unwrap();
        assert_eq!(stage, expected, "stage {legacy}");
    }
}

/// TC05: disjoint stale patches merge cleanly, revision +1 each.
#[test]
fn concurrent_disjoint_edits_merge_cleanly() {
    let root = temp_dir("tc05");
    let state = WorkspaceState::new();
    tauri::async_runtime::block_on(async {
        state.open(root.clone(), document(2), "load").await;
        let first = state
            .apply_patch(
                2,
                &serde_json::json!({"idea": {"brief": "new brief", "expanded": ""}}),
                &["idea".to_string()],
                false,
                "ui",
            )
            .await
            .unwrap();
        assert_eq!(first.revision, 3);

        let second = state
            .apply_patch(
                2,
                &serde_json::json!({"script": "new script"}),
                &["script".to_string()],
                false,
                "mcp",
            )
            .await
            .unwrap();
        assert_eq!(second.revision, 4);
        assert_eq!(second.changed_fields, vec!["script".to_string()]);
        assert_eq!(second.project.idea.brief, "new brief");
        assert_eq!(second.project.script, "new script");
        assert_eq!(
            second.project.last_modified_by.as_ref().map(|a| a.kind.as_str()),
            Some("mcp")
        );
    });
    let _ = std::fs::remove_dir_all(&root);
}

/// TC06: overlapping stale patches return structured REVISION_CONFLICT and
/// leave the state unchanged.
#[test]
fn concurrent_overlapping_edits_return_revision_conflict() {
    let root = temp_dir("tc06");
    let state = WorkspaceState::new();
    tauri::async_runtime::block_on(async {
        state.open(root.clone(), document(2), "load").await;
        state
            .apply_patch(
                2,
                &serde_json::json!({"script": "first edit"}),
                &["script".to_string()],
                false,
                "ui",
            )
            .await
            .unwrap();

        let error = state
            .apply_patch(
                2,
                &serde_json::json!({"script": "second edit"}),
                &["script".to_string()],
                false,
                "mcp",
            )
            .await
            .unwrap_err();
        let payload = serde_json::to_value(&error).unwrap();
        assert_eq!(payload["code"], "REVISION_CONFLICT");
        assert_eq!(payload["currentRevision"], 3);
        assert_eq!(payload["conflictingFields"], serde_json::json!(["script"]));
        assert_eq!(payload["latestValues"]["script"], "first edit");

        let snapshot = state.snapshot().await.unwrap();
        assert_eq!(snapshot.revision, 3);
        assert_eq!(snapshot.project.script, "first edit");

        // force overrides the overlap.
        let forced = state
            .apply_patch(
                2,
                &serde_json::json!({"script": "forced edit"}),
                &["script".to_string()],
                true,
                "mcp",
            )
            .await
            .unwrap();
        assert_eq!(forced.revision, 4);
        assert_eq!(forced.project.script, "forced edit");
    });
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn gap_over_ring_capacity_conflicts_unless_forced() {
    let root = temp_dir("gap");
    let state = WorkspaceState::new();
    tauri::async_runtime::block_on(async {
        state.open(root.clone(), document(100), "load").await;
        let error = state
            .apply_patch(
                1,
                &serde_json::json!({"script": "stale"}),
                &["script".to_string()],
                false,
                "ui",
            )
            .await
            .unwrap_err();
        assert!(error.to_string().contains("REVISION_CONFLICT"));
        let forced = state
            .apply_patch(
                1,
                &serde_json::json!({"script": "forced"}),
                &["script".to_string()],
                true,
                "ui",
            )
            .await
            .unwrap();
        assert_eq!(forced.revision, 101);
    });
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn scene_patch_and_atomic_flush() {
    let root = temp_dir("flush");
    let state = WorkspaceState::new();
    tauri::async_runtime::block_on(async {
        state.open(root.clone(), document(1), "load").await;
        let snapshot = state
            .apply_patch(
                1,
                &serde_json::json!({"scenes": [
                    {"id": "scene_01", "title": "Renamed", "chapter": "2",
                     "visualDesc": "dawn", "stillMode": "split_3step"}
                ]}),
                &["scene:scene_01".to_string()],
                false,
                "ui",
            )
            .await
            .unwrap();
        assert_eq!(snapshot.project.scenes[0].title, "Renamed");
        assert_eq!(snapshot.project.scenes[1].title, "Two");

        assert!(state.flush_now().await.unwrap());
        let text = std::fs::read_to_string(root.join(PROJECT_FILE)).unwrap();
        let saved: ProjectDocument = serde_json::from_str(&text).unwrap();
        assert_eq!(saved.revision, 2);
        assert_eq!(saved.scenes[0].chapter.as_deref(), Some("2"));
        assert!(!root.join("project.json.tmp").exists());
    });
    let _ = std::fs::remove_dir_all(&root);
}

/// TC07: sensitive/traversal/symlink paths are blocked before touching disk.
#[test]
fn sensitive_and_traversal_project_paths_are_blocked() {
    let home = temp_dir("tc07-home");
    std::fs::create_dir_all(home.join("Movies/OpenClipo")).unwrap();

    let blocked = [
        "~/.ssh/film".to_string(),
        "/etc/openclipo".to_string(),
        "~/Movies/OpenClipo/../../outside".to_string(),
        home.join(".gnupg/film").display().to_string(),
        home.join(".aws/film").display().to_string(),
        home.join(".kube/film").display().to_string(),
        home.join("repo/.git/film").display().to_string(),
        home.join(".config/film").display().to_string(),
        home.join("Library/film").display().to_string(),
        home.join("AppData/film").display().to_string(),
        "/System/film".to_string(),
        "C:\\Windows\\film".to_string(),
        "".to_string(),
        "~/Movies/film\0x".to_string(),
    ];
    for path in &blocked {
        let error = validate_project_path_with_home(path, &home).unwrap_err();
        assert!(
            error.to_string().starts_with("PATH_OUTSIDE_SANDBOX"),
            "path {path:?} gave: {error}"
        );
    }
    // Zero files/directories created or mutated by the rejected calls.
    assert!(!home.join(".ssh").exists());
    assert!(!home.join(".gnupg").exists());
    assert!(!home.join("Library").exists());

    #[cfg(unix)]
    {
        let link = home.join("Movies/link-out");
        std::os::unix::fs::symlink("/etc", &link).unwrap();
        let error = validate_project_path_with_home(
            &link.join("film").display().to_string(),
            &home,
        )
        .unwrap_err();
        assert!(
            error.to_string().starts_with("PATH_OUTSIDE_SANDBOX"),
            "symlink escape gave: {error}"
        );
        assert!(!Path::new("/etc/film").exists());
    }

    // Valid folders under $HOME are accepted, including not-yet-created leaves.
    let valid = validate_project_path_with_home("~/Movies/OpenClipo/My Film", &home).unwrap();
    assert!(valid.ends_with("Movies/OpenClipo/My Film"));
    let valid = validate_project_path_with_home(
        &home.join("Documents/New Film").display().to_string(),
        &home,
    )
    .unwrap();
    assert!(valid.ends_with("Documents/New Film"));

    let _ = std::fs::remove_dir_all(&home);
}
