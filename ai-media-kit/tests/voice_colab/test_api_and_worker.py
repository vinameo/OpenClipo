"""Integration and unit tests for Voice Colab Kit."""
from __future__ import annotations

import asyncio
import math
import shutil
import struct
import wave
from pathlib import Path
from unittest.mock import AsyncMock

import httpx
import pytest
from fastapi.testclient import TestClient

from ai_media_kit.voice_colab import config
from ai_media_kit.voice_colab.db import crud
from ai_media_kit.voice_colab.db.schema import close_db, init_db
from ai_media_kit.voice_colab.main import app
from ai_media_kit.voice_colab.services.colab_runner import ColabOmniVoiceRunner
from ai_media_kit.voice_colab.services.estimator import estimate_tts_duration
from ai_media_kit.voice_colab.services.voice_registry import list_voices, resolve_voice
from ai_media_kit.voice_colab.worker.processor import TTSWorker


def _write_test_wav(path: Path, duration_s: float = 0.25, sample_rate: int = 24000) -> None:
    """Create a valid mono 16-bit PCM WAV file for testing ffmpeg conversion."""
    path.parent.mkdir(parents=True, exist_ok=True)
    num_samples = int(duration_s * sample_rate)
    with wave.open(str(path), "w") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        frames = bytearray()
        for i in range(num_samples):
            val = int(12000 * math.sin(2 * math.pi * 440 * i / sample_rate))
            frames.extend(struct.pack("<h", val))
        wf.writeframes(bytes(frames))


@pytest.fixture
async def isolated_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """Isolate SQLite DB, output dir, and disable background worker polling during tests."""
    db_path = tmp_path / "test_voice_colab.db"
    out_dir = tmp_path / "output"
    monkeypatch.setattr(config, "DB_PATH", db_path)
    monkeypatch.setattr(config, "OUTPUT_DIR", out_dir)
    monkeypatch.setattr(config, "WORKER_ENABLED", False)
    await close_db()
    await init_db()
    yield tmp_path
    await close_db()


def test_env_config_uses_port_8777():
    assert config.API_PORT == 8777
    assert config.API_HOST == "127.0.0.1"


def test_voice_registry_discovers_all_workspace_voices():
    voices = list_voices()
    names = {v.name for v in voices}
    assert "Marshal v1" in names
    assert "Teddy twinkle v1" in names
    assert "Cottage woman voice v1" in names
    assert "LuLu voice v1" in names
    assert len(voices) >= 7

    # Handles Transciprt.txt typo and case-insensitive .MP3
    marshal = resolve_voice("marshal v1")
    assert marshal is not None
    assert marshal.name == "Marshal v1"
    assert marshal.audio_path.name == "Marshal v1.mp3"
    assert marshal.ref_text is not None and "Across the river" in marshal.ref_text

    cottage = resolve_voice("Cottage woman voice v1")
    assert cottage is not None
    assert cottage.audio_path.name == "Clone voice v1.MP3"

    # Blocks path traversal
    assert resolve_voice("../etc") is None
    assert resolve_voice("Marshal v1/../../x") is None


async def test_estimator_scales_with_chars_and_warmth(isolated_env):
    short_cold = await estimate_tts_duration(text="Hello world.", is_model_warm=False)
    long_cold = await estimate_tts_duration(text="Hello world! " * 60, is_model_warm=False)
    short_warm = await estimate_tts_duration(text="Hello world.", is_model_warm=True)

    assert short_cold["char_count"] == 12
    assert long_cold["char_count"] > short_cold["char_count"]
    assert long_cold["estimated_seconds"] > short_cold["estimated_seconds"]
    assert short_cold["estimated_seconds"] > short_warm["estimated_seconds"]
    assert short_cold["breakdown"]["cold_start_seconds"] == config.EST_COLD_START_S
    assert short_warm["breakdown"]["cold_start_seconds"] == 0.0


async def test_api_queue_and_status_flow(isolated_env):
    with TestClient(app) as client:
        health = client.get("/health")
        assert health.status_code == 200
        assert health.json()["status"] == "ok"

        voices_resp = client.get("/api/voices")
        assert voices_resp.status_code == 200
        assert voices_resp.json()["count"] >= 7

        # Unknown voice returns 404 with available_voices
        bad = client.post("/api/tts", json={"voice_name": "NonExistentVoice", "text": "Hi"})
        assert bad.status_code == 404
        assert "Marshal v1" in bad.json()["detail"]["available_voices"]

        # Valid request saves to SQLite & returns UUID + ETA
        resp = client.post(
            "/api/tts",
            json={"voice_name": "Marshal v1", "text": "Once upon a time in a cozy forest."},
        )
        assert resp.status_code == 202
        data = resp.json()
        job_id = data["job_id"]
        assert data["status"] == "PENDING"
        assert data["voice_name"] == "Marshal v1"
        assert data["char_count"] == len("Once upon a time in a cozy forest.")
        assert data["estimated_seconds"] > 0
        assert data["estimated_ready_at"].endswith("Z")

        # Job exists in SQLite
        job = await crud.get_tts_job(job_id)
        assert job is not None
        assert job["status"] == "PENDING"

        # Downloading before completion returns 409 Conflict
        audio_early = client.get(f"/api/tts/{job_id}/audio")
        assert audio_early.status_code == 409

        # Status endpoint returns job info
        st = client.get(f"/api/tts/{job_id}")
        assert st.status_code == 200
        assert st.json()["job_id"] == job_id


async def test_worker_runs_colab_t4_and_produces_mp3(isolated_env, monkeypatch: pytest.MonkeyPatch):
    if shutil.which(config.FFMPEG_BIN) is None:
        pytest.skip("ffmpeg not installed on host")

    runner = ColabOmniVoiceRunner()
    monkeypatch.setattr("ai_media_kit.voice_colab.worker.processor.get_colab_runner", lambda: runner)
    monkeypatch.setattr("ai_media_kit.voice_colab.api.tts.get_colab_runner", lambda: runner)

    recorded_colab_cmds: list[tuple[str, ...]] = []
    session_alive = False

    async def fake_colab(*subcmd: str, timeout: float | None = None):
        nonlocal session_alive
        recorded_colab_cmds.append(subcmd)
        action = subcmd[0]
        if action == "status":
            if session_alive:
                return 0, "Status: IDLE (T4)", ""
            return 0, "[colab] Session 'omnivoice-t4' not found.", ""
        if action == "new":
            assert "--gpu" in subcmd
            assert "T4" in subcmd
            session_alive = True
            return 0, "Session created", ""
        if action == "exec":
            return 0, "OK", ""
        if action == "upload":
            return 0, "Uploaded", ""
        if action == "download":
            local_wav = Path(subcmd[-1])
            _write_test_wav(local_wav)
            return 0, "Downloaded", ""
        if action == "stop":
            session_alive = False
            return 0, "Stopped", ""
        return 0, "", ""

    monkeypatch.setattr(runner, "_colab", AsyncMock(side_effect=fake_colab))

    with TestClient(app) as client:
        create_resp = client.post(
            "/api/tts",
            json={"voice_name": "LuLu voice v1", "text": "Hello from OmniVoice on Colab T4!"},
        )
        assert create_resp.status_code == 202
        job_id = create_resp.json()["job_id"]

        claimed = await crud.claim_next_pending_job()
        assert claimed is not None
        assert claimed["id"] == job_id

        worker = TTSWorker()
        await worker.process_one(claimed)

        # Verify colab T4 provisioning, exec, upload, download occurred
        actions = [cmd[0] for cmd in recorded_colab_cmds]
        assert "new" in actions
        assert "upload" in actions
        assert "download" in actions
        assert runner.is_model_warm is True

        # Verify DB state and real MP3 download endpoint
        status_resp = client.get(f"/api/tts/{job_id}")
        assert status_resp.status_code == 200
        body = status_resp.json()
        assert body["status"] == "COMPLETED"
        assert body["stage"] == "DONE"
        assert body["file_size_bytes"] > 0
        assert body["audio_url"] == f"/api/tts/{job_id}/audio"

        mp3_resp = client.get(f"/api/tts/{job_id}/audio")
        assert mp3_resp.status_code == 200
        assert mp3_resp.headers["content-type"].startswith("audio/mpeg")
        assert len(mp3_resp.content) > 100

        # Delete output MP3 after download & verify idempotency
        del_resp = client.delete(f"/api/tts/{job_id}/audio")
        assert del_resp.status_code == 200
        del_body = del_resp.json()
        assert del_body["deleted"] is True
        assert del_body["already_deleted"] is False
        assert del_body["freed_bytes"] == len(mp3_resp.content)
        assert not (config.OUTPUT_DIR / f"{job_id}.mp3").exists()

        # Subsequent GET /audio returns 404, GET /tts/{job_id} shows audio_url=None, second DELETE is idempotent
        assert client.get(f"/api/tts/{job_id}/audio").status_code == 404
        assert client.get(f"/api/tts/{job_id}").json()["audio_url"] is None
        del_again = client.delete(f"/api/tts/{job_id}/audio")
        assert del_again.status_code == 200
        assert del_again.json()["deleted"] is False
        assert del_again.json()["already_deleted"] is True

        # List jobs and Colab runtime status/stop
        list_resp = client.get("/api/tts")
        assert list_resp.status_code == 200
        assert list_resp.json()["count"] == 1

        colab_st = client.get("/api/colab/status?refresh=true")
        assert colab_st.status_code == 200
        assert colab_st.json()["is_model_warm"] is True
        assert colab_st.json()["live_session_alive"] is True

        stop_resp = client.post("/api/colab/stop")
        assert stop_resp.status_code == 200
        assert stop_resp.json()["stopped"] is True
        assert runner.is_model_warm is False


async def test_runner_recovers_from_expired_colab_session(isolated_env, monkeypatch: pytest.MonkeyPatch):
    if shutil.which(config.FFMPEG_BIN) is None:
        pytest.skip("ffmpeg not installed on host")

    runner = ColabOmniVoiceRunner()
    exec_calls = 0

    async def fake_colab(*subcmd: str, timeout: float | None = None):
        nonlocal exec_calls
        action = subcmd[0]
        if action == "status":
            return 0, "[colab] Session 'omnivoice-t4' not found.", ""
        if action == "new":
            return 0, "Created", ""
        if action == "exec":
            exec_calls += 1
            # Fail on inference exec (3rd exec: bootstrap, mkdir, inference) with expired session
            if exec_calls == 3:
                return 1, "", "Session not found (404)"
            return 0, "OK", ""
        if action == "upload":
            return 0, "Uploaded", ""
        if action == "download":
            _write_test_wav(Path(subcmd[-1]))
            return 0, "Downloaded", ""
        return 0, "", ""

    monkeypatch.setattr(runner, "_colab", AsyncMock(side_effect=fake_colab))

    voice = resolve_voice("Marshal v1")
    assert voice is not None
    res = await runner.synthesize_to_mp3(
        job_id="recover-job-1",
        voice_name=voice.name,
        text="Testing automatic recovery.",
        local_ref_audio=voice.audio_path,
        ref_text=voice.ref_text,
    )
    assert Path(res["output_mp3_path"]).exists()
    assert res["file_size_bytes"] > 0


async def test_idle_stop_schedule_triggers_and_cancels_on_new_request(
    isolated_env, monkeypatch: pytest.MonkeyPatch
):
    from ai_media_kit.voice_colab.worker import processor as proc_mod

    worker = TTSWorker()
    monkeypatch.setattr(proc_mod, "_worker", worker)
    monkeypatch.setattr("ai_media_kit.voice_colab.api.tts.get_worker", lambda: worker)
    monkeypatch.setattr(config, "COLAB_IDLE_STOP_S", 0.15)

    runner = ColabOmniVoiceRunner()
    runner._session_active = True
    runner._model_loaded = True
    stop_mock = AsyncMock(return_value={"session_name": config.COLAB_SESSION_NAME, "stopped": True})
    monkeypatch.setattr(runner, "stop_session", stop_mock)
    monkeypatch.setattr(runner, "check_session_alive", AsyncMock(return_value=True))
    monkeypatch.setattr("ai_media_kit.voice_colab.worker.processor.get_colab_runner", lambda: runner)
    monkeypatch.setattr("ai_media_kit.voice_colab.api.tts.get_colab_runner", lambda: runner)

    await crud.upsert_colab_runtime(
        session_name=config.COLAB_SESSION_NAME,
        gpu_type="T4",
        status="READY",
        model_loaded=True,
    )

    # 1. Schedule idle stop, then cancel via new POST /api/tts before it fires
    await worker.schedule_idle_stop()
    assert worker.auto_stop_at_iso is not None

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.post(
            "/api/tts",
            json={"voice_name": "Marshal v1", "text": "Keep Colab alive!"},
        )
        assert resp.status_code == 202

    assert worker.auto_stop_at_iso is None
    await asyncio.sleep(0.25)
    assert stop_mock.await_count == 0

    # Mark that job completed so queue is empty, then schedule again and let it fire
    job_id = resp.json()["job_id"]
    await crud.mark_job_completed(job_id, output_mp3_path="/tmp/fake.mp3", actual_seconds=1.0, file_size_bytes=10)
    await worker.schedule_idle_stop()
    await asyncio.sleep(0.25)
    assert stop_mock.await_count == 1
