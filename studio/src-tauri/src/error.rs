use serde::{Serialize, Serializer};
use serde_json::{Map, Value};

/// Structured `REVISION_CONFLICT` payload returned to IPC callers:
/// `{ code, currentRevision, conflictingFields, latestValues }`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RevisionConflict {
    pub code: String,
    pub current_revision: u64,
    pub conflicting_fields: Vec<String>,
    pub latest_values: Map<String, Value>,
}

/// One error type for every Tauri command. Most errors reach the UI as a plain
/// string; `Conflict` serializes as the structured payload above so callers can
/// merge against `latestValues` without parsing text.
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("io: {0}")]
    Io(#[from] std::io::Error),
    #[error("json: {0}")]
    Json(#[from] serde_json::Error),
    #[error("secret store: {0}")]
    Secret(#[from] keyring::Error),
    #[error("ffmpeg not found. Install it (macOS: `brew install ffmpeg`, Windows: `winget install ffmpeg`) or set the path in Settings")]
    FfmpegMissing,
    #[error("ffmpeg failed: {0}")]
    Ffmpeg(String),
    #[error("database: {0}")]
    Db(#[from] rusqlite::Error),
    #[error("INVALID_SETTINGS: {0}")]
    InvalidSettings(String),
    #[error("PATH_OUTSIDE_SANDBOX: {0}")]
    Sandbox(String),
    #[error("REVISION_CONFLICT: currentRevision={} conflictingFields={:?}", .0.current_revision, .0.conflicting_fields)]
    Conflict(RevisionConflict),
    #[error("{0}")]
    Invalid(String),
}

impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        match self {
            AppError::Conflict(conflict) => conflict.serialize(s),
            other => s.serialize_str(&other.to_string()),
        }
    }
}

pub type AppResult<T> = Result<T, AppError>;
