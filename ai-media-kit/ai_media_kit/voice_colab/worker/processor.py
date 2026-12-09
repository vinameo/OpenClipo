"""Background sequential TTS worker polling SQLite and running Colab T4 jobs."""
from __future__ import annotations

import asyncio
import logging
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

from ai_media_kit.voice_colab import config
from ai_media_kit.voice_colab.db import crud
from ai_media_kit.voice_colab.services.colab_runner import get_colab_runner

logger = logging.getLogger(__name__)


class TTSWorker:
    """Processes queued TTS jobs sequentially and schedules 10m idle Colab shutdown."""

    def __init__(self) -> None:
        self._shutdown = asyncio.Event()
        self._current_job_id: str | None = None
        self._idle_stop_task: asyncio.Task[None] | None = None
        self._auto_stop_at: datetime | None = None

    @property
    def auto_stop_at_iso(self) -> str | None:
        if self._auto_stop_at is None:
            return None
        return self._auto_stop_at.strftime("%Y-%m-%dT%H:%M:%SZ")

    @property
    def auto_stop_in_seconds(self) -> float | None:
        if self._auto_stop_at is None:
            return None
        remaining = (self._auto_stop_at - datetime.now(timezone.utc)).total_seconds()
        return round(max(0.0, remaining), 1)

    def request_shutdown(self) -> None:
        self._shutdown.set()
        if self._idle_stop_task is not None and not self._idle_stop_task.done():
            self._idle_stop_task.cancel()

    async def drain(self, timeout: float = 10.0) -> None:
        """Wait briefly for an in-flight job to wrap up on shutdown."""
        deadline = time.monotonic() + timeout
        while self._current_job_id is not None and time.monotonic() < deadline:
            await asyncio.sleep(0.2)

    async def cancel_idle_stop(self, *, clear_db: bool = True) -> None:
        """Cancel any pending Colab idle-shutdown timer (e.g., when a new TTS request arrives)."""
        task = self._idle_stop_task
        self._idle_stop_task = None
        self._auto_stop_at = None
        if task is not None and not task.done():
            task.cancel()
            if task.get_loop() is asyncio.get_running_loop():
                try:
                    await task
                except asyncio.CancelledError:
                    pass
            logger.info("Cancelled pending Colab idle auto-stop schedule (new activity).")
        if clear_db:
            await crud.set_colab_auto_stop_at(config.COLAB_SESSION_NAME, None)

    async def schedule_idle_stop(self, delay_seconds: float | None = None) -> None:
        """Schedule Colab T4 shutdown after `delay_seconds` if no new TTS request arrives."""
        await self.cancel_idle_stop(clear_db=False)

        delay = config.COLAB_IDLE_STOP_S if delay_seconds is None else max(0.0, delay_seconds)
        if config.COLAB_IDLE_STOP_S <= 0:
            await crud.set_colab_auto_stop_at(config.COLAB_SESSION_NAME, None)
            return

        target_dt = datetime.now(timezone.utc) + timedelta(seconds=delay)
        target_iso = target_dt.strftime("%Y-%m-%dT%H:%M:%SZ")
        self._auto_stop_at = target_dt
        await crud.set_colab_auto_stop_at(config.COLAB_SESSION_NAME, target_iso)

        logger.info(
            "Scheduled Colab session %s auto-stop in %.0fs (at %s) if no new TTS request arrives.",
            config.COLAB_SESSION_NAME,
            delay,
            target_iso,
        )
        self._idle_stop_task = asyncio.create_task(self._idle_stop_countdown(delay))

    async def _idle_stop_countdown(self, delay: float) -> None:
        current = asyncio.current_task()
        try:
            await asyncio.sleep(delay)
            if self._shutdown.is_set():
                return
            if self._current_job_id is not None or await crud.has_active_tts_jobs():
                logger.info("Skipping scheduled Colab auto-stop because TTS jobs are active.")
                return

            runner = get_colab_runner()
            alive = runner.is_model_warm or await runner.check_session_alive()
            if alive:
                logger.info(
                    "Idle timer expired (%.0fs with no new TTS request); stopping Colab session %s.",
                    config.COLAB_IDLE_STOP_S,
                    config.COLAB_SESSION_NAME,
                )
                await runner.stop_session()
            else:
                await crud.set_colab_auto_stop_at(config.COLAB_SESSION_NAME, None)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning("Failed during scheduled Colab idle stop: %s", exc)
        finally:
            if self._idle_stop_task is current:
                self._idle_stop_task = None
                self._auto_stop_at = None

    async def _restore_idle_schedule_on_startup(self) -> None:
        """Resume any persisted idle auto-stop schedule if a Colab session is still active."""
        if config.COLAB_IDLE_STOP_S <= 0:
            return
        if await crud.has_active_tts_jobs():
            return

        runtime = await crud.get_colab_runtime(config.COLAB_SESSION_NAME)
        if not runtime or runtime.get("status") == "STOPPED":
            return

        runner = get_colab_runner()
        if not await runner.check_session_alive():
            await crud.upsert_colab_runtime(
                session_name=config.COLAB_SESSION_NAME,
                gpu_type=config.COLAB_GPU,
                status="STOPPED",
                model_loaded=False,
                uploaded_voices=[],
            )
            return

        auto_stop_raw = runtime.get("auto_stop_at")
        remaining = config.COLAB_IDLE_STOP_S
        if auto_stop_raw:
            try:
                target_dt = datetime.strptime(auto_stop_raw, "%Y-%m-%dT%H:%M:%SZ").replace(
                    tzinfo=timezone.utc
                )
                remaining = max(0.0, (target_dt - datetime.now(timezone.utc)).total_seconds())
            except ValueError:
                remaining = config.COLAB_IDLE_STOP_S

        await self.schedule_idle_stop(delay_seconds=remaining)

    async def process_one(self, job: dict) -> None:
        """Execute a single claimed TTS job."""
        job_id = job["id"]
        self._current_job_id = job_id
        await self.cancel_idle_stop()
        t0 = time.monotonic()
        runner = get_colab_runner()

        async def on_stage(stage: str) -> None:
            await crud.update_job_stage(job_id, stage)

        try:
            logger.info(
                "Starting TTS job %s (voice=%r, chars=%d)",
                job_id,
                job["voice_name"],
                job["char_count"],
            )
            result = await runner.synthesize_to_mp3(
                job_id=job_id,
                voice_name=job["voice_name"],
                text=job["text"],
                local_ref_audio=Path(job["ref_audio_path"]),
                ref_text=job.get("ref_text"),
                instruct=job.get("instruct"),
                on_stage=on_stage,
            )
            elapsed = time.monotonic() - t0
            await crud.mark_job_completed(
                job_id,
                output_mp3_path=result["output_mp3_path"],
                actual_seconds=elapsed,
                file_size_bytes=result["file_size_bytes"],
                audio_duration_seconds=result.get("audio_duration_seconds"),
            )
            logger.info("Completed TTS job %s in %.2fs", job_id, elapsed)
        except Exception as exc:
            elapsed = time.monotonic() - t0
            logger.exception("TTS job %s failed after %.2fs: %s", job_id, elapsed, exc)
            await crud.mark_job_failed(
                job_id,
                error_message=str(exc),
                actual_seconds=elapsed,
            )
        finally:
            self._current_job_id = None

    async def start(self) -> None:
        """Main worker polling loop."""
        requeued = await crud.requeue_stale_processing_jobs()
        if requeued:
            logger.info("Re-queued %d stale PROCESSING TTS job(s)", requeued)

        await self._restore_idle_schedule_on_startup()

        while not self._shutdown.is_set():
            try:
                job = await crud.claim_next_pending_job()
                if job is not None:
                    await self.process_one(job)
                    if not await crud.has_active_tts_jobs():
                        await self.schedule_idle_stop()
                    continue
            except Exception as exc:
                logger.exception("Worker loop error: %s", exc)

            try:
                await asyncio.wait_for(self._shutdown.wait(), timeout=config.WORKER_POLL_INTERVAL_S)
            except asyncio.TimeoutError:
                pass


_worker = TTSWorker()


def get_worker() -> TTSWorker:
    """Return the singleton background TTSWorker."""
    return _worker
