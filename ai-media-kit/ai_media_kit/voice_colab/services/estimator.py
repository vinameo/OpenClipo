"""Completion time estimator for TTS requests based on text length and runtime state."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

from ai_media_kit.voice_colab import config
from ai_media_kit.voice_colab.db import crud


async def estimate_tts_duration(
    *,
    text: str,
    is_model_warm: bool,
) -> dict[str, Any]:
    """Predict how many seconds until the MP3 is ready.

    Takes into account:
    - character count in `text` (blended with historical completed job throughput when available)
    - per-job upload / exec / download / ffmpeg overhead
    - cold-start T4 VM + pip install + model load overhead when Colab session isn't warm
    - estimated remaining time of any PENDING / PROCESSING jobs ahead in SQLite
    """
    char_count = len(text.strip())
    historical_rate = await crud.get_recent_sec_per_char()
    sec_per_char = historical_rate if historical_rate is not None else config.EST_SECONDS_PER_CHAR

    generation_s = max(config.EST_MIN_GENERATION_S, char_count * sec_per_char)
    overhead_s = config.EST_BASE_JOB_OVERHEAD_S
    cold_start_s = 0.0 if is_model_warm else config.EST_COLD_START_S

    queue_stats = await crud.get_queue_ahead_stats()
    queue_wait_s = float(queue_stats["queue_wait_seconds"])

    # If jobs are already ahead in queue and this job arrives behind them,
    # only count cold start once if the first queued job will warm up the session.
    if not is_model_warm and queue_stats["jobs_ahead"] > 0:
        cold_start_s = 0.0

    total_s = round(queue_wait_s + cold_start_s + overhead_s + generation_s, 1)
    ready_dt = datetime.now(timezone.utc) + timedelta(seconds=total_s)

    return {
        "char_count": char_count,
        "estimated_seconds": total_s,
        "estimated_ready_at": ready_dt.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "breakdown": {
            "is_model_warm": is_model_warm,
            "cold_start_seconds": round(cold_start_s, 1),
            "queue_jobs_ahead": queue_stats["jobs_ahead"],
            "queue_wait_seconds": round(queue_wait_s, 1),
            "job_overhead_seconds": round(overhead_s, 1),
            "generation_seconds": round(generation_s, 1),
            "seconds_per_char": round(sec_per_char, 4),
            "used_historical_rate": historical_rate is not None,
        },
    }
