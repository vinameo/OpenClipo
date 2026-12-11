use serde::{Serialize, Serializer};

/// One error type for every Tauri command. It reaches the UI as a plain string.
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
    #[error("{0}")]
    Invalid(String),
}

impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

pub type AppResult<T> = Result<T, AppError>;
