"""SQLite schema and async connection helpers (WAL mode)."""
from __future__ import annotations

import asyncio
import logging

import aiosqlite

from ai_media_kit.voice_colab import config

logger = logging.getLogger(__name__)

_db_connection: aiosqlite.Connection | None = None
_db_lock = asyncio.Lock()

SCHEMA = """
CREATE TABLE IF NOT EXISTS tts_job (
    id                      TEXT PRIMARY KEY,
    voice_name              TEXT NOT NULL,
    text                    TEXT NOT NULL,
    char_count              INTEGER NOT NULL,
    ref_audio_path          TEXT NOT NULL,
    ref_text                TEXT,
    instruct                TEXT,
    status                  TEXT NOT NULL DEFAULT 'PENDING'
                            CHECK(status IN ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED')),
    stage                   TEXT NOT NULL DEFAULT 'QUEUED',
    estimated_seconds       REAL NOT NULL,
    estimated_ready_at      TEXT NOT NULL,
    estimate_breakdown_json TEXT,
    actual_seconds          REAL,
    output_mp3_path         TEXT,
    audio_duration_seconds  REAL,
    file_size_bytes         INTEGER,
    colab_session_name      TEXT,
    error_message           TEXT,
    started_at              TEXT,
    completed_at            TEXT,
    created_at              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS colab_runtime (
    session_name    TEXT PRIMARY KEY,
    gpu_type        TEXT NOT NULL DEFAULT 'T4',
    status          TEXT NOT NULL DEFAULT 'STOPPED'
                    CHECK(status IN ('STOPPED', 'PROVISIONING', 'INSTALLING', 'LOADING_MODEL', 'READY', 'ERROR')),
    model_loaded    INTEGER NOT NULL DEFAULT 0,
    uploaded_voices TEXT NOT NULL DEFAULT '[]',
    last_used_at    TEXT,
    auto_stop_at    TEXT,
    last_error      TEXT,
    updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_tts_job_status_created
    ON tts_job(status, created_at);
"""


async def get_db() -> aiosqlite.Connection:
    """Return the shared async SQLite connection."""
    global _db_connection
    if _db_connection is None:
        async with _db_lock:
            if _db_connection is None:
                config.DB_PATH.parent.mkdir(parents=True, exist_ok=True)
                conn = await aiosqlite.connect(str(config.DB_PATH))
                conn.row_factory = aiosqlite.Row
                await conn.execute("PRAGMA journal_mode=WAL")
                await conn.execute("PRAGMA foreign_keys=ON")
                await conn.execute("PRAGMA busy_timeout=5000")
                _db_connection = conn
    return _db_connection


async def init_db() -> None:
    """Initialize database schema."""
    db = await get_db()
    await db.executescript(SCHEMA)
    # Migrate older DBs missing colab_runtime.auto_stop_at
    cursor = await db.execute("PRAGMA table_info(colab_runtime)")
    cols = {row["name"] for row in await cursor.fetchall()}
    if "auto_stop_at" not in cols:
        await db.execute("ALTER TABLE colab_runtime ADD COLUMN auto_stop_at TEXT")
    await db.commit()
    logger.info("SQLite database initialized at %s", config.DB_PATH)


async def close_db() -> None:
    """Close the shared async SQLite connection."""
    global _db_connection
    async with _db_lock:
        if _db_connection is not None:
            await _db_connection.close()
            _db_connection = None
