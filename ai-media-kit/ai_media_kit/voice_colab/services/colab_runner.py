"""Colab CLI runner for provisioning T4 GPU, loading OmniVoice, generating audio, and converting to MP3."""
from __future__ import annotations

import asyncio
import base64
import json
import logging
import re
import tempfile
import time
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any

from ai_media_kit.voice_colab import config
from ai_media_kit.voice_colab.db import crud

logger = logging.getLogger(__name__)

StageCallback = Callable[[str], Awaitable[None]]


class ColabRunnerError(RuntimeError):
    """Raised when Colab provisioning, execution, or conversion fails."""


def _slugify(value: str) -> str:
    slug = re.sub(r"[^a-zA-Z0-9._-]+", "_", value.strip()).strip("_")
    return slug or "voice"


class ColabOmniVoiceRunner:
    """Manages a persistent Colab T4 session for OmniVoice TTS inference."""

    def __init__(self) -> None:
        self._lock = asyncio.Lock()
        self._session_active = False
        self._model_loaded = False
        self._uploaded_voices: set[str] = set()
        self._last_used_monotonic: float | None = None

    @property
    def is_model_warm(self) -> bool:
        return self._session_active and self._model_loaded

    @property
    def last_used_monotonic(self) -> float | None:
        return self._last_used_monotonic

    def _base_colab_cmd(self) -> list[str]:
        cmd = [config.COLAB_BIN]
        if config.COLAB_AUTH:
            cmd.extend(["--auth", config.COLAB_AUTH])
        if config.COLAB_CONFIG_PATH:
            cmd.extend(["--config", config.COLAB_CONFIG_PATH])
        return cmd

    async def _run_cmd(
        self,
        args: list[str],
        *,
        timeout: float | None = None,
    ) -> tuple[int, str, str]:
        proc = await asyncio.create_subprocess_exec(
            *args,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        try:
            stdout_b, stderr_b = await asyncio.wait_for(proc.communicate(), timeout=timeout)
        except asyncio.TimeoutError:
            proc.kill()
            await proc.communicate()
            raise ColabRunnerError(f"Command timed out after {timeout}s: {' '.join(args)}")

        stdout = stdout_b.decode("utf-8", errors="replace").strip()
        stderr = stderr_b.decode("utf-8", errors="replace").strip()
        return proc.returncode or 0, stdout, stderr

    async def _colab(self, *subcmd: str, timeout: float | None = None) -> tuple[int, str, str]:
        cmd = [*self._base_colab_cmd(), *subcmd]
        logger.debug("Running colab cmd: %s", " ".join(cmd))
        return await self._run_cmd(cmd, timeout=timeout)

    async def check_session_alive(self) -> bool:
        """Check with Colab CLI whether the configured session currently exists."""
        rc, stdout, stderr = await self._colab("status", "-s", config.COLAB_SESSION_NAME, timeout=30.0)
        combined = f"{stdout}\n{stderr}".lower()
        if rc != 0 or "not found" in combined or "no active sessions" in combined:
            self._session_active = False
            self._model_loaded = False
            self._uploaded_voices.clear()
            return False
        self._session_active = True
        return True

    async def _exec_python(self, code: str, *, timeout: float | None = None) -> str:
        """Write Python code to a temporary file and run it via `colab exec -f`."""
        with tempfile.NamedTemporaryFile("w", suffix=".py", delete=False, encoding="utf-8") as tmp:
            tmp.write(code)
            tmp_path = Path(tmp.name)
        try:
            exec_timeout = config.COLAB_EXEC_TIMEOUT_S if timeout is None else timeout
            rc, stdout, stderr = await self._colab(
                "exec",
                "-s",
                config.COLAB_SESSION_NAME,
                "--timeout",
                "0",
                "-f",
                str(tmp_path),
                timeout=exec_timeout,
            )
            combined = f"{stdout}\n{stderr}".strip()
            if rc != 0:
                raise ColabRunnerError(f"colab exec failed (rc={rc}): {combined}")
            if "not found" in combined.lower() and "session" in combined.lower():
                raise ColabRunnerError(f"Colab session expired: {combined}")
            return stdout
        finally:
            tmp_path.unlink(missing_ok=True)

    async def ensure_session_and_model(
        self,
        on_stage: StageCallback | None = None,
    ) -> None:
        """Ensure Colab T4 VM is provisioned, `omnivoice` is installed, and model is loaded."""
        session_name = config.COLAB_SESSION_NAME
        alive = await self.check_session_alive()

        if not alive:
            if on_stage:
                await on_stage("PROVISIONING_T4")
            await crud.upsert_colab_runtime(
                session_name=session_name,
                gpu_type=config.COLAB_GPU,
                status="PROVISIONING",
                model_loaded=False,
                uploaded_voices=[],
            )
            new_args = ["new", "-s", session_name, "--gpu", config.COLAB_GPU]
            if config.COLAB_HIGH_MEM:
                new_args.append("--high-mem")
            rc, stdout, stderr = await self._colab(*new_args, timeout=180.0)
            if rc != 0:
                err = f"Failed to provision Colab {config.COLAB_GPU} session: {stderr or stdout}"
                await crud.upsert_colab_runtime(
                    session_name=session_name,
                    gpu_type=config.COLAB_GPU,
                    status="ERROR",
                    model_loaded=False,
                    last_error=err,
                )
                raise ColabRunnerError(err)
            self._session_active = True
            self._model_loaded = False
            self._uploaded_voices.clear()

        if not self._model_loaded:
            if on_stage:
                await on_stage("LOADING_MODEL")
            await crud.upsert_colab_runtime(
                session_name=session_name,
                gpu_type=config.COLAB_GPU,
                status="LOADING_MODEL",
                model_loaded=False,
                uploaded_voices=list(self._uploaded_voices),
            )
            bootstrap_code = """
import importlib.util
import os
import subprocess
import sys

if importlib.util.find_spec("omnivoice") is None:
    print("[omnivoice] Installing omnivoice...")
    subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", "omnivoice"])

import soundfile as sf
import torch
from omnivoice import OmniVoice

if not torch.cuda.is_available():
    raise RuntimeError("CUDA GPU is not available in Colab session (expected T4).")

if "_omnivoice_model" not in globals() or _omnivoice_model is None:
    print("[omnivoice] Loading k2-fsa/OmniVoice onto cuda:0 (float16)...")
    _omnivoice_model = OmniVoice.from_pretrained(
        "k2-fsa/OmniVoice",
        device_map="cuda:0",
        dtype=torch.float16,
        load_asr=True,
    )
    print("[omnivoice] Model ready on", torch.cuda.get_device_name(0))
else:
    print("[omnivoice] Model already loaded in kernel.")

os.makedirs("/content/voices", exist_ok=True)
os.makedirs("/content/outputs", exist_ok=True)
""".strip()
            await self._exec_python(bootstrap_code, timeout=600.0)
            self._model_loaded = True

        await crud.upsert_colab_runtime(
            session_name=session_name,
            gpu_type=config.COLAB_GPU,
            status="READY",
            model_loaded=True,
            uploaded_voices=list(self._uploaded_voices),
        )

    async def _ensure_voice_uploaded(
        self,
        *,
        voice_name: str,
        local_audio_path: Path,
        on_stage: StageCallback | None = None,
    ) -> str:
        safe_dir = _slugify(voice_name)
        remote_dir = f"/content/voices/{safe_dir}"
        remote_path = f"{remote_dir}/{local_audio_path.name}"

        if remote_path in self._uploaded_voices:
            return remote_path

        if on_stage:
            await on_stage("UPLOADING_VOICE")

        await self._exec_python(
            f"import os\nos.makedirs({remote_dir!r}, exist_ok=True)\n",
            timeout=30.0,
        )
        rc, stdout, stderr = await self._colab(
            "upload",
            "-s",
            config.COLAB_SESSION_NAME,
            str(local_audio_path),
            remote_path,
            timeout=120.0,
        )
        if rc != 0:
            raise ColabRunnerError(
                f"Failed to upload reference voice '{local_audio_path}': {stderr or stdout}"
            )
        self._uploaded_voices.add(remote_path)
        await crud.upsert_colab_runtime(
            session_name=config.COLAB_SESSION_NAME,
            gpu_type=config.COLAB_GPU,
            status="READY",
            model_loaded=self._model_loaded,
            uploaded_voices=list(self._uploaded_voices),
        )
        return remote_path

    async def _convert_wav_to_mp3(self, wav_path: Path, mp3_path: Path) -> float | None:
        mp3_path.parent.mkdir(parents=True, exist_ok=True)
        rc, stdout, stderr = await self._run_cmd(
            [
                config.FFMPEG_BIN,
                "-y",
                "-i",
                str(wav_path),
                "-codec:a",
                "libmp3lame",
                "-qscale:a",
                str(config.MP3_QUALITY),
                str(mp3_path),
            ],
            timeout=120.0,
        )
        if rc != 0 or not mp3_path.exists() or mp3_path.stat().st_size == 0:
            raise ColabRunnerError(f"ffmpeg MP3 conversion failed (rc={rc}): {stderr or stdout}")

        # Probe MP3 duration cleanly (best effort)
        probe_rc, probe_out, _ = await self._run_cmd(
            [
                config.FFPROBE_BIN,
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                str(mp3_path),
            ],
            timeout=15.0,
        )
        if probe_rc == 0 and probe_out:
            try:
                return float(probe_out.strip())
            except ValueError:
                return None
        return None

    async def synthesize_to_mp3(
        self,
        *,
        job_id: str,
        voice_name: str,
        text: str,
        local_ref_audio: Path,
        ref_text: str | None = None,
        instruct: str | None = None,
        on_stage: StageCallback | None = None,
    ) -> dict[str, Any]:
        """Run end-to-end TTS on Colab T4 and output a local MP3 file."""
        async with self._lock:
            last_exc: Exception | None = None
            for attempt in range(2):
                try:
                    await self.ensure_session_and_model(on_stage=on_stage)
                    remote_audio_path = await self._ensure_voice_uploaded(
                        voice_name=voice_name,
                        local_audio_path=local_ref_audio,
                        on_stage=on_stage,
                    )

                    if on_stage:
                        await on_stage("GENERATING_AUDIO")

                    remote_wav = f"/content/outputs/{job_id}.wav"
                    payload = {
                        "text": text,
                        "ref_audio": remote_audio_path,
                        "ref_text": ref_text,
                        "instruct": instruct,
                        "out_wav": remote_wav,
                    }
                    payload_b64 = base64.b64encode(json.dumps(payload).encode("utf-8")).decode("ascii")
                    gen_code = f"""
import base64
import json
import os
import soundfile as sf

payload = json.loads(base64.b64decode({payload_b64!r}).decode("utf-8"))
kwargs = {{"text": payload["text"]}}
if payload.get("instruct"):
    kwargs["instruct"] = payload["instruct"]
else:
    kwargs["ref_audio"] = payload["ref_audio"]
    if payload.get("ref_text"):
        kwargs["ref_text"] = payload["ref_text"]

audio = _omnivoice_model.generate(**kwargs)
os.makedirs(os.path.dirname(payload["out_wav"]), exist_ok=True)
sf.write(payload["out_wav"], audio[0], 24000)
print("[omnivoice] Saved", payload["out_wav"])
""".strip()
                    await self._exec_python(gen_code, timeout=config.COLAB_EXEC_TIMEOUT_S)

                    if on_stage:
                        await on_stage("DOWNLOADING_AUDIO")

                    config.OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
                    local_wav = config.OUTPUT_DIR / f"{job_id}.wav"
                    local_mp3 = config.OUTPUT_DIR / f"{job_id}.mp3"

                    rc, stdout, stderr = await self._colab(
                        "download",
                        "-s",
                        config.COLAB_SESSION_NAME,
                        remote_wav,
                        str(local_wav),
                        timeout=120.0,
                    )
                    if rc != 0 or not local_wav.exists():
                        raise ColabRunnerError(
                            f"Failed to download generated audio: {stderr or stdout}"
                        )

                    if on_stage:
                        await on_stage("CONVERTING_MP3")

                    try:
                        duration_s = await self._convert_wav_to_mp3(local_wav, local_mp3)
                    finally:
                        local_wav.unlink(missing_ok=True)

                    self._last_used_monotonic = time.monotonic()
                    return {
                        "output_mp3_path": str(local_mp3),
                        "file_size_bytes": local_mp3.stat().st_size,
                        "audio_duration_seconds": duration_s,
                    }
                except ColabRunnerError as exc:
                    last_exc = exc
                    msg = str(exc).lower()
                    if attempt == 0 and ("expired" in msg or "not found" in msg or "404" in msg):
                        logger.warning("Colab session lost mid-job; recreating T4 session: %s", exc)
                        self._session_active = False
                        self._model_loaded = False
                        self._uploaded_voices.clear()
                        continue
                    raise

            assert last_exc is not None
            raise last_exc

    async def stop_session(self) -> dict[str, Any]:
        """Stop the active Colab T4 session to release compute units."""
        async with self._lock:
            rc, stdout, stderr = await self._colab(
                "stop",
                "-s",
                config.COLAB_SESSION_NAME,
                timeout=60.0,
            )
            self._session_active = False
            self._model_loaded = False
            self._uploaded_voices.clear()
            self._last_used_monotonic = None
            await crud.upsert_colab_runtime(
                session_name=config.COLAB_SESSION_NAME,
                gpu_type=config.COLAB_GPU,
                status="STOPPED",
                model_loaded=False,
                uploaded_voices=[],
            )
            return {
                "session_name": config.COLAB_SESSION_NAME,
                "stopped": rc == 0,
                "message": stdout or stderr or "Stopped",
            }


_runner = ColabOmniVoiceRunner()


def get_colab_runner() -> ColabOmniVoiceRunner:
    """Return the singleton Colab OmniVoice runner."""
    return _runner
