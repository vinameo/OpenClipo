"""FastAPI endpoints for Voice Colab Kit TTS jobs, voices, and Colab T4 control."""
from __future__ import annotations

import uuid
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Query, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, field_validator

from ai_media_kit.voice_colab import config
from ai_media_kit.voice_colab.db import crud
from ai_media_kit.voice_colab.services.colab_runner import get_colab_runner
from ai_media_kit.voice_colab.services.estimator import estimate_tts_duration
from ai_media_kit.voice_colab.services.voice_registry import list_voices, resolve_voice
from ai_media_kit.voice_colab.worker.processor import get_worker

router = APIRouter(prefix="/api", tags=["tts"])


class TTSCreateRequest(BaseModel):
    voice_name: str = Field(..., min_length=1, description="Name of the voice folder in voices/")
    text: str = Field(..., min_length=1, max_length=20000, description="Text to synthesize into speech")
    ref_text: str | None = Field(
        default=None,
        description="Optional override for reference audio transcript (defaults to Transcript.txt in voice folder)",
    )
    instruct: str | None = Field(
        default=None,
        description="Optional OmniVoice Voice Design instruction override",
    )

    @field_validator("voice_name", "text")
    @classmethod
    def _must_not_be_blank(cls, v: str) -> str:
        stripped = v.strip()
        if not stripped:
            raise ValueError("must not be empty or whitespace-only")
        return stripped


class TTSCreateResponse(BaseModel):
    job_id: str
    status: str
    stage: str
    voice_name: str
    char_count: int
    estimated_seconds: float
    estimated_ready_at: str
    estimate_breakdown: dict[str, Any]
    status_url: str
    audio_url: str


def _serialize_job(job: dict[str, Any]) -> dict[str, Any]:
    job_id = job["id"]
    return {
        "job_id": job_id,
        "status": job["status"],
        "stage": job["stage"],
        "voice_name": job["voice_name"],
        "text": job["text"],
        "char_count": job["char_count"],
        "estimated_seconds": job["estimated_seconds"],
        "estimated_ready_at": job["estimated_ready_at"],
        "estimate_breakdown": job.get("estimate_breakdown"),
        "actual_seconds": job.get("actual_seconds"),
        "audio_duration_seconds": job.get("audio_duration_seconds"),
        "file_size_bytes": job.get("file_size_bytes"),
        "colab_session_name": job.get("colab_session_name"),
        "error_message": job.get("error_message"),
        "created_at": job["created_at"],
        "started_at": job.get("started_at"),
        "completed_at": job.get("completed_at"),
        "status_url": f"/api/tts/{job_id}",
        "audio_url": (
            f"/api/tts/{job_id}/audio"
            if job["status"] == "COMPLETED" and job.get("output_mp3_path")
            else None
        ),
    }


@router.get("/voices")
async def get_voices() -> dict[str, Any]:
    """List all available reference voices in voice-colab-kit/voices/."""
    voices = list_voices()
    return {
        "count": len(voices),
        "voices": [v.to_dict() for v in voices],
    }


@router.post("/tts", response_model=TTSCreateResponse, status_code=status.HTTP_202_ACCEPTED)
async def create_tts_job_endpoint(req: TTSCreateRequest) -> TTSCreateResponse:
    """Queue a TTS generation job in SQLite and return its UUID + ETA."""
    voice = resolve_voice(req.voice_name)
    if voice is None:
        available = [v.name for v in list_voices()]
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={
                "error": f"Voice '{req.voice_name}' not found.",
                "available_voices": available,
            },
        )

    runner = get_colab_runner()
    estimate = await estimate_tts_duration(
        text=req.text,
        is_model_warm=runner.is_model_warm,
    )

    job_id = str(uuid.uuid4())
    effective_ref_text = req.ref_text.strip() if req.ref_text and req.ref_text.strip() else voice.ref_text

    job = await crud.create_tts_job(
        job_id=job_id,
        voice_name=voice.name,
        text=req.text,
        char_count=estimate["char_count"],
        ref_audio_path=str(voice.audio_path),
        ref_text=effective_ref_text,
        instruct=req.instruct.strip() if req.instruct and req.instruct.strip() else None,
        estimated_seconds=estimate["estimated_seconds"],
        estimated_ready_at=estimate["estimated_ready_at"],
        estimate_breakdown=estimate["breakdown"],
        colab_session_name=config.COLAB_SESSION_NAME,
    )
    await get_worker().cancel_idle_stop()

    return TTSCreateResponse(
        job_id=job["id"],
        status=job["status"],
        stage=job["stage"],
        voice_name=job["voice_name"],
        char_count=job["char_count"],
        estimated_seconds=job["estimated_seconds"],
        estimated_ready_at=job["estimated_ready_at"],
        estimate_breakdown=job["estimate_breakdown"] or {},
        status_url=f"/api/tts/{job_id}",
        audio_url=f"/api/tts/{job_id}/audio",
    )


@router.get("/tts")
async def list_tts_jobs_endpoint(
    status_filter: str | None = Query(default=None, alias="status"),
    limit: int = Query(default=50, ge=1, le=200),
) -> dict[str, Any]:
    """List recent TTS jobs."""
    jobs = await crud.list_tts_jobs(status=status_filter, limit=limit)
    return {
        "count": len(jobs),
        "jobs": [_serialize_job(j) for j in jobs],
    }


@router.get("/tts/{job_id}")
async def get_tts_job_endpoint(job_id: str) -> dict[str, Any]:
    """Check status and metadata of a TTS job by UUID."""
    job = await crud.get_tts_job(job_id)
    if job is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Job '{job_id}' not found.",
        )
    return _serialize_job(job)


@router.get("/tts/{job_id}/audio")
async def download_tts_audio_endpoint(job_id: str) -> FileResponse:
    """Download the generated MP3 file once the job is COMPLETED."""
    job = await crud.get_tts_job(job_id)
    if job is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Job '{job_id}' not found.",
        )

    if job["status"] in ("PENDING", "PROCESSING"):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "error": "Audio is not ready yet.",
                "job_id": job_id,
                "status": job["status"],
                "stage": job["stage"],
                "estimated_ready_at": job["estimated_ready_at"],
            },
        )

    if job["status"] == "FAILED":
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail={
                "error": "TTS job failed.",
                "job_id": job_id,
                "error_message": job.get("error_message"),
            },
        )

    raw_path = job.get("output_mp3_path")
    if not raw_path:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Audio file has been deleted or is missing for job '{job_id}'.",
        )

    mp3_path = Path(raw_path)
    if not mp3_path.is_file():
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Output MP3 file missing on disk for job '{job_id}'.",
        )

    return FileResponse(
        path=str(mp3_path),
        media_type="audio/mpeg",
        filename=f"{job_id}.mp3",
    )


@router.delete("/tts/{job_id}/audio")
async def delete_tts_audio_endpoint(job_id: str) -> dict[str, Any]:
    """Delete the generated MP3 file in output/ after the client has downloaded it."""
    job = await crud.get_tts_job(job_id)
    if job is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Job '{job_id}' not found.",
        )

    if job["status"] in ("PENDING", "PROCESSING"):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "error": "Cannot delete audio while job is still running.",
                "job_id": job_id,
                "status": job["status"],
                "stage": job["stage"],
            },
        )

    raw_path = job.get("output_mp3_path")
    if not raw_path:
        return {
            "job_id": job_id,
            "deleted": False,
            "already_deleted": True,
            "freed_bytes": 0,
        }

    mp3_path = Path(raw_path).resolve()
    output_root = config.OUTPUT_DIR.resolve()
    if output_root not in mp3_path.parents:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Refusing to delete file outside output directory.",
        )

    freed_bytes = 0
    deleted = False
    if mp3_path.exists() and mp3_path.is_file():
        freed_bytes = mp3_path.stat().st_size
        mp3_path.unlink()
        deleted = True

    await crud.clear_job_audio_path(job_id)
    return {
        "job_id": job_id,
        "deleted": deleted,
        "already_deleted": not deleted,
        "filename": mp3_path.name,
        "freed_bytes": freed_bytes,
    }


@router.get("/colab/status")
async def colab_status_endpoint(
    refresh: bool = Query(default=False, description="Query live Colab CLI session status"),
) -> dict[str, Any]:
    """Return Colab T4 session, OmniVoice model, and idle auto-stop schedule status."""
    runner = get_colab_runner()
    worker = get_worker()
    live_alive: bool | None = None
    if refresh:
        live_alive = await runner.check_session_alive()
    persisted = await crud.get_colab_runtime(config.COLAB_SESSION_NAME)
    auto_stop_at = worker.auto_stop_at_iso or (persisted.get("auto_stop_at") if persisted else None)
    return {
        "session_name": config.COLAB_SESSION_NAME,
        "gpu_type": config.COLAB_GPU,
        "is_model_warm": runner.is_model_warm,
        "live_session_alive": live_alive,
        "idle_stop_seconds": config.COLAB_IDLE_STOP_S,
        "auto_stop_scheduled": auto_stop_at is not None,
        "auto_stop_at": auto_stop_at,
        "auto_stop_in_seconds": worker.auto_stop_in_seconds,
        "runtime": persisted,
    }


@router.post("/colab/stop")
async def colab_stop_endpoint() -> dict[str, Any]:
    """Stop the active Colab T4 session to release compute units."""
    await get_worker().cancel_idle_stop()
    runner = get_colab_runner()
    return await runner.stop_session()
