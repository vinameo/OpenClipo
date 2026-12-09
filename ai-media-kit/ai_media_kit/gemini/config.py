"""Configuration constants for Gemini Kit."""
import json
import os
from pathlib import Path

from ai_media_kit.paths import bundle_root, default_user_data_dir
BASE_DIR = Path(os.environ.get("GEMINI_KIT_DIR", str(default_user_data_dir() / "gemini")))
BASE_DIR.mkdir(parents=True, exist_ok=True)
DB_PATH = Path(os.environ.get("GEMINI_KIT_DB_PATH", str(BASE_DIR / "gemini_kit.db")))

# ─── Server Ports ─────────────────────────────────────────────
API_HOST = os.environ.get("API_HOST", "127.0.0.1")
API_PORT = int(os.environ.get("GEMINI_PORT") or os.environ.get("API_PORT") or "8775")
WS_HOST = os.environ.get("WS_HOST", "127.0.0.1")
WS_PORT = int(os.environ.get("EX_GEMINI_PORT") or os.environ.get("GEMINI_WS_PORT") or os.environ.get("WS_PORT") or "9775")

# Optional local API bearer token for /v1/* and /api/* (empty = disabled)
GEMINI_KIT_API_KEY = os.environ.get("GEMINI_KIT_API_KEY", "").strip()

# ─── Default Generation Settings (all overridable per-request) ─
DEFAULT_MODEL = os.environ.get("GEMINI_DEFAULT_MODEL", "hydrogen")
DEFAULT_THINKING_LEVEL = os.environ.get("GEMINI_DEFAULT_THINKING_LEVEL", "medium")
DEFAULT_IMAGE_ASPECT_RATIO = os.environ.get("GEMINI_DEFAULT_IMAGE_ASPECT_RATIO", "16:9")
DEFAULT_IMAGE_QUALITY = os.environ.get("GEMINI_DEFAULT_IMAGE_QUALITY", "2k").strip().lower() or "2k"
DEFAULT_CREATE_IMAGE_TOOL = os.environ.get("GEMINI_DEFAULT_CREATE_IMAGE_TOOL", "1") == "1"
DEFAULT_THREAD_MODE = os.environ.get("GEMINI_DEFAULT_THREAD_MODE", "ephemeral")
AUTO_DELETE_EPHEMERAL = os.environ.get("GEMINI_AUTO_DELETE_EPHEMERAL", "1") == "1"

# ─── Rate Guard & Concurrency ─────────────────────────────────
CHAT_MAX_CONCURRENT = max(1, int(os.environ.get("GEMINI_CHAT_MAX_CONCURRENT", "2")))
CHAT_MIN_INTERVAL_S = max(0.0, float(os.environ.get("GEMINI_CHAT_MIN_INTERVAL_S", "1.0")))
IMAGE_MAX_CONCURRENT = max(1, int(os.environ.get("GEMINI_IMAGE_MAX_CONCURRENT", "1")))
IMAGE_MIN_INTERVAL_S = max(0.0, float(os.environ.get("GEMINI_IMAGE_MIN_INTERVAL_S", "3.0")))
UNUSUAL_ACTIVITY_COOLDOWN_S = max(
    0.0, float(os.environ.get("GEMINI_UNUSUAL_ACTIVITY_COOLDOWN_S", "120"))
)
QUOTA_COOLDOWN_S = max(
    60.0, float(os.environ.get("GEMINI_QUOTA_COOLDOWN_S", "1800"))
)

# ─── Background Job Queue ─────────────────────────────────────
QUEUE_POLL_INTERVAL_S = max(0.1, float(os.environ.get("GEMINI_QUEUE_POLL_INTERVAL_S", "0.5")))
QUEUE_MAX_CONCURRENT = max(1, int(os.environ.get("GEMINI_QUEUE_MAX_CONCURRENT", "4")))
QUEUE_MAX_RETRIES = max(0, int(os.environ.get("GEMINI_QUEUE_MAX_RETRIES", "3")))
QUEUE_RETRY_BASE_DELAY_S = max(0.5, float(os.environ.get("GEMINI_QUEUE_RETRY_BASE_DELAY_S", "5.0")))

# ─── Attachment Limits ────────────────────────────────────────
MAX_ATTACHMENT_FILES = max(1, int(os.environ.get("GEMINI_MAX_ATTACHMENT_FILES", "5")))
MAX_ATTACHMENT_TOTAL_BYTES = max(
    1024, int(os.environ.get("GEMINI_MAX_ATTACHMENT_TOTAL_BYTES", str(10 * 1024 * 1024)))
)

# ─── Directories & Capture ────────────────────────────────────
OUTPUT_DIR = BASE_DIR / "output"
ASSETS_DIR = OUTPUT_DIR / "assets"
CAPTURE_DIR = BASE_DIR / "scratch" / "captures"
GEMINI_CAPTURE_MODE = os.environ.get("GEMINI_CAPTURE_MODE", "0") == "1"

# ─── Models & Registry ────────────────────────────────────────
_MODELS_FILE = (bundle_root() / "ai_media_kit" / "gemini" / "models.json") if not (Path(__file__).parent / "models.json").is_file() else (Path(__file__).parent / "models.json")
with open(_MODELS_FILE, encoding="utf-8") as _f:
    MODELS_CONFIG = json.load(_f)
