"""Configuration constants for Voice Colab Kit."""
from __future__ import annotations

import os
from pathlib import Path

from dotenv import load_dotenv

from ai_media_kit.paths import bundle_root, default_user_data_dir
BASE_DIR = Path(os.environ.get("VOICE_COLAB_DIR", str(default_user_data_dir() / "voice-colab")))
BASE_DIR.mkdir(parents=True, exist_ok=True)
load_dotenv(BASE_DIR / ".env", override=False)

VOICES_DIR = Path(os.environ.get("VOICE_COLAB_VOICES_DIR", str(bundle_root() / "voices")))
OUTPUT_DIR = Path(os.environ.get("VOICE_COLAB_OUTPUT_DIR", str(BASE_DIR / "output")))
DB_PATH = Path(os.environ.get("VOICE_COLAB_DB_PATH", str(BASE_DIR / "voice_colab_kit.db")))

# ─── HTTP Server ──────────────────────────────────────────────
API_HOST = os.environ.get("HOST") or os.environ.get("API_HOST") or "127.0.0.1"
API_PORT = int(os.environ.get("VOICE_COLAB_PORT") or os.environ.get("PORT") or os.environ.get("API_PORT") or "8777")

# ─── Colab CLI & T4 Runtime ───────────────────────────────────
COLAB_BIN = os.environ.get("COLAB_BIN", "colab")
COLAB_AUTH = os.environ.get("COLAB_AUTH", "oauth2").strip()
COLAB_SESSION_NAME = os.environ.get("COLAB_SESSION_NAME", "omnivoice-t4").strip()
COLAB_GPU = os.environ.get("COLAB_GPU", "T4").strip()
COLAB_HIGH_MEM = os.environ.get("COLAB_HIGH_MEM", "0") == "1"
COLAB_CONFIG_PATH = os.environ.get("COLAB_CONFIG_PATH", "").strip()
COLAB_EXEC_TIMEOUT_S = float(os.environ.get("COLAB_EXEC_TIMEOUT_S", "600"))
# Stop idle T4 VM automatically after N seconds of no jobs (0 = keep alive)
COLAB_IDLE_STOP_S = max(0.0, float(os.environ.get("COLAB_IDLE_STOP_S", "600")))

# ─── Audio Conversion ─────────────────────────────────────────
FFMPEG_BIN = os.environ.get("FFMPEG_BIN", "ffmpeg")
FFPROBE_BIN = os.environ.get("FFPROBE_BIN", "ffprobe")
MP3_QUALITY = os.environ.get("VOICE_COLAB_MP3_QUALITY", "2")

# ─── Background Worker ────────────────────────────────────────
WORKER_POLL_INTERVAL_S = max(0.1, float(os.environ.get("VOICE_COLAB_POLL_INTERVAL_S", "0.5")))
WORKER_ENABLED = os.environ.get("VOICE_COLAB_ENABLE_WORKER", "1") == "1"

# ─── Duration Estimation Defaults (seconds) ───────────────────
EST_COLD_START_S = float(os.environ.get("VOICE_COLAB_EST_COLD_START_S", "75.0"))
EST_BASE_JOB_OVERHEAD_S = float(os.environ.get("VOICE_COLAB_EST_BASE_JOB_S", "6.0"))
EST_SECONDS_PER_CHAR = float(os.environ.get("VOICE_COLAB_EST_SEC_PER_CHAR", "0.05"))
EST_MIN_GENERATION_S = float(os.environ.get("VOICE_COLAB_EST_MIN_GEN_S", "3.0"))
