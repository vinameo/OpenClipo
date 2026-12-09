"""PyInstaller-safe resource and writable runtime data directory resolution for ai-media-kit."""
from __future__ import annotations

import os
import sys
from pathlib import Path


def is_frozen() -> bool:
    return bool(getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"))


def bundle_root() -> Path:
    """Read-only root containing bundled data files (models.json, voices/, etc.)."""
    if is_frozen():
        return Path(getattr(sys, "_MEIPASS")).resolve()
    return Path(__file__).resolve().parent.parent


def default_user_data_dir() -> Path:
    """Writable OS-appropriate per-user application data directory."""
    override = os.environ.get("OPENCLIPO_DATA_DIR", "").strip()
    if override:
        p = Path(override).expanduser().resolve()
        p.mkdir(parents=True, exist_ok=True)
        return p

    if not is_frozen():
        local_data = bundle_root() / "data"
        local_data.mkdir(parents=True, exist_ok=True)
        return local_data

    home = Path.home()
    if sys.platform == "darwin":
        base = home / "Library" / "Application Support" / "com.openclipo.app" / "ai-media-kit"
    elif sys.platform == "win32":
        appdata = os.environ.get("APPDATA")
        root = Path(appdata) if appdata else (home / "AppData" / "Roaming")
        base = root / "com.openclipo.app" / "ai-media-kit"
    else:
        xdg = os.environ.get("XDG_DATA_HOME")
        root = Path(xdg) if xdg else (home / ".local" / "share")
        base = root / "com.openclipo.app" / "ai-media-kit"

    try:
        base.mkdir(parents=True, exist_ok=True)
        return base
    except PermissionError:
        fallback = Path("/tmp/openclipo-ai-media-kit")
        fallback.mkdir(parents=True, exist_ok=True)
        return fallback
