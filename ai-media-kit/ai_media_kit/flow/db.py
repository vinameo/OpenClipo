"""SQLite cache for Flow media CDN URLs and staged 2K image exports."""
from __future__ import annotations

import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


class FlowDb:
    def __init__(self, path: Path | str) -> None:
        self._path = str(path)
        if self._path != ":memory:":
            Path(self._path).parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(self._path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._init_schema()

    def _init_schema(self) -> None:
        with self._lock:
            self._conn.executescript(
                """
                PRAGMA journal_mode=WAL;
                CREATE TABLE IF NOT EXISTS flow_media (
                    media_id TEXT PRIMARY KEY,
                    media_type TEXT NOT NULL,
                    url TEXT NOT NULL,
                    project_id TEXT,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS flow_exports (
                    export_id TEXT PRIMARY KEY,
                    media_id TEXT,
                    project_id TEXT,
                    quality TEXT NOT NULL,
                    mime_type TEXT NOT NULL,
                    file_path TEXT NOT NULL,
                    bytes INTEGER NOT NULL,
                    created_at TEXT NOT NULL
                );
                """
            )
            self._conn.commit()

    def upsert_media(self, media_id: str, media_type: str, url: str, project_id: str | None = None) -> None:
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO flow_media (media_id, media_type, url, project_id, updated_at)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(media_id) DO UPDATE SET
                    media_type=excluded.media_type,
                    url=excluded.url,
                    project_id=COALESCE(excluded.project_id, flow_media.project_id),
                    updated_at=excluded.updated_at
                """,
                (media_id, media_type, url, project_id, utc_now_iso()),
            )
            self._conn.commit()

    def get_media_url(self, media_id: str) -> str | None:
        with self._lock:
            row = self._conn.execute("SELECT url FROM flow_media WHERE media_id = ?", (media_id,)).fetchone()
            return str(row["url"]) if row else None

    def list_recent_media(self, limit: int = 50) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT media_id, media_type, url, project_id, updated_at FROM flow_media ORDER BY updated_at DESC LIMIT ?",
                (limit,),
            ).fetchall()
            return [dict(r) for r in rows]

    def create_export(
        self,
        export_id: str,
        media_id: str | None,
        project_id: str | None,
        quality: str,
        mime_type: str,
        file_path: str,
        size_bytes: int,
    ) -> None:
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO flow_exports (export_id, media_id, project_id, quality, mime_type, file_path, bytes, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (export_id, media_id, project_id, quality, mime_type, file_path, size_bytes, utc_now_iso()),
            )
            self._conn.commit()

    def get_export(self, export_id: str) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute("SELECT * FROM flow_exports WHERE export_id = ?", (export_id,)).fetchone()
            return dict(row) if row else None

    def delete_export(self, export_id: str) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute("SELECT * FROM flow_exports WHERE export_id = ?", (export_id,)).fetchone()
            if not row:
                return None
            self._conn.execute("DELETE FROM flow_exports WHERE export_id = ?", (export_id,))
            self._conn.commit()
            return dict(row)

    def list_exports(self, limit: int = 50) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM flow_exports ORDER BY created_at DESC LIMIT ?",
                (limit,),
            ).fetchall()
            return [dict(r) for r in rows]

    def close(self) -> None:
        with self._lock:
            self._conn.close()
