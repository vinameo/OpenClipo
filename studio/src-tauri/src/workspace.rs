//! Authoritative in-RAM workspace state for the active project (`studio-rust`).
//!
//! `WorkspaceState` is the single source of truth shared by Tauri IPC commands and the
//! upcoming embedded MCP server: it holds the active [`ProjectDocument`] under a
//! `tokio::sync::Mutex`, tracks a monotonic `revision`, merges concurrent patches at
//! field granularity over a 64-revision changed-field ring buffer, coalesces atomic
//! `project.json` flushes (1500 ms, or immediately on save/exit), emits
//! `workspace://state-updated`, and enforces the `$HOME` project-path sandbox
//! (`validate_project_path`). See the `add-workspace-state-and-sqlite` change,
//! `specs/studio/workspace-state` and `design.md` decisions 2-4.

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tauri::Emitter;
use tokio::sync::Mutex;

use crate::commands::project::PROJECT_FILE;
use crate::db::{ProjectIndexEntry, StudioDb};
use crate::error::{AppError, AppResult, RevisionConflict};

/// Tauri event emitted after every accepted workspace mutation.
pub const WORKSPACE_EVENT: &str = "workspace://state-updated";
/// Coalescing window for atomic `project.json` flushes after the last edit.
pub const FLUSH_DELAY: Duration = Duration::from_millis(1500);
/// Changed-field revisions kept in RAM for field-level merge.
pub const RING_CAPACITY: usize = 64;

const BLOCKED_SEGMENTS: [&str; 8] = [
    ".ssh", ".gnupg", ".aws", ".kube", ".git", ".config", "library", "appdata",
];

fn default_revision() -> u64 {
    1
}

fn default_version() -> u32 {
    1
}

fn default_aspect_ratio() -> String {
    "16:9".into()
}

/// Canonical 5-step stage. Legacy 6-step names normalize on deserialize:
/// `"images" -> "assets"`, `"motion" | "film" -> "production"`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StageId {
    #[default]
    Idea,
    Script,
    #[serde(alias = "images")]
    Assets,
    Storyboard,
    #[serde(alias = "motion", alias = "film")]
    Production,
}

impl StageId {
    pub fn as_str(&self) -> &'static str {
        match self {
            StageId::Idea => "idea",
            StageId::Script => "script",
            StageId::Assets => "assets",
            StageId::Storyboard => "storyboard",
            StageId::Production => "production",
        }
    }
}

/// Who last mutated the document: `{ kind: "ui" | "mcp", actor, tool?, summary? }`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActorAttribution {
    pub kind: String,
    pub actor: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Idea {
    #[serde(default)]
    pub brief: String,
    #[serde(default)]
    pub expanded: String,
    /// Unknown fields from newer builds are preserved verbatim (`S10`).
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

/// One scene. The production-metadata fields are optional and additive (`S10`, `L1`);
/// unknown fields survive a load/save round-trip through `extra`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Scene {
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub narration: String,
    #[serde(default)]
    pub image_prompt: String,
    #[serde(default)]
    pub motion_prompt: String,
    #[serde(default)]
    pub duration_sec: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub voice: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chapter: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visual_desc: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub emotion: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shot_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sfx_cue: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub still_asset: Option<Value>,
    /// `"static" | "split_3step"` when present.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub still_mode: Option<String>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

/// The whole `project.json` document, backward-compatible with legacy files:
/// a missing `revision` defaults to `1`, legacy stage names normalize, and unknown
/// top-level fields are preserved through `extra`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectDocument {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub name: String,
    /// Folder on disk; empty while the project is only in memory.
    #[serde(default)]
    pub root: String,
    #[serde(default = "default_aspect_ratio")]
    pub aspect_ratio: String,
    #[serde(default)]
    pub idea: Idea,
    #[serde(default)]
    pub script: String,
    #[serde(default)]
    pub scenes: Vec<Scene>,
    #[serde(default)]
    pub providers: BTreeMap<String, Value>,
    #[serde(default)]
    pub updated_at: String,
    #[serde(default = "default_revision")]
    pub revision: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_modified_by: Option<ActorAttribution>,
    #[serde(default, alias = "stage")]
    pub active_stage: StageId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selected_scene_id: Option<String>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

impl ProjectDocument {
    /// Enforce invariants after parsing any (possibly legacy) document.
    pub fn normalize(&mut self) {
        if self.revision < 1 {
            self.revision = 1;
        }
    }

    pub fn validate(&self) -> AppResult<()> {
        for scene in &self.scenes {
            if let Some(mode) = &scene.still_mode {
                if !matches!(mode.as_str(), "static" | "split_3step") {
                    return Err(AppError::Invalid(format!(
                        "scene {} stillMode must be \"static\" or \"split_3step\", got {mode:?}",
                        scene.id
                    )));
                }
            }
        }
        Ok(())
    }

    fn chapter_count(&self) -> i64 {
        let chapters: BTreeSet<&str> = self
            .scenes
            .iter()
            .filter_map(|scene| scene.chapter.as_deref())
            .collect();
        chapters.len() as i64
    }

    /// The `projects_index` row for this document at `root`.
    pub fn index_entry(
        &self,
        root: &Path,
        last_opened_at: String,
        updated_at: String,
    ) -> ProjectIndexEntry {
        ProjectIndexEntry {
            root_path: root.display().to_string(),
            name: self.name.clone(),
            aspect_ratio: self.aspect_ratio.clone(),
            active_stage: self.active_stage.as_str().to_string(),
            scene_count: self.scenes.len() as i64,
            chapter_count: self.chapter_count(),
            revision: self.revision as i64,
            thumbnail_rel_path: self.scenes.iter().find_map(|scene| {
                scene
                    .still_asset
                    .as_ref()
                    .and_then(Value::as_str)
                    .map(str::to_string)
            }),
            last_opened_at,
            updated_at,
        }
    }
}

/// A mergeable field: `name | aspectRatio | idea | script | providers |
/// scenes:order | scene:<id>`.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct FieldKey(pub String);

impl FieldKey {
    pub fn parse(raw: &str) -> AppResult<Self> {
        let valid = matches!(
            raw,
            "name" | "aspectRatio" | "idea" | "script" | "providers" | "scenes:order"
        ) || raw
            .strip_prefix("scene:")
            .is_some_and(|id| !id.is_empty() && !id.contains(char::is_whitespace));
        if valid {
            Ok(Self(raw.to_string()))
        } else {
            Err(AppError::Invalid(format!("unknown dirty field: {raw:?}")))
        }
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Display for FieldKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

/// Snapshot handed to the UI / event listeners:
/// `{ project, root, revision, activeStage, selectedSceneId, changedFields, source }`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSnapshot {
    pub project: ProjectDocument,
    pub root: String,
    pub revision: u64,
    pub active_stage: StageId,
    pub selected_scene_id: Option<String>,
    pub changed_fields: Vec<String>,
    pub source: String,
}

#[derive(Default)]
struct Inner {
    root: Option<PathBuf>,
    document: Option<ProjectDocument>,
    ring: VecDeque<(u64, BTreeSet<FieldKey>)>,
    pending_flush: bool,
}

/// The authoritative workspace: one active project, guarded by an async mutex.
pub struct WorkspaceState {
    inner: Mutex<Inner>,
    db: Option<Arc<StudioDb>>,
    flush_generation: AtomicU64,
}

impl Default for WorkspaceState {
    fn default() -> Self {
        Self::new()
    }
}

impl WorkspaceState {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(Inner::default()),
            db: None,
            flush_generation: AtomicU64::new(0),
        }
    }

    pub fn with_db(db: Arc<StudioDb>) -> Self {
        Self {
            db: Some(db),
            ..Self::new()
        }
    }

    fn snapshot_of(inner: &Inner, changed_fields: Vec<String>, source: &str) -> Option<WorkspaceSnapshot> {
        let document = inner.document.clone()?;
        Some(WorkspaceSnapshot {
            revision: document.revision,
            active_stage: document.active_stage,
            selected_scene_id: document.selected_scene_id.clone(),
            root: inner
                .root
                .as_ref()
                .map(|root| root.display().to_string())
                .unwrap_or_default(),
            project: document,
            changed_fields,
            source: source.to_string(),
        })
    }

    pub async fn snapshot(&self) -> Option<WorkspaceSnapshot> {
        let inner = self.inner.lock().await;
        Self::snapshot_of(&inner, Vec::new(), "snapshot")
    }

    /// Make `document` at `root` the active project (create/load). The merge ring
    /// starts empty; the document is assumed already persisted by the caller.
    pub async fn open(
        &self,
        root: PathBuf,
        mut document: ProjectDocument,
        source: &str,
    ) -> WorkspaceSnapshot {
        document.normalize();
        document.root = root.display().to_string();
        let mut inner = self.inner.lock().await;
        inner.root = Some(root);
        inner.document = Some(document);
        inner.ring.clear();
        inner.pending_flush = false;
        Self::snapshot_of(&inner, Vec::new(), source).expect("document just set")
    }

    /// Replace the active document wholesale (explicit `save_project`). Replacing the
    /// same project advances the revision monotonically instead of trusting the
    /// caller's possibly-legacy revision; a different root starts from its own.
    pub async fn replace_document(
        &self,
        root: PathBuf,
        mut document: ProjectDocument,
        source: &str,
    ) -> AppResult<WorkspaceSnapshot> {
        document.normalize();
        document.validate()?;
        document.root = root.display().to_string();
        let mut inner = self.inner.lock().await;
        let same_root = inner.root.as_deref() == Some(root.as_path());
        let mut changed: BTreeSet<FieldKey> = BTreeSet::new();
        if same_root {
            if let Some(current) = &inner.document {
                document.revision = current.revision + 1;
            }
            for field in ["name", "aspectRatio", "idea", "script", "providers", "scenes:order"] {
                changed.insert(FieldKey(field.to_string()));
            }
            for scene in &document.scenes {
                changed.insert(FieldKey(format!("scene:{}", scene.id)));
            }
            let revision = document.revision;
            inner.ring.push_back((revision, changed.clone()));
            while inner.ring.len() > RING_CAPACITY {
                inner.ring.pop_front();
            }
        } else {
            inner.ring.clear();
        }
        document.last_modified_by = Some(actor_for(source));
        inner.root = Some(root);
        inner.document = Some(document);
        inner.pending_flush = true;
        Ok(Self::snapshot_of(
            &inner,
            changed.iter().map(FieldKey::to_string).collect(),
            source,
        )
        .expect("document just set"))
    }

    /// Apply a field-level patch with revision merge. Disjoint stale patches merge;
    /// overlapping stale patches (or a gap over the 64-revision ring) fail with
    /// `REVISION_CONFLICT` and leave the state untouched, unless `force`.
    pub async fn apply_patch(
        &self,
        base_revision: u64,
        patch: &Value,
        dirty_fields: &[String],
        force: bool,
        source: &str,
    ) -> AppResult<WorkspaceSnapshot> {
        let dirty: BTreeSet<FieldKey> = dirty_fields
            .iter()
            .map(|field| FieldKey::parse(field))
            .collect::<AppResult<_>>()?;
        let patch_obj = patch_object(patch)?;

        let mut inner = self.inner.lock().await;
        let current = inner
            .document
            .clone()
            .ok_or_else(|| AppError::Invalid("no active project in workspace".into()))?;
        let revision = current.revision;

        if base_revision > revision {
            return Err(conflict(&current, dirty.iter().cloned().collect()));
        }
        if !force && revision - base_revision > RING_CAPACITY as u64 {
            return Err(conflict(&current, dirty.iter().cloned().collect()));
        }
        if !force && base_revision < revision {
            let changed_since: BTreeSet<FieldKey> = inner
                .ring
                .iter()
                .filter(|(rev, _)| *rev > base_revision && *rev <= revision)
                .flat_map(|(_, fields)| fields.iter().cloned())
                .collect();
            // Revisions older than the ring cannot be proven disjoint.
            let oldest_known = inner.ring.front().map(|(rev, _)| *rev);
            let ring_covers = match oldest_known {
                Some(oldest) => oldest <= base_revision + 1,
                None => base_revision == revision,
            };
            if !ring_covers {
                return Err(conflict(&current, dirty.iter().cloned().collect()));
            }
            let overlap: Vec<FieldKey> = dirty.intersection(&changed_since).cloned().collect();
            if !overlap.is_empty() {
                return Err(conflict(&current, overlap));
            }
        }

        let mut document = current;
        for field in &dirty {
            apply_field(&mut document, patch_obj, field)?;
        }
        if let Some(stage) = patch_obj.get("activeStage").or_else(|| patch_obj.get("stage")) {
            document.active_stage = serde_json::from_value(stage.clone())?;
        }
        if let Some(selected) = patch_obj.get("selectedSceneId") {
            document.selected_scene_id = serde_json::from_value(selected.clone())?;
        }
        if let Some(updated_at) = patch_obj.get("updatedAt").and_then(Value::as_str) {
            document.updated_at = updated_at.to_string();
        } else {
            document.updated_at = now_iso8601_utc();
        }
        document.validate()?;
        document.revision = revision + 1;
        document.last_modified_by = Some(actor_for(source));

        let new_revision = document.revision;
        inner.ring.push_back((new_revision, dirty.clone()));
        while inner.ring.len() > RING_CAPACITY {
            inner.ring.pop_front();
        }
        inner.document = Some(document);
        inner.pending_flush = true;
        Ok(Self::snapshot_of(
            &inner,
            dirty.iter().map(FieldKey::to_string).collect(),
            source,
        )
        .expect("document just set"))
    }

    /// Write the active document to `<root>/project.json` atomically, if any.
    /// Returns whether a file was written. Used on explicit save and app exit.
    pub async fn flush_now(&self) -> AppResult<bool> {
        let (root, document) = {
            let inner = self.inner.lock().await;
            match (&inner.root, &inner.document) {
                (Some(root), Some(document)) => (root.clone(), document.clone()),
                _ => return Ok(false),
            }
        };
        write_document_atomic(&root, &document)?;
        let mut inner = self.inner.lock().await;
        // Only clear the flag if nothing newer arrived while writing.
        if inner
            .document
            .as_ref()
            .is_some_and(|doc| doc.revision == document.revision)
        {
            inner.pending_flush = false;
        }
        Ok(true)
    }

    async fn flush_pending(&self) -> AppResult<bool> {
        let pending = self.inner.lock().await.pending_flush;
        if !pending {
            return Ok(false);
        }
        let written = self.flush_now().await?;
        if written {
            self.upsert_index(true).await?;
        }
        Ok(written)
    }

    /// Coalesce disk writes: flush 1500 ms after the last accepted edit.
    pub fn schedule_flush(self: &Arc<Self>) {
        let generation = self.flush_generation.fetch_add(1, Ordering::SeqCst) + 1;
        let state = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(FLUSH_DELAY).await;
            if state.flush_generation.load(Ordering::SeqCst) == generation {
                if let Err(error) = state.flush_pending().await {
                    eprintln!("workspace flush failed: {error}");
                }
            }
        });
    }

    /// Upsert the active project into `projects_index` (no-op without a database).
    /// `preserve_last_opened` keeps the original open time on save/flush upserts.
    pub async fn upsert_index(&self, preserve_last_opened: bool) -> AppResult<()> {
        let Some(db) = &self.db else {
            return Ok(());
        };
        let (root, document) = {
            let inner = self.inner.lock().await;
            match (&inner.root, &inner.document) {
                (Some(root), Some(document)) => (root.clone(), document.clone()),
                _ => return Ok(()),
            }
        };
        let db = Arc::clone(db);
        tauri::async_runtime::spawn_blocking(move || {
            let now = now_iso8601_utc();
            let last_opened_at = if preserve_last_opened {
                db.list_recent_projects(200)?
                    .into_iter()
                    .find(|entry| entry.root_path == root.display().to_string())
                    .map(|entry| entry.last_opened_at)
                    .unwrap_or_else(|| now.clone())
            } else {
                now.clone()
            };
            let updated_at = if document.updated_at.is_empty() {
                now
            } else {
                document.updated_at.clone()
            };
            db.upsert_project(&document.index_entry(&root, last_opened_at, updated_at))
        })
        .await
        .map_err(|e| AppError::Invalid(format!("database task failed: {e}")))?
    }
}

fn actor_for(source: &str) -> ActorAttribution {
    let kind = if source == "mcp" { "mcp" } else { "ui" };
    ActorAttribution {
        kind: kind.to_string(),
        actor: source.to_string(),
        tool: None,
        summary: None,
    }
}

fn patch_object(patch: &Value) -> AppResult<&Map<String, Value>> {
    let obj = patch
        .as_object()
        .ok_or_else(|| AppError::Invalid("patch must be a JSON object".into()))?;
    // Accept both a bare partial project and `{ patch: { ... } }`.
    if let Some(inner) = obj.get("patch").and_then(Value::as_object) {
        let has_field = ["name", "aspectRatio", "idea", "script", "providers", "scenes"]
            .iter()
            .any(|field| obj.contains_key(*field));
        if !has_field {
            return Ok(inner);
        }
    }
    Ok(obj)
}

fn apply_field(document: &mut ProjectDocument, patch: &Map<String, Value>, field: &FieldKey) -> AppResult<()> {
    let missing = || AppError::Invalid(format!("patch is missing dirty field {field}"));
    match field.as_str() {
        "name" => {
            document.name = patch
                .get("name")
                .and_then(Value::as_str)
                .ok_or_else(missing)?
                .to_string();
        }
        "aspectRatio" => {
            document.aspect_ratio = patch
                .get("aspectRatio")
                .and_then(Value::as_str)
                .ok_or_else(missing)?
                .to_string();
        }
        "script" => {
            document.script = patch
                .get("script")
                .and_then(Value::as_str)
                .ok_or_else(missing)?
                .to_string();
        }
        "idea" => {
            document.idea = serde_json::from_value(patch.get("idea").cloned().ok_or_else(missing)?)?;
        }
        "providers" => {
            document.providers =
                serde_json::from_value(patch.get("providers").cloned().ok_or_else(missing)?)?;
        }
        "scenes:order" => {
            if let Some(order) = patch
                .get("sceneOrder")
                .or_else(|| patch.get("orderIds"))
                .and_then(Value::as_array)
            {
                let ids: Vec<&str> = order.iter().filter_map(Value::as_str).collect();
                let mut reordered: Vec<Scene> = Vec::with_capacity(document.scenes.len());
                for id in &ids {
                    if let Some(pos) = document.scenes.iter().position(|scene| scene.id == *id) {
                        reordered.push(document.scenes.remove(pos));
                    }
                }
                reordered.append(&mut document.scenes);
                document.scenes = reordered;
            } else if let Some(scenes) = patch.get("scenes") {
                document.scenes = serde_json::from_value(scenes.clone())?;
            } else {
                return Err(missing());
            }
        }
        other => {
            let id = other.strip_prefix("scene:").expect("FieldKey validated");
            let scene_value = patch
                .get(other)
                .cloned()
                .or_else(|| {
                    patch
                        .get("scenes")
                        .and_then(Value::as_array)
                        .and_then(|scenes| {
                            scenes
                                .iter()
                                .find(|scene| scene.get("id").and_then(Value::as_str) == Some(id))
                                .cloned()
                        })
                })
                .or_else(|| patch.get("scene").cloned())
                .ok_or_else(missing)?;
            let mut scene: Scene = serde_json::from_value(scene_value)?;
            scene.id = id.to_string();
            match document.scenes.iter_mut().find(|existing| existing.id == id) {
                Some(existing) => *existing = scene,
                None => document.scenes.push(scene),
            }
        }
    }
    Ok(())
}

fn latest_value(document: &ProjectDocument, field: &FieldKey) -> Value {
    match field.as_str() {
        "name" => Value::String(document.name.clone()),
        "aspectRatio" => Value::String(document.aspect_ratio.clone()),
        "script" => Value::String(document.script.clone()),
        "idea" => serde_json::to_value(&document.idea).unwrap_or(Value::Null),
        "providers" => serde_json::to_value(&document.providers).unwrap_or(Value::Null),
        "scenes:order" => Value::Array(
            document
                .scenes
                .iter()
                .map(|scene| Value::String(scene.id.clone()))
                .collect(),
        ),
        other => {
            let id = other.strip_prefix("scene:").unwrap_or_default();
            document
                .scenes
                .iter()
                .find(|scene| scene.id == id)
                .and_then(|scene| serde_json::to_value(scene).ok())
                .unwrap_or(Value::Null)
        }
    }
}

fn conflict(document: &ProjectDocument, fields: Vec<FieldKey>) -> AppError {
    let latest_values: Map<String, Value> = fields
        .iter()
        .map(|field| (field.to_string(), latest_value(document, field)))
        .collect();
    AppError::Conflict(RevisionConflict {
        code: "REVISION_CONFLICT".to_string(),
        current_revision: document.revision,
        conflicting_fields: fields.iter().map(FieldKey::to_string).collect(),
        latest_values,
    })
}

/// Atomically write `<root>/project.json` via `project.json.tmp` + `rename`.
pub fn write_document_atomic(root: &Path, document: &ProjectDocument) -> AppResult<()> {
    std::fs::create_dir_all(root)?;
    let file = root.join(PROJECT_FILE);
    let tmp = file.with_extension("json.tmp");
    let mut text = serde_json::to_string_pretty(document)?;
    text.push('\n');
    std::fs::write(&tmp, text)?;
    std::fs::rename(&tmp, &file)?;
    Ok(())
}

pub fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("USERPROFILE")
                .filter(|value| !value.is_empty())
                .map(PathBuf::from)
        })
}

fn sandbox_error(message: String) -> AppError {
    AppError::Sandbox(message)
}

/// Validate a project path against the `$HOME` sandbox, returning the resolved path.
/// Rejects empty/NUL/`..` paths before touching disk, resolves the deepest existing
/// ancestor (so symlinks pointing outside `$HOME` are caught), and blocks sensitive
/// or system directories with `PATH_OUTSIDE_SANDBOX`.
pub fn validate_project_path(path: &str) -> AppResult<PathBuf> {
    let home = home_dir()
        .ok_or_else(|| sandbox_error("cannot determine $HOME for path sandbox".into()))?;
    validate_project_path_with_home(path, &home)
}

pub fn validate_project_path_with_home(path: &str, home: &Path) -> AppResult<PathBuf> {
    if path.trim().is_empty() {
        return Err(sandbox_error("project path must not be empty".into()));
    }
    if path.contains('\0') {
        return Err(sandbox_error("project path must not contain NUL bytes".into()));
    }
    // `..` as a full segment on either separator, before any canonicalization.
    if path.split(['/', '\\']).any(|segment| segment == "..") {
        return Err(sandbox_error(format!(
            "project path must not contain \"..\" traversal: {path:?}"
        )));
    }
    let lowered = path.replace('\\', "/").to_lowercase();
    if lowered.starts_with("c:/windows") || lowered == "/system" || lowered.starts_with("/system/") {
        return Err(sandbox_error(format!(
            "project path is inside a system directory: {path:?}"
        )));
    }

    let expanded = if path == "~" {
        home.to_path_buf()
    } else if let Some(rest) = path.strip_prefix("~/").or_else(|| path.strip_prefix("~\\")) {
        home.join(rest)
    } else {
        PathBuf::from(path)
    };
    let absolute = if expanded.is_absolute() {
        expanded
    } else {
        home.join(expanded)
    };

    // Resolve the deepest existing ancestor (following symlinks), then re-append
    // the not-yet-existing leaf segments.
    let mut ancestor: &Path = &absolute;
    let mut leaf: Vec<std::ffi::OsString> = Vec::new();
    let resolved = loop {
        if ancestor.exists() {
            let mut resolved = std::fs::canonicalize(ancestor).map_err(|e| {
                sandbox_error(format!("cannot resolve project path {path:?}: {e}"))
            })?;
            for segment in leaf.iter().rev() {
                resolved.push(segment);
            }
            break resolved;
        }
        match (ancestor.parent(), ancestor.file_name()) {
            (Some(parent), Some(name)) => {
                leaf.push(name.to_os_string());
                ancestor = parent;
            }
            _ => {
                return Err(sandbox_error(format!(
                    "project path has no resolvable ancestor: {path:?}"
                )))
            }
        }
    };

    let home_canonical = std::fs::canonicalize(home).unwrap_or_else(|_| home.to_path_buf());
    let relative = resolved.strip_prefix(&home_canonical).map_err(|_| {
        sandbox_error(format!(
            "project path must be inside $HOME: {path:?}"
        ))
    })?;
    if relative.as_os_str().is_empty() {
        return Err(sandbox_error(
            "project path must be a folder inside $HOME, not $HOME itself".into(),
        ));
    }
    for component in relative.components() {
        if let Component::Normal(segment) = component {
            let segment = segment.to_string_lossy().to_lowercase();
            if BLOCKED_SEGMENTS.contains(&segment.as_str()) {
                return Err(sandbox_error(format!(
                    "project path is inside a sensitive directory ({segment}): {path:?}"
                )));
            }
        }
    }
    Ok(resolved)
}

/// UTC ISO-8601 timestamp (`YYYY-MM-DDTHH:MM:SSZ`) without a date dependency.
pub fn now_iso8601_utc() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or(0);
    let days = secs.div_euclid(86_400);
    let day_secs = secs.rem_euclid(86_400);
    // Civil-from-days algorithm (Howard Hinnant).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    format!(
        "{year:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z",
        day_secs / 3600,
        (day_secs % 3600) / 60,
        day_secs % 60
    )
}

/// Emit `workspace://state-updated` with the snapshot payload.
pub fn emit_snapshot(app: &tauri::AppHandle, snapshot: &WorkspaceSnapshot) {
    let _ = app.emit(WORKSPACE_EVENT, snapshot);
}

#[tauri::command]
pub async fn get_workspace_snapshot(
    state: tauri::State<'_, Arc<WorkspaceState>>,
) -> AppResult<Option<WorkspaceSnapshot>> {
    Ok(state.snapshot().await)
}

/// Push a debounced field-level draft from the UI into the authoritative state.
/// Accepted patches emit `workspace://state-updated` and schedule the coalesced
/// 1500 ms atomic flush; overlapping stale patches return `REVISION_CONFLICT`.
#[tauri::command]
pub async fn sync_project_draft(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<WorkspaceState>>,
    base_revision: u64,
    patch: Value,
    dirty_fields: Vec<String>,
    force: Option<bool>,
    source: Option<String>,
) -> AppResult<WorkspaceSnapshot> {
    let source = source.unwrap_or_else(|| "ui".to_string());
    let snapshot = state
        .apply_patch(base_revision, &patch, &dirty_fields, force.unwrap_or(false), &source)
        .await?;
    emit_snapshot(&app, &snapshot);
    state.schedule_flush();
    Ok(snapshot)
}

#[cfg(test)]
mod tests {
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
}
