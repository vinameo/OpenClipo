"""Pytest configuration — isolate DB and capture files per test session."""
import os
import tempfile
from pathlib import Path

_TEST_TMP = Path(tempfile.mkdtemp(prefix="gemini_kit_test_"))
os.environ.setdefault("GEMINI_KIT_DB_PATH", str(_TEST_TMP / "test.db"))
os.environ["GEMINI_KIT_ENABLE_WS"] = "0"
os.environ["GEMINI_KIT_ENABLE_WORKER"] = "0"

import pytest

from ai_media_kit.gemini.services import capture_store


@pytest.fixture(autouse=True)
def _isolated_capture_store(tmp_path, monkeypatch):
    """Redirect global CaptureStore to a per-test temporary directory."""
    isolated = capture_store.CaptureStore(capture_dir=tmp_path / "captures")
    monkeypatch.setattr(capture_store, "_store", isolated)
    yield
