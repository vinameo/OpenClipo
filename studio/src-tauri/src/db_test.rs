use super::*;
use std::sync::atomic::{AtomicU64, Ordering};

fn temp_app_data_dir(tag: &str) -> PathBuf {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let dir = std::env::temp_dir().join(format!(
        "openclipo-db-test-{tag}-{}-{}",
        std::process::id(),
        COUNTER.fetch_add(1, Ordering::SeqCst)
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn project(root_path: &str) -> ProjectIndexEntry {
    ProjectIndexEntry {
        root_path: root_path.into(),
        name: "My Film".into(),
        aspect_ratio: "16:9".into(),
        active_stage: "idea".into(),
        scene_count: 2,
        chapter_count: 1,
        revision: 1,
        thumbnail_rel_path: None,
        last_opened_at: "2026-12-11T00:00:00Z".into(),
        updated_at: "2026-12-11T00:00:00Z".into(),
    }
}

fn audit(project_root: &str, summary: &str) -> AuditLogEntry {
    AuditLogEntry {
        id: 0,
        project_root: project_root.into(),
        revision: 2,
        actor_kind: "ui".into(),
        actor_name: "studio".into(),
        tool_name: None,
        summary: summary.into(),
        changed_fields_json: "[\"script\"]".into(),
        snapshot_filename: None,
        created_at: "2026-12-11T00:00:00Z".into(),
    }
}

/// TC01: WAL mode, `user_version = 1`, rows survive a close + re-open.
#[test]
fn wal_init_preserves_rows_across_reopen() {
    let dir = temp_app_data_dir("tc01");
    let root = dir.join("film").display().to_string();
    {
        let db = StudioDb::open(&dir).unwrap();
        assert_eq!(db.journal_mode().unwrap(), "wal");
        assert_eq!(db.user_version().unwrap(), 1);
        assert!(db.foreign_keys_enabled().unwrap());
        db.upsert_project(&project(&root)).unwrap();
        db.insert_audit_log(&audit(&root, "created")).unwrap();
    }
    let db = StudioDb::open(&dir).unwrap();
    assert_eq!(db.journal_mode().unwrap(), "wal");
    assert_eq!(db.user_version().unwrap(), 1);
    let projects = db.list_recent_projects(50).unwrap();
    assert_eq!(projects.len(), 1);
    assert_eq!(projects[0].root_path, root);
    assert_eq!(projects[0].name, "My Film");
    assert_eq!(projects[0].scene_count, 2);
    let logs = db.list_audit_logs(&root, 50).unwrap();
    assert_eq!(logs.len(), 1);
    assert_eq!(logs[0].summary, "created");
    assert_eq!(logs[0].changed_fields_json, "[\"script\"]");
    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}

/// Legacy upgrade (`PS12`): a pre-migration database file (tables present,
/// `user_version = 0`) keeps its rows and is stamped `user_version = 1`.
#[test]
fn legacy_database_is_upgraded_without_losing_rows() {
    let dir = temp_app_data_dir("legacy");
    {
        let conn = Connection::open(dir.join("studio.db")).unwrap();
        conn.execute_batch(
            "CREATE TABLE projects_index (
                root_path TEXT NOT NULL PRIMARY KEY,
                name TEXT NOT NULL,
                aspect_ratio TEXT NOT NULL,
                active_stage TEXT NOT NULL DEFAULT 'idea',
                scene_count INTEGER NOT NULL DEFAULT 0,
                chapter_count INTEGER NOT NULL DEFAULT 0,
                revision INTEGER NOT NULL DEFAULT 1,
                thumbnail_rel_path TEXT NULL,
                last_opened_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            INSERT INTO projects_index
                (root_path, name, aspect_ratio, last_opened_at, updated_at)
            VALUES ('/legacy/film', 'Legacy', '9:16',
                    '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');",
        )
        .unwrap();
    }
    let db = StudioDb::open(&dir).unwrap();
    assert_eq!(db.user_version().unwrap(), 1);
    let projects = db.list_recent_projects(50).unwrap();
    assert_eq!(projects.len(), 1);
    assert_eq!(projects[0].name, "Legacy");
    assert_eq!(projects[0].active_stage, "idea");
    assert_eq!(projects[0].revision, 1);
    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}

/// TC02: 505 rows for project A prune to the 500 newest; project B is untouched.
#[test]
fn audit_retention_prunes_only_the_target_project() {
    let dir = temp_app_data_dir("tc02");
    let db = StudioDb::open(&dir).unwrap();
    for i in 1..=3 {
        db.insert_audit_log(&audit("/films/b", &format!("b{i}"))).unwrap();
    }
    for i in 1..=505 {
        db.insert_audit_log(&audit("/films/a", &format!("a{i}"))).unwrap();
    }
    let a = db.list_audit_logs("/films/a", 500).unwrap();
    assert_eq!(a.len(), 500);
    assert_eq!(a.first().unwrap().summary, "a505");
    assert_eq!(a.last().unwrap().summary, "a6");
    let b = db.list_audit_logs("/films/b", 500).unwrap();
    assert_eq!(b.len(), 3);
    assert_eq!(b.first().unwrap().summary, "b3");
    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn prune_missing_projects_deletes_only_missing_paths() {
    let dir = temp_app_data_dir("prune");
    let existing = dir.join("still-here");
    std::fs::create_dir_all(&existing).unwrap();
    let db = StudioDb::open(&dir).unwrap();
    db.upsert_project(&project(&existing.display().to_string())).unwrap();
    db.upsert_project(&project(&dir.join("gone").display().to_string())).unwrap();
    assert_eq!(db.prune_missing_projects().unwrap(), 1);
    let projects = db.list_recent_projects(50).unwrap();
    assert_eq!(projects.len(), 1);
    assert_eq!(projects[0].root_path, existing.display().to_string());
    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}
