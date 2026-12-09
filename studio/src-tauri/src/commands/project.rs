//! Project folders on disk.
//!
//! A project is a folder:
//! ```text
//! My Film/
//!   project.json        <- the whole Studio state (idea, script, scenes, timeline)
//!   assets/images/      <- generated or imported stills
//!   assets/video/       <- generated motion clips
//!   assets/audio/       <- voice, music, sfx
//!   renders/            <- previews and final exports
//! ```
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::error::{AppError, AppResult};

pub const PROJECT_FILE: &str = "project.json";
pub const SUBDIRS: [&str; 4] = ["assets/images", "assets/video", "assets/audio", "renders"];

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

/// Create `<parent>/<name>/` with the standard layout and an initial project.json.
#[tauri::command]
pub async fn create_project(parent: String, name: String, initial: serde_json::Value) -> AppResult<ProjectHandle> {
    let name = name.trim();
    if name.is_empty() || name.contains(['/', '\\']) {
        return Err(AppError::Invalid("project name is empty or has a slash".into()));
    }
    let root = PathBuf::from(parent).join(name);
    if root.join(PROJECT_FILE).exists() {
        return Err(AppError::Invalid(format!("a project already exists at {}", root.display())));
    }
    ensure_layout(&root)?;
    let file = root.join(PROJECT_FILE);
    write_json_atomic(&file, &initial)?;
    Ok(ProjectHandle { root: root.display().to_string(), file: file.display().to_string() })
}

/// Read project.json from a project folder.
#[tauri::command]
pub async fn load_project(root: String) -> AppResult<serde_json::Value> {
    let root = PathBuf::from(root);
    ensure_layout(&root)?;
    let text = std::fs::read_to_string(root.join(PROJECT_FILE))?;
    Ok(serde_json::from_str(&text)?)
}

/// Save project.json (write to a temp file, then rename, so a crash never leaves half a file).
#[tauri::command]
pub async fn save_project(root: String, data: serde_json::Value) -> AppResult<()> {
    let root = PathBuf::from(root);
    ensure_layout(&root)?;
    write_json_atomic(&root.join(PROJECT_FILE), &data)
}

/// Save bytes (e.g. an image a provider returned) into the project's assets.
/// `rel` is relative to the project root and must stay inside it.
#[tauri::command]
pub async fn write_asset(root: String, rel: String, bytes: Vec<u8>) -> AppResult<String> {
    let path = safe_join(Path::new(&root), &rel)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(&path, bytes)?;
    Ok(path.display().to_string())
}

pub fn safe_join(root: &Path, rel: &str) -> AppResult<PathBuf> {
    let rel_path = Path::new(rel);
    if rel_path.is_absolute()
        || rel_path.components().any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err(AppError::Invalid(format!("path must stay inside the project: {rel}")));
    }
    Ok(root.join(rel_path))
}

fn write_json_atomic(file: &Path, data: &serde_json::Value) -> AppResult<()> {
    let tmp = file.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(data)?)?;
    std::fs::rename(&tmp, file)?;
    Ok(())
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
