//! Embedded SQLite catalog (`<appDataDir>/studio.db`) owned exclusively by `studio-rust`.
//!
//! Holds the cross-project index and the agent audit log (see the
//! `add-workspace-state-and-sqlite` change, analysis `## Database design` for the exact
//! two-table allowlist). Project documents themselves stay folder-native in
//! `<project_root>/project.json`; this database never stores project content or secrets.
//! All queries run on a mutex-guarded connection and are called from Tauri commands via
//! `tokio::task::spawn_blocking`, so SQLite I/O never blocks the async runtime (`PS2`, `S8`).

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use crate::error::AppResult;

/// Newest audit rows kept per `project_root` (older rows are pruned, scoped per project).
pub const AUDIT_LOG_RETENTION: i64 = 500;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectIndexEntry {
    pub root_path: String,
    pub name: String,
    pub aspect_ratio: String,
    #[serde(default = "default_active_stage")]
    pub active_stage: String,
    #[serde(default)]
    pub scene_count: i64,
    #[serde(default)]
    pub chapter_count: i64,
    #[serde(default = "default_revision")]
    pub revision: i64,
    #[serde(default)]
    pub thumbnail_rel_path: Option<String>,
    pub last_opened_at: String,
    pub updated_at: String,
}

fn default_active_stage() -> String {
    "idea".into()
}

fn default_revision() -> i64 {
    1
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditLogEntry {
    #[serde(default)]
    pub id: i64,
    pub project_root: String,
    pub revision: i64,
    pub actor_kind: String,
    pub actor_name: String,
    #[serde(default)]
    pub tool_name: Option<String>,
    pub summary: String,
    pub changed_fields_json: String,
    #[serde(default)]
    pub snapshot_filename: Option<String>,
    pub created_at: String,
}

pub struct StudioDb {
    path: PathBuf,
    conn: Mutex<Connection>,
}

impl StudioDb {
    /// Open (creating if needed) `<app_data_dir>/studio.db` and apply the additive
    /// `user_version = 1` migration. Existing rows are always preserved (`PS12`).
    pub fn open(app_data_dir: &Path) -> AppResult<Self> {
        std::fs::create_dir_all(app_data_dir)?;
        let path = app_data_dir.join("studio.db");
        let mut conn = Connection::open(&path)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.pragma_update(None, "busy_timeout", 5000)?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        migrate(&mut conn)?;
        Ok(Self {
            path,
            conn: Mutex::new(conn),
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn journal_mode(&self) -> AppResult<String> {
        let conn = self.lock();
        Ok(conn.pragma_query_value(None, "journal_mode", |row| row.get(0))?)
    }

    pub fn user_version(&self) -> AppResult<i64> {
        let conn = self.lock();
        Ok(conn.pragma_query_value(None, "user_version", |row| row.get(0))?)
    }

    pub fn foreign_keys_enabled(&self) -> AppResult<bool> {
        let conn = self.lock();
        let value: i64 = conn.pragma_query_value(None, "foreign_keys", |row| row.get(0))?;
        Ok(value == 1)
    }

    /// Insert or refresh the index row for a project, keyed by canonical `root_path`.
    pub fn upsert_project(&self, entry: &ProjectIndexEntry) -> AppResult<()> {
        let conn = self.lock();
        conn.execute(
            "INSERT INTO projects_index \
             (root_path, name, aspect_ratio, active_stage, scene_count, chapter_count, \
              revision, thumbnail_rel_path, last_opened_at, updated_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10) \
             ON CONFLICT(root_path) DO UPDATE SET \
              name = excluded.name, \
              aspect_ratio = excluded.aspect_ratio, \
              active_stage = excluded.active_stage, \
              scene_count = excluded.scene_count, \
              chapter_count = excluded.chapter_count, \
              revision = excluded.revision, \
              thumbnail_rel_path = excluded.thumbnail_rel_path, \
              last_opened_at = excluded.last_opened_at, \
              updated_at = excluded.updated_at",
            params![
                entry.root_path,
                entry.name,
                entry.aspect_ratio,
                entry.active_stage,
                entry.scene_count,
                entry.chapter_count,
                entry.revision,
                entry.thumbnail_rel_path,
                entry.last_opened_at,
                entry.updated_at,
            ],
        )?;
        Ok(())
    }

    /// Most recently opened projects first. `limit` is clamped to `1..=200` (`S3`).
    pub fn list_recent_projects(&self, limit: i64) -> AppResult<Vec<ProjectIndexEntry>> {
        let conn = self.lock();
        let mut stmt = conn.prepare(
            "SELECT root_path, name, aspect_ratio, active_stage, scene_count, chapter_count, \
                    revision, thumbnail_rel_path, last_opened_at, updated_at \
             FROM projects_index ORDER BY last_opened_at DESC LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![limit.clamp(1, 200)], |row| {
            Ok(ProjectIndexEntry {
                root_path: row.get(0)?,
                name: row.get(1)?,
                aspect_ratio: row.get(2)?,
                active_stage: row.get(3)?,
                scene_count: row.get(4)?,
                chapter_count: row.get(5)?,
                revision: row.get(6)?,
                thumbnail_rel_path: row.get(7)?,
                last_opened_at: row.get(8)?,
                updated_at: row.get(9)?,
            })
        })?;
        let mut entries = Vec::new();
        for row in rows {
            entries.push(row?);
        }
        Ok(entries)
    }

    /// Drop index rows whose project folder no longer exists on disk, deleting strictly
    /// by exact primary key. Returns how many rows were removed.
    pub fn prune_missing_projects(&self) -> AppResult<usize> {
        let root_paths: Vec<String> = {
            let conn = self.lock();
            let mut stmt = conn.prepare("SELECT root_path FROM projects_index")?;
            let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
            let mut paths = Vec::new();
            for row in rows {
                paths.push(row?);
            }
            paths
        };
        let mut removed = 0;
        for root_path in root_paths {
            if !Path::new(&root_path).exists() {
                let conn = self.lock();
                removed += conn.execute(
                    "DELETE FROM projects_index WHERE root_path = ?1",
                    params![root_path],
                )?;
            }
        }
        Ok(removed)
    }

    /// Append one audit row and prune that project back to the newest
    /// [`AUDIT_LOG_RETENTION`] rows, in a single transaction. Other projects are untouched.
    pub fn insert_audit_log(&self, entry: &AuditLogEntry) -> AppResult<i64> {
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        tx.execute(
            "INSERT INTO agent_audit_logs \
             (project_root, revision, actor_kind, actor_name, tool_name, summary, \
              changed_fields_json, snapshot_filename, created_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                entry.project_root,
                entry.revision,
                entry.actor_kind,
                entry.actor_name,
                entry.tool_name,
                entry.summary,
                entry.changed_fields_json,
                entry.snapshot_filename,
                entry.created_at,
            ],
        )?;
        let id = tx.last_insert_rowid();
        tx.execute(
            "DELETE FROM agent_audit_logs WHERE project_root = ?1 AND id NOT IN \
             (SELECT id FROM agent_audit_logs WHERE project_root = ?1 \
              ORDER BY id DESC LIMIT ?2)",
            params![entry.project_root, AUDIT_LOG_RETENTION],
        )?;
        tx.commit()?;
        Ok(id)
    }

    /// Newest audit rows for one project first. `limit` is clamped to `1..=500` (`S3`).
    pub fn list_audit_logs(
        &self,
        project_root: &str,
        limit: i64,
    ) -> AppResult<Vec<AuditLogEntry>> {
        let conn = self.lock();
        let mut stmt = conn.prepare(
            "SELECT id, project_root, revision, actor_kind, actor_name, tool_name, summary, \
                    changed_fields_json, snapshot_filename, created_at \
             FROM agent_audit_logs WHERE project_root = ?1 \
             ORDER BY created_at DESC, id DESC LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![project_root, limit.clamp(1, AUDIT_LOG_RETENTION)], |row| {
            Ok(AuditLogEntry {
                id: row.get(0)?,
                project_root: row.get(1)?,
                revision: row.get(2)?,
                actor_kind: row.get(3)?,
                actor_name: row.get(4)?,
                tool_name: row.get(5)?,
                summary: row.get(6)?,
                changed_fields_json: row.get(7)?,
                snapshot_filename: row.get(8)?,
                created_at: row.get(9)?,
            })
        })?;
        let mut entries = Vec::new();
        for row in rows {
            entries.push(row?);
        }
        Ok(entries)
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

/// Additive, idempotent schema migration (`PS12`): only the two approved tables, created
/// with `IF NOT EXISTS` inside one transaction; never drops or recreates user data.
fn migrate(conn: &mut Connection) -> AppResult<()> {
    let version: i64 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    if version >= 1 {
        return Ok(());
    }
    let tx = conn.transaction()?;
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS projects_index (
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
        CREATE INDEX IF NOT EXISTS idx_projects_index_last_opened_at
            ON projects_index(last_opened_at DESC);
        CREATE TABLE IF NOT EXISTS agent_audit_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            project_root TEXT NOT NULL,
            revision INTEGER NOT NULL,
            actor_kind TEXT NOT NULL,
            actor_name TEXT NOT NULL,
            tool_name TEXT NULL,
            summary TEXT NOT NULL,
            changed_fields_json TEXT NOT NULL,
            snapshot_filename TEXT NULL,
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_agent_audit_logs_project_created
            ON agent_audit_logs(project_root, created_at DESC);",
    )?;
    tx.pragma_update(None, "user_version", 1)?;
    tx.commit()?;
    Ok(())
}

#[cfg(test)]
mod tests {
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
}
