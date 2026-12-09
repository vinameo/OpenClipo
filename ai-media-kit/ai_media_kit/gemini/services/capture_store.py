"""Live capture recorder and decoder for gemini.google.com requests.

Receives sanitized webRequest snapshots from the extension when Capture Mode
is enabled, strips sensitive tokens (`at`, `cookie`, `authorization`), decodes
`f.req` (both StreamGenerate and batchexecute) recursively, and writes JSON
files to `scratch/captures/` for golden-fixture extraction.
"""
from __future__ import annotations

import json
import time
import urllib.parse
from collections import deque
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from ai_media_kit.gemini.config import CAPTURE_DIR

_SENSITIVE_HEADERS = {"cookie", "authorization", "x-goog-authuser"}


def _try_json(raw: str) -> Any:
    try:
        return json.loads(raw)
    except Exception:
        return raw


def _decode_nested_f_req(decoded: Any) -> dict[str, Any]:
    """Decode outer and inner JSON strings inside Google WIZ `f.req` payloads."""
    info: dict[str, Any] = {"kind": "unknown", "outer": decoded}
    if not isinstance(decoded, list):
        return info

    # batchexecute shape: [[[rpcid, "<inner_json>", null, "generic"]]]
    if (
        decoded
        and isinstance(decoded[0], list)
        and decoded[0]
        and isinstance(decoded[0][0], list)
        and len(decoded[0][0]) >= 2
        and isinstance(decoded[0][0][0], str)
    ):
        rpc_calls = []
        for entry in decoded[0]:
            if isinstance(entry, list) and len(entry) >= 2:
                rpcid = entry[0]
                inner_raw = entry[1]
                inner = _try_json(inner_raw) if isinstance(inner_raw, str) else inner_raw
                rpc_calls.append({"rpcid": rpcid, "inner": inner})
        return {"kind": "batchexecute", "rpc_calls": rpc_calls}

    # StreamGenerate shape: [null, "<inner_json>"]
    if len(decoded) >= 2 and isinstance(decoded[1], str):
        return {
            "kind": "stream_generate",
            "prefix": decoded[0],
            "inner": _try_json(decoded[1]),
        }

    return info


def decode_capture_record(payload: dict[str, Any]) -> dict[str, Any]:
    """Parse raw netlog payload into a safe, human-readable capture dict."""
    url = str(payload.get("url") or "")
    parsed_url = urllib.parse.urlparse(url)
    query = urllib.parse.parse_qs(parsed_url.query)

    raw_headers = payload.get("headers") or {}
    safe_headers = {
        k: v
        for k, v in raw_headers.items()
        if str(k).lower() not in _SENSITIVE_HEADERS
    }

    body_text = payload.get("body")
    decoded_form: dict[str, Any] = {}
    decoded_f_req: Any = None
    kind = "other"

    if isinstance(body_text, str) and body_text:
        form = urllib.parse.parse_qs(body_text, keep_blank_values=True)
        for key, values in form.items():
            if key == "at":
                decoded_form["at"] = "[REDACTED]"
                continue
            val = values[0] if len(values) == 1 else values
            if key == "f.req" and isinstance(val, str):
                outer = _try_json(val)
                decoded_f_req = _decode_nested_f_req(outer)
                kind = decoded_f_req.get("kind", kind)
                decoded_form["f.req"] = "[DECODED_BELOW]"
            else:
                decoded_form[key] = val

    if kind == "other" and "upload" in url.lower():
        kind = "upload"

    res_preview = payload.get("responsePreview")
    return {
        "ts": payload.get("ts") or datetime.now(timezone.utc).isoformat(),
        "source": payload.get("source", "webRequest"),
        "kind": kind,
        "method": payload.get("method", "POST"),
        "status_code": payload.get("statusCode"),
        "path": parsed_url.path,
        "host": parsed_url.netloc,
        "query": {k: (v[0] if len(v) == 1 else v) for k, v in query.items()},
        "headers": safe_headers,
        "form": decoded_form,
        "decoded_f_req": decoded_f_req,
        "raw_body_preview": (
            None if decoded_f_req is not None or not isinstance(body_text, str)
            else body_text[:2000]
        ),
        "response_preview": res_preview[:8000] if isinstance(res_preview, str) else None,
    }


class CaptureStore:
    """Persists decoded capture records to disk and keeps an in-memory tail."""

    def __init__(self, capture_dir: Path | None = None, maxlen: int = 50) -> None:
        self._dir = capture_dir or CAPTURE_DIR
        self._recent: deque[dict[str, Any]] = deque(maxlen=maxlen)
        self._seq = 0

    def record(self, raw_payload: dict[str, Any]) -> dict[str, Any]:
        decoded = decode_capture_record(raw_payload)
        self._dir.mkdir(parents=True, exist_ok=True)
        self._seq += 1
        stamp = int(time.time() * 1000)
        kind = decoded.get("kind", "capture")
        rpc_tag = ""
        f_req = decoded.get("decoded_f_req") or {}
        if kind == "batchexecute" and f_req.get("rpc_calls"):
            rpc_tag = "_" + str(f_req["rpc_calls"][0].get("rpcid") or "rpc")
        filename = f"{stamp}_{self._seq:04d}_{kind}{rpc_tag}.json"
        out_path = self._dir / filename
        out_path.write_text(
            json.dumps(decoded, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        entry = {
            "file": filename,
            "path": str(out_path),
            **decoded,
        }
        self._recent.appendleft(entry)
        return entry

    def list_recent(self) -> list[dict[str, Any]]:
        return list(self._recent)

    def clear(self) -> int:
        count = len(self._recent)
        self._recent.clear()
        return count


_store: CaptureStore | None = None


def get_capture_store() -> CaptureStore:
    global _store
    if _store is None:
        _store = CaptureStore()
    return _store
