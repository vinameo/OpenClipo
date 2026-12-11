//! Project folders on disk, wired through the authoritative [`WorkspaceState`].
//!
//! A project is a folder:
//! ```text
//! My Film/
//!   project.json        <- the whole Studio state (idea, script, scenes, timeline)
//!   assets/images/      <- generated or imported stills
//!   assets/video/       <- generated motion clips
//!   assets/audio/       <- voice, music, sfx
//!   assets/cutout/      <- production cutouts (pose + mouth + blink)
//!   tts/                <- synthesized narration
//!   renders/            <- previews and final exports
//!   .history/           <- agent snapshots (F01.4)
//! ```
//! Every entry point validates its path with `validate_project_path` (`$HOME`
//! sandbox) before touching disk, keeps `WorkspaceState` as the in-RAM source of
//! truth, upserts `projects_index`, and emits `workspace://state-updated`.
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::workspace::{
    emit_snapshot, validate_project_path, write_document_atomic, ProjectDocument, WorkspaceState,
};

pub const PROJECT_FILE: &str = "project.json";
pub const SUBDIRS: [&str; 7] = [
    "assets/images",
    "assets/video",
    "assets/audio",
    "assets/cutout",
    "tts",
    "renders",
    ".history",
];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectHandle {
    pub root: String,
    pub file: String,
}

fn ensure_layout(root: &Path) -> AppResult<()> {
    for d in SUBDIRS {
        std::fs::create_dir_all(root.join(d))?;
    }
    Ok(())
}

/// Create `<parent>/<name>/` with the standard layout and an initial project.json,
/// make it the active workspace project, and index it in `projects_index`.
#[tauri::command]
pub async fn create_project(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<WorkspaceState>>,
    parent: String,
    name: String,
    initial: serde_json::Value,
) -> AppResult<ProjectHandle> {
    let name = name.trim();
    if name.is_empty() || name.contains(['/', '\\']) || name == ".." {
        return Err(AppError::Invalid("project name is empty or has a slash".into()));
    }
    let parent = validate_project_path(&parent)?;
    let root = validate_project_path(&parent.join(name).display().to_string())?;
    if root.join(PROJECT_FILE).exists() {
        return Err(AppError::Invalid(format!(
            "a project already exists at {}",
            root.display()
        )));
    }
    let mut document: ProjectDocument = serde_json::from_value(initial)?;
    document.normalize();
    document.validate()?;
    document.name = name.to_string();
    document.root = root.display().to_string();

    ensure_layout(&root)?;
    write_document_atomic(&root, &document)?;
    let snapshot = state.open(root.clone(), document, "ui").await;
    state.upsert_index(false).await?;
    emit_snapshot(&app, &snapshot);
    Ok(ProjectHandle {
        root: root.display().to_string(),
        file: root.join(PROJECT_FILE).display().to_string(),
    })
}

/// Read project.json from a project folder into `WorkspaceState` (legacy files
/// default `revision = 1` and normalize legacy stage names), index it, and return
/// the document. Existing asset subdirectories are preserved.
#[tauri::command]
pub async fn load_project(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<WorkspaceState>>,
    root: String,
) -> AppResult<serde_json::Value> {
    let root = validate_project_path(&root)?;
    ensure_layout(&root)?;
    let text = std::fs::read_to_string(root.join(PROJECT_FILE))?;
    let mut document: ProjectDocument = serde_json::from_str(&text)?;
    document.normalize();
    document.validate()?;
    let snapshot = state.open(root, document, "load").await;
    state.upsert_index(false).await?;
    emit_snapshot(&app, &snapshot);
    Ok(serde_json::to_value(&snapshot.project)?)
}

/// Explicit save: replace the active document, flush `project.json` atomically
/// right away (instead of waiting for the 1500 ms coalesced flush), and index it.
#[tauri::command]
pub async fn save_project(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<WorkspaceState>>,
    root: String,
    data: serde_json::Value,
) -> AppResult<()> {
    let root = validate_project_path(&root)?;
    let document: ProjectDocument = serde_json::from_value(data)?;
    ensure_layout(&root)?;
    let snapshot = state.replace_document(root, document, "ui").await?;
    state.flush_now().await?;
    state.upsert_index(true).await?;
    emit_snapshot(&app, &snapshot);
    Ok(())
}

/// Save bytes (e.g. an image a provider returned) into the project's assets.
/// `rel` is relative to the project root and must stay inside it.
#[tauri::command]
pub async fn write_asset(root: String, rel: String, bytes: Vec<u8>) -> AppResult<String> {
    let root = validate_project_path(&root)?;
    let path = safe_join(&root, &rel)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(&path, bytes)?;
    Ok(path.display().to_string())
}

pub fn safe_join(root: &Path, rel: &str) -> AppResult<PathBuf> {
    let rel_path = Path::new(rel);
    if rel_path.is_absolute()
        || rel_path
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err(AppError::Invalid(format!(
            "path must stay inside the project: {rel}"
        )));
    }
    Ok(root.join(rel_path))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn safe_join_blocks_escape() {
        let root = Path::new("/tmp/p");
        assert!(safe_join(root, "assets/images/a.png").is_ok());
        assert!(safe_join(root, "../x").is_err());
        assert!(safe_join(root, "/etc/passwd").is_err());
    }
}
