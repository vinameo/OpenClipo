"""Async SQLite CRUD operations for TTS jobs and Colab runtime state."""
from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any

from ai_media_kit.voice_colab.db.schema import get_db


def utc_now_iso() -> str:
    """Return current UTC timestamp in ISO-8601 format."""
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _row_to_dict(row: Any) -> dict[str, Any]:
    d = dict(row)
    if "estimate_breakdown_json" in d:
        raw = d.pop("estimate_breakdown_json")
        d["estimate_breakdown"] = json.loads(raw) if raw else None
    return d


async def create_tts_job(
    *,
    job_id: str,
    voice_name: str,
    text: str,
    char_count: int,
    ref_audio_path: str,
    ref_text: str | None,
    instruct: str | None,
    estimated_seconds: float,
    estimated_ready_at: str,
    estimate_breakdown: dict[str, Any],
    colab_session_name: str,
) -> dict[str, Any]:
    """Insert a new TTS job with status PENDING."""
    db = await get_db()
    now = utc_now_iso()
    await db.execute(
        """
        INSERT INTO tts_job (
            id, voice_name, text, char_count, ref_audio_path, ref_text, instruct,
            status, stage, estimated_seconds, estimated_ready_at,
            estimate_breakdown_json, colab_session_name, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', 'QUEUED', ?, ?, ?, ?, ?, ?)
        """,
        (
            job_id,
            voice_name,
            text,
            char_count,
            ref_audio_path,
            ref_text,
            instruct,
            estimated_seconds,
            estimated_ready_at,
            json.dumps(estimate_breakdown),
            colab_session_name,
            now,
            now,
        ),
    )
    await db.commit()
    job = await get_tts_job(job_id)
    assert job is not None
    return job


async def get_tts_job(job_id: str) -> dict[str, Any] | None:
    """Fetch a TTS job by UUID."""
    db = await get_db()
    cursor = await db.execute("SELECT * FROM tts_job WHERE id = ?", (job_id,))
    row = await cursor.fetchone()
    return _row_to_dict(row) if row else None


async def list_tts_jobs(status: str | None = None, limit: int = 50) -> list[dict[str, Any]]:
    """List TTS jobs ordered newest first."""
    db = await get_db()
    if status:
        cursor = await db.execute(
            "SELECT * FROM tts_job WHERE status = ? ORDER BY created_at DESC LIMIT ?",
            (status.upper(), limit),
        )
    else:
        cursor = await db.execute(
            "SELECT * FROM tts_job ORDER BY created_at DESC LIMIT ?",
            (limit,),
        )
    rows = await cursor.fetchall()
    return [_row_to_dict(r) for r in rows]


async def claim_next_pending_job() -> dict[str, Any] | None:
    """Atomically claim the oldest PENDING job for processing."""
    db = await get_db()
    now = utc_now_iso()
    cursor = await db.execute(
        """
        SELECT id FROM tts_job
        WHERE status = 'PENDING'
        ORDER BY created_at ASC, rowid ASC
        LIMIT 1
        """
    )
    row = await cursor.fetchone()
    if not row:
        return None

    job_id = row["id"]
    update_cursor = await db.execute(
        """
        UPDATE tts_job
        SET status = 'PROCESSING',
            stage = 'STARTING',
            started_at = ?,
            updated_at = ?
        WHERE id = ? AND status = 'PENDING'
        """,
        (now, now, job_id),
    )
    await db.commit()
    if update_cursor.rowcount == 0:
        return None
    return await get_tts_job(job_id)


async def update_job_stage(job_id: str, stage: str) -> None:
    """Update the live processing stage of a job."""
    db = await get_db()
    await db.execute(
        "UPDATE tts_job SET stage = ?, updated_at = ? WHERE id = ?",
        (stage, utc_now_iso(), job_id),
    )
    await db.commit()


async def clear_job_audio_path(job_id: str) -> None:
    """Clear output_mp3_path after the output MP3 file has been deleted."""
    db = await get_db()
    await db.execute(
        "UPDATE tts_job SET output_mp3_path = NULL, updated_at = ? WHERE id = ?",
        (utc_now_iso(), job_id),
    )
    await db.commit()


async def mark_job_completed(
    job_id: str,
    *,
    output_mp3_path: str,
    actual_seconds: float,
    file_size_bytes: int,
    audio_duration_seconds: float | None = None,
) -> dict[str, Any] | None:
    """Mark a job as COMPLETED with output MP3 metadata."""
    db = await get_db()
    now = utc_now_iso()
    await db.execute(
        """
        UPDATE tts_job
        SET status = 'COMPLETED',
            stage = 'DONE',
            output_mp3_path = ?,
            actual_seconds = ?,
            file_size_bytes = ?,
            audio_duration_seconds = ?,
            error_message = NULL,
            completed_at = ?,
            updated_at = ?
        WHERE id = ?
        """,
        (
            output_mp3_path,
            round(actual_seconds, 2),
            file_size_bytes,
            round(audio_duration_seconds, 2) if audio_duration_seconds is not None else None,
            now,
            now,
            job_id,
        ),
    )
    await db.commit()
    return await get_tts_job(job_id)


async def mark_job_failed(
    job_id: str,
    *,
    error_message: str,
    actual_seconds: float | None = None,
) -> dict[str, Any] | None:
    """Mark a job as FAILED."""
    db = await get_db()
    now = utc_now_iso()
    await db.execute(
        """
        UPDATE tts_job
        SET status = 'FAILED',
            stage = 'FAILED',
            error_message = ?,
            actual_seconds = COALESCE(?, actual_seconds),
            completed_at = ?,
            updated_at = ?
        WHERE id = ?
        """,
        (
            error_message[:2000],
            round(actual_seconds, 2) if actual_seconds is not None else None,
            now,
            now,
            job_id,
        ),
    )
    await db.commit()
    return await get_tts_job(job_id)


async def requeue_stale_processing_jobs() -> int:
    """Reset any PROCESSING jobs back to PENDING on server startup."""
    db = await get_db()
    now = utc_now_iso()
    cursor = await db.execute(
        """
        UPDATE tts_job
        SET status = 'PENDING',
            stage = 'QUEUED',
            started_at = NULL,
            updated_at = ?
        WHERE status = 'PROCESSING'
        """,
        (now,),
    )
    await db.commit()
    return cursor.rowcount


async def get_queue_ahead_stats() -> dict[str, Any]:
    """Return count and remaining estimated seconds of PENDING/PROCESSING jobs."""
    db = await get_db()
    cursor = await db.execute(
        """
        SELECT id, status, estimated_seconds, started_at
        FROM tts_job
        WHERE status IN ('PENDING', 'PROCESSING')
        ORDER BY created_at ASC
        """
    )
    rows = await cursor.fetchall()
    now_dt = datetime.now(timezone.utc)
    total_remaining_s = 0.0
    for row in rows:
        est = float(row["estimated_seconds"] or 0.0)
        if row["status"] == "PROCESSING" and row["started_at"]:
            try:
                started = datetime.strptime(row["started_at"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
                elapsed = max(0.0, (now_dt - started).total_seconds())
                est = max(2.0, est - elapsed)
            except ValueError:
                pass
        total_remaining_s += est
    return {
        "jobs_ahead": len(rows),
        "queue_wait_seconds": round(total_remaining_s, 2),
    }


async def get_recent_sec_per_char(limit: int = 10) -> float | None:
    """Compute average seconds/char from recent completed jobs when enough samples exist."""
    db = await get_db()
    cursor = await db.execute(
        """
        SELECT char_count, actual_seconds
        FROM tts_job
        WHERE status = 'COMPLETED'
          AND char_count >= 20
          AND actual_seconds IS NOT NULL
          AND actual_seconds > 0
        ORDER BY completed_at DESC
        LIMIT ?
        """,
        (limit,),
    )
    rows = await cursor.fetchall()
    if len(rows) < 3:
        return None
    total_chars = sum(int(r["char_count"]) for r in rows)
    total_secs = sum(float(r["actual_seconds"]) for r in rows)
    if total_chars <= 0:
        return None
    # Clamp to sensible bounds to avoid cold-start outliers skewing future estimates
    rate = total_secs / total_chars
    return min(max(rate, 0.02), 0.25)


async def has_active_tts_jobs() -> bool:
    """Return True if any TTS job is currently PENDING or PROCESSING."""
    db = await get_db()
    cursor = await db.execute(
        "SELECT 1 FROM tts_job WHERE status IN ('PENDING', 'PROCESSING') LIMIT 1"
    )
    return (await cursor.fetchone()) is not None


async def set_colab_auto_stop_at(session_name: str, auto_stop_at: str | None) -> None:
    """Persist or clear the scheduled auto-stop timestamp for a Colab session."""
    db = await get_db()
    now = utc_now_iso()
    await db.execute(
        """
        UPDATE colab_runtime
        SET auto_stop_at = ?, updated_at = ?
        WHERE session_name = ?
        """,
        (auto_stop_at, now, session_name),
    )
    await db.commit()


async def get_colab_runtime(session_name: str) -> dict[str, Any] | None:
    """Fetch persisted Colab runtime state."""
    db = await get_db()
    cursor = await db.execute(
        "SELECT * FROM colab_runtime WHERE session_name = ?",
        (session_name,),
    )
    row = await cursor.fetchone()
    if not row:
        return None
    d = dict(row)
    d["model_loaded"] = bool(d["model_loaded"])
    d["uploaded_voices"] = json.loads(d["uploaded_voices"] or "[]")
    return d


async def upsert_colab_runtime(
    *,
    session_name: str,
    gpu_type: str,
    status: str,
    model_loaded: bool,
    uploaded_voices: list[str] | None = None,
    last_error: str | None = None,
) -> None:
    """Persist Colab runtime state in SQLite."""
    db = await get_db()
    now = utc_now_iso()
    voices_json = json.dumps(sorted(set(uploaded_voices or [])))
    await db.execute(
        """
        INSERT INTO colab_runtime (
            session_name, gpu_type, status, model_loaded, uploaded_voices,
            last_used_at, last_error, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(session_name) DO UPDATE SET
            gpu_type = excluded.gpu_type,
            status = excluded.status,
            model_loaded = excluded.model_loaded,
            uploaded_voices = excluded.uploaded_voices,
            last_used_at = excluded.last_used_at,
            auto_stop_at = CASE WHEN excluded.status = 'STOPPED' THEN NULL ELSE colab_runtime.auto_stop_at END,
            last_error = excluded.last_error,
            updated_at = excluded.updated_at
        """,
        (
            session_name,
            gpu_type,
            status,
            1 if model_loaded else 0,
            voices_json,
            now,
            last_error,
            now,
        ),
    )
    await db.commit()
