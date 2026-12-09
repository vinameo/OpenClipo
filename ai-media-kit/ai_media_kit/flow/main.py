"""OpenClipo Flow Server (:8776 HTTP + :9776 Extension WebSocket) inside ai-media-kit."""
from __future__ import annotations

import asyncio
import base64
import logging
import os
import re
import time
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import websockets
from fastapi import FastAPI, Header, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, Field

from ai_media_kit.flow.batch import (
    RPC_MEDIA,
    RPC_OPERATION,
    RPC_PROJECT_MEDIA,
    extract_media_urls,
    extract_media_urls_for_rpc,
    extract_upscaled_image_base64,
    find_media_id_in_listing,
    media_request,
    operation_request,
    project_media_request,
)
from ai_media_kit.flow.bridge import FlowBridge
from ai_media_kit.flow.db import FlowDb
from ai_media_kit.paths import default_user_data_dir

logger = logging.getLogger(__name__)


def _data_dir() -> Path:
    raw = os.environ.get("FLOW_DATA_DIR", "").strip()
    p = Path(raw).expanduser().resolve() if raw else (default_user_data_dir() / "flow")
    p.mkdir(parents=True, exist_ok=True)
    return p


API_HOST = os.environ.get("FLOW_HOST") or os.environ.get("API_HOST") or "127.0.0.1"
API_PORT = int(os.environ.get("FLOW_PORT") or "8776")
WS_HOST = os.environ.get("FLOW_WS_HOST") or os.environ.get("WS_HOST") or "127.0.0.1"
WS_PORT = int(os.environ.get("EX_FLOW_PORT") or os.environ.get("FLOW_WS_PORT") or "9776")
FLOW_TYPE = (os.environ.get("FLOW_TYPE") or "ui").strip().lower()
DEFAULT_PROJECT_ID = os.environ.get("FLOW_PROJECT_ID", "").strip()
MIN_INTERVAL_MS = int(float(os.environ.get("FLOW_GENERATION_MIN_INTERVAL_S", "3")) * 1000)
MAX_CONCURRENT = max(1, int(os.environ.get("FLOW_GENERATION_MAX_CONCURRENT", "1")))


class FlowAttachmentInput(BaseModel):
    file_path: str | None = None
    base64: str | None = None
    data_uri: str | None = None
    mime_type: str | None = None
    filename: str | None = None


class GenerateImageReq(BaseModel):
    prompt: str
    project_id: str = ""
    aspect_ratio: str = "IMAGE_ASPECT_RATIO_PORTRAIT"
    image_model: str | None = None
    thinking_level: str | None = None
    flow_agent: bool | None = None
    flow_type: str | None = None
    count: int = 1
    reference_media_ids: list[str] | None = None
    character_media_ids: list[str] | None = None
    attachments: list[FlowAttachmentInput] | None = None
    images: list[FlowAttachmentInput] | None = None


class GenerateOmniTextVideoReq(BaseModel):
    prompt: str
    project_id: str = ""
    duration_s: int = 8
    aspect_ratio: str = "VIDEO_ASPECT_RATIO_LANDSCAPE"
    resolution: str = "720p"
    flow_type: str | None = None


class GenerateVideoReq(BaseModel):
    prompt: str
    project_id: str = ""
    duration_s: int = 8
    aspect_ratio: str = "VIDEO_ASPECT_RATIO_LANDSCAPE"
    resolution: str = "720p"
    model_family: str | None = None
    start_image_media_id: str | None = None
    end_image_media_id: str | None = None
    reference_media_ids: list[str] | None = None
    attachments: list[FlowAttachmentInput] | None = None
    images: list[FlowAttachmentInput] | None = None
    flow_type: str | None = None


class CheckStatusReq(BaseModel):
    project_id: str = ""
    workflows: list[dict[str, Any]] | None = None
    operations: list[dict[str, Any]] = Field(default_factory=list)
    flow_type: str | None = None


class ExportImageReq(BaseModel):
    media_id: str | None = None
    image_url: str | None = None
    project_id: str = ""
    quality: str = "2K"
    output_path: str | None = None
    flow_type: str | None = None


def classify_account_error(raw: str) -> tuple[str, bool, str] | None:
    lower = raw.lower()
    if any(
        k in lower
        for k in (
            "account_disabled",
            "account_suspended",
            "user_disabled",
            "account locked",
            "account suspended",
            "account disabled",
            "account_disabled_redirect",
        )
    ):
        return ("locked", True, "Google account is locked, suspended, or disabled")
    if any(
        k in lower
        for k in ("permission_denied", "region_not_supported", "not_eligible", "not available in your country")
    ):
        return ("restricted", True, "Flow access is restricted on this account or region")
    if any(
        k in lower
        for k in ("public_error_unusual_activity", "unusual_activity", "unusual activity", "extension_hijack_detected", "http 429")
    ):
        return ("unusual_activity", False, "Google flagged unusual activity / rate limit")
    if any(
        k in lower
        for k in ("public_error_user_quota_reached", "public_error_per_model_daily_quota_reached", "resource_exhausted", "out of credits", "quota")
    ):
        return ("quota_exceeded", False, "Flow credits exhausted or daily quota reached")
    if any(k in lower for k in ("no_at_token", "signin_required", "unauthenticated", "http 401")):
        return ("unauthenticated", False, "Google account is signed out or session expired")
    return None


def _friendly_aspect_ratio(raw: str) -> str:
    up = raw.upper()
    if "PORTRAIT_THREE_FOUR" in up or "PORTRAIT_FOUR_THREE" in up or raw.strip() == "3:4":
        return "3:4"
    if "LANDSCAPE_FOUR_THREE" in up or raw.strip() == "4:3":
        return "4:3"
    if "PORTRAIT" in up or raw.strip() == "9:16":
        return "9:16"
    if "SQUARE" in up or raw.strip() == "1:1":
        return "1:1"
    return "16:9"


def _flow_turn_timeout_s(attachments_count: int) -> float:
    return min(250.0 + 90.0 * attachments_count, 600.0)


def _infer_mime(path: Path) -> str:
    ext = path.suffix.lower().lstrip(".")
    if ext in ("jpg", "jpeg"):
        return "image/jpeg"
    if ext == "webp":
        return "image/webp"
    if ext == "gif":
        return "image/gif"
    return "image/png"


def _decode_attachments(*groups: list[FlowAttachmentInput] | None) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for group in groups:
        if not group:
            continue
        for item in group:
            if item.file_path and item.file_path.strip():
                pb = Path(item.file_path.strip())
                raw_bytes = pb.read_bytes()
                out.append(
                    {
                        "filename": item.filename or pb.name or "upload.png",
                        "mimeType": item.mime_type or _infer_mime(pb),
                        "base64": base64.b64encode(raw_bytes).decode("ascii"),
                    }
                )
                continue
            raw_b64 = item.base64 or item.data_uri
            if raw_b64:
                if raw_b64.startswith("data:") and "," in raw_b64:
                    meta, data_part = raw_b64[5:].split(",", 1)
                    mime = meta.split(";", 1)[0] or "image/png"
                else:
                    mime = item.mime_type or "image/png"
                    data_part = raw_b64
                out.append(
                    {
                        "filename": item.filename or "upload.png",
                        "mimeType": mime,
                        "base64": data_part,
                    }
                )
    return out


def _detect_image_mime(data: bytes) -> str | None:
    if data.startswith(bytes.fromhex("89504e470d0a1a0a")):
        return "image/png"
    if data.startswith(bytes.fromhex("ffd8ff")):
        return "image/jpeg"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return None


def _decode_image_b64(raw: str) -> bytes | None:
    body = raw.split(";base64,", 1)[-1].strip()
    compact = "".join(body.split())
    try:
        return base64.b64decode(compact)
    except Exception:
        return None


def _sanitize_name(raw: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9_-]", "_", raw).strip("_")
    return (cleaned or "flow-image")[:48]


class FlowRuntime:
    def __init__(self, data_dir: Path | None = None) -> None:
        self.data_dir = data_dir or _data_dir()
        self.db = FlowDb(self.data_dir / "flow.db")
        self.bridge = FlowBridge(self.db, max_concurrent=MAX_CONCURRENT, min_interval_ms=MIN_INTERVAL_MS)
        self.last_account_issue: dict[str, Any] | None = None

    def note_issue(self, raw: str) -> None:
        classified = classify_account_error(raw)
        if classified:
            status, locked, reason = classified
            self.last_account_issue = {
                "status": status,
                "locked": locked,
                "reason": reason,
                "detail": raw[:240],
                "recorded_at_unix": int(time.time()),
            }

    def clear_issue(self) -> None:
        self.last_account_issue = None


_runtime: FlowRuntime | None = None


def get_runtime() -> FlowRuntime:
    global _runtime
    if _runtime is None:
        _runtime = FlowRuntime()
    return _runtime


def reset_runtime(data_dir: Path | None = None) -> FlowRuntime:
    global _runtime
    if _runtime is not None:
        _runtime.db.close()
    _runtime = FlowRuntime(data_dir=data_dir)
    return _runtime


async def _run_ws_server(bridge: FlowBridge) -> None:
    async with websockets.serve(bridge.handle_ws, WS_HOST, WS_PORT, max_size=64 * 1024 * 1024):
        logger.info("Flow Extension WebSocket server listening on ws://%s:%d", WS_HOST, WS_PORT)
        await asyncio.Future()


@asynccontextmanager
async def lifespan(app: FastAPI):
    rt = get_runtime()
    ws_enabled = os.environ.get("FLOW_ENABLE_WS", "1") == "1"
    ws_task = asyncio.create_task(_run_ws_server(rt.bridge)) if ws_enabled else None
    logger.info("Flow HTTP server starting on http://%s:%d", API_HOST, API_PORT)
    try:
        yield
    finally:
        if ws_task is not None:
            ws_task.cancel()
            try:
                await ws_task
            except asyncio.CancelledError:
                pass
        logger.info("Flow server stopped")


app = FastAPI(title="OpenClipo Flow Server", version="0.1.0", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


@app.get("/health")
async def health() -> dict[str, Any]:
    rt = get_runtime()
    return {
        "status": "ok",
        "service": "openclipo-flow",
        "engine": "python",
        "flow_type": FLOW_TYPE,
        "transport": "ui_turn" if FLOW_TYPE == "ui" else "api",
        "api_port": API_PORT,
        "ws_port": WS_PORT,
        "connected": rt.bridge.is_connected(),
        "extension_connected": rt.bridge.is_connected(),
        "profiles": rt.bridge.list_profiles(),
        "queue": rt.bridge.queue_status(),
    }


@app.get("/api/flow/queue")
async def flow_queue() -> dict[str, Any]:
    rt = get_runtime()
    return {
        "ok": True,
        "connected": rt.bridge.is_connected(),
        "queue": rt.bridge.queue_status(),
    }


@app.get("/api/flow/status")
@app.get("/api/flow/account-status")
async def flow_status() -> dict[str, Any]:
    rt = get_runtime()
    connected = rt.bridge.is_connected()
    checked_at = datetime.now(timezone.utc).isoformat()
    issue = rt.last_account_issue
    if issue and (int(time.time()) - int(issue["recorded_at_unix"]) > 900):
        issue = None

    if not connected:
        account: dict[str, Any] = {
            "status": issue["status"] if (issue and issue["locked"]) else "offline",
            "locked": bool(issue and issue["locked"]),
            "usable": False,
            "signed_in": None,
            "tab_present": False,
            "email": None,
            "tier": None,
            "credits": None,
            "reason": issue["reason"] if (issue and issue["locked"]) else "Flow extension not connected",
            "signals": [],
            "last_api_issue": issue,
            "checked_at": checked_at,
        }
    else:
        try:
            res = await rt.bridge.call_rpc("check_account_status", {}, serialize_turn=False, timeout_s=6.0)
            if res.get("error"):
                err_str = str(res["error"])
                rt.note_issue(err_str)
                account = {
                    "status": "unknown",
                    "locked": False,
                    "usable": False,
                    "signed_in": None,
                    "reason": err_str,
                    "signals": [err_str],
                    "last_api_issue": issue,
                    "checked_at": checked_at,
                }
            else:
                data = res.get("data") or {}
                st_str = str(data.get("status") or "unknown")
                locked = bool(data.get("locked", False))
                usable = bool(data.get("usable", False))
                reason = data.get("reason")
                signals = [str(s) for s in (data.get("signals") or [])]
                if st_str in ("active", "degraded") and issue:
                    st_str = issue["status"]
                    locked = issue["locked"]
                    usable = False
                    reason = issue["reason"]
                    signals.append(f"api_error: {issue['detail']}")
                account = {
                    "status": st_str,
                    "locked": locked,
                    "usable": usable,
                    "signed_in": data.get("signedIn"),
                    "tab_present": data.get("tabPresent", True),
                    "url": data.get("url"),
                    "project_id": data.get("projectId"),
                    "composer_ready": data.get("composerReady"),
                    "submit_enabled": data.get("submitEnabled"),
                    "captcha_required": data.get("captchaRequired", False),
                    "email": data.get("email"),
                    "account_label": data.get("accountLabel"),
                    "tier": data.get("tier"),
                    "credits": data.get("credits"),
                    "reason": reason,
                    "signals": signals,
                    "last_api_issue": issue,
                    "checked_at": checked_at,
                }
        except Exception as exc:
            account = {
                "status": issue["status"] if issue else "unknown",
                "locked": bool(issue and issue["locked"]),
                "usable": False,
                "signed_in": None,
                "reason": issue["reason"] if issue else str(exc),
                "signals": [str(exc)],
                "last_api_issue": issue,
                "checked_at": checked_at,
            }

    return {
        "ok": True,
        "connected": connected,
        "extension_connected": connected,
        "flow_type": FLOW_TYPE,
        "transport": "ui_turn" if FLOW_TYPE == "ui" else "api",
        "engine": "python",
        "host": API_HOST,
        "api_port": API_PORT,
        "ws_host": WS_HOST,
        "ws_port": WS_PORT,
        "flow_project_id": DEFAULT_PROJECT_ID or None,
        "profiles": rt.bridge.list_profiles(),
        "queue": rt.bridge.queue_status(),
        "account": account,
    }


@app.post("/api/flow/reload-extension")
async def reload_extension():
    rt = get_runtime()
    if not rt.bridge.is_connected():
        return JSONResponse(status_code=503, content={"detail": "Flow extension not connected"})
    try:
        res = await rt.bridge.call_rpc("reload_extension", {}, serialize_turn=False, timeout_s=10.0)
        return JSONResponse(status_code=200, content=res)
    except Exception as exc:
        return JSONResponse(status_code=502, content={"detail": str(exc)})


@app.get("/api/flow/probe-ui")
async def probe_ui():
    rt = get_runtime()
    if not rt.bridge.is_connected():
        return JSONResponse(status_code=503, content={"detail": "Flow extension not connected"})
    try:
        res = await rt.bridge.call_rpc("probe_ui", {}, serialize_turn=False, timeout_s=15.0)
        if res.get("error"):
            return JSONResponse(status_code=502, content={"detail": str(res["error"])})
        return JSONResponse(status_code=200, content=res.get("data"))
    except Exception as exc:
        return JSONResponse(status_code=502, content={"detail": str(exc)})


@app.post("/api/ext/callback")
async def ext_callback(request: Request, x_callback_secret: str | None = Header(default=None)):
    rt = get_runtime()
    if not rt.bridge.verify_callback_secret(x_callback_secret):
        return JSONResponse(status_code=401, content={"detail": "Invalid or missing X-Callback-Secret"})
    payload = await request.json()
    matched = rt.bridge.resolve_callback(payload)
    return {"ok": matched}


@app.post("/api/flow/generate-image")
async def generate_image(body: GenerateImageReq):
    rt = get_runtime()
    if not rt.bridge.is_connected():
        return JSONResponse(status_code=503, content={"detail": "Flow extension not connected"})
    try:
        attachments = _decode_attachments(body.attachments, body.images)
    except Exception as exc:
        return JSONResponse(status_code=400, content={"detail": f"Failed to read attachment: {exc}"})

    project_id = body.project_id.strip() or DEFAULT_PROJECT_ID
    project_title = datetime.now().strftime("OpenClipo %Y-%m-%d %H:%M:%S")
    params = {
        "mode": "image",
        "prompt": body.prompt,
        "projectId": project_id,
        "projectTitle": project_title,
        "ensureProject": True,
        "aspectRatio": _friendly_aspect_ratio(body.aspect_ratio),
        "rawAspectRatio": body.aspect_ratio,
        "count": max(1, min(4, body.count)),
        "imageModel": body.image_model,
        "thinkingLevel": body.thinking_level,
        "flowAgent": body.flow_agent,
        "referenceMediaIds": body.reference_media_ids,
        "characterMediaIds": body.character_media_ids,
        "attachments": attachments,
    }
    try:
        res = await rt.bridge.call_rpc(
            "run_flow_turn",
            params,
            serialize_turn=True,
            timeout_s=_flow_turn_timeout_s(len(attachments)),
        )
    except Exception as exc:
        rt.note_issue(str(exc))
        return JSONResponse(status_code=502, content={"detail": str(exc)})

    if res.get("error"):
        err_str = str(res["error"])
        rt.note_issue(err_str)
        return JSONResponse(status_code=502, content={"detail": err_str})

    rt.clear_issue()
    data = res.get("data") or {}
    db_pid = data.get("projectId")
    items: list[dict[str, Any]] = []
    seen: set[str] = set()

    for idx, url in enumerate(data.get("imageUrls") or []):
        if isinstance(url, str) and url not in seen:
            seen.add(url)
            extracted = extract_media_urls(url, "image")
            mid = extracted[0][0] if extracted else f"dom-img-{idx}"
            rt.db.upsert_media(mid, "image", url, db_pid)
            items.append({"mediaId": mid, "fifeUrl": url})

    raw_text = data.get("rawText")
    if isinstance(raw_text, str):
        for mid, url in extract_media_urls(raw_text, "image"):
            if url not in seen:
                seen.add(url)
                rt.db.upsert_media(mid, "image", url, db_pid)
                items.append({"mediaId": mid, "fifeUrl": url})

    return {
        "media": items,
        "images": items,
        "project_id": db_pid,
        "created_project": bool(data.get("createdProject", False)),
        "project_title": data.get("projectTitle"),
        "flow_type": "ui",
        "transport": "ui_turn",
    }


async def _submit_video_turn(rt: FlowRuntime, params: dict[str, Any]):
    if not rt.bridge.is_connected():
        return JSONResponse(status_code=503, content={"detail": "Flow extension not connected"})
    attachments = params.get("attachments") or []
    try:
        res = await rt.bridge.call_rpc(
            "run_flow_turn",
            params,
            serialize_turn=True,
            timeout_s=_flow_turn_timeout_s(len(attachments)),
        )
    except Exception as exc:
        rt.note_issue(str(exc))
        return JSONResponse(status_code=502, content={"detail": str(exc)})

    if res.get("error"):
        err_str = str(res["error"])
        rt.note_issue(err_str)
        return JSONResponse(status_code=502, content={"detail": err_str})

    rt.clear_issue()
    data = res.get("data") or {}
    proj_id = str(data.get("projectId") or "")
    workflows = list(data.get("workflows") or [])
    operations = list(data.get("operations") or [])
    raw_text = data.get("rawText")
    if not workflows and not operations and isinstance(raw_text, str):
        for mid, url in extract_media_urls(raw_text, "video"):
            rt.db.upsert_media(mid, "video", url, proj_id or None)
            workflows.append({"name": mid, "primaryMediaId": mid, "project_id": proj_id})

    return {
        "project_id": proj_id,
        "workflows": workflows,
        "operations": operations,
        "flowkitPolling": {
            "mode": "workflow" if workflows else "batch_operation",
            "project_id": proj_id,
            "workflows": workflows,
            "operations": operations,
        },
        "flow_type": "ui",
        "transport": "ui_turn",
    }


@app.post("/api/flow/generate-video-omni-text")
async def generate_video_omni_text(body: GenerateOmniTextVideoReq):
    rt = get_runtime()
    return await _submit_video_turn(
        rt,
        {
            "mode": "text_to_video",
            "prompt": body.prompt,
            "projectId": body.project_id.strip() or DEFAULT_PROJECT_ID,
            "durationS": body.duration_s,
            "aspectRatio": _friendly_aspect_ratio(body.aspect_ratio),
            "rawAspectRatio": body.aspect_ratio,
            "resolution": body.resolution,
        },
    )


@app.post("/api/flow/generate-video")
async def generate_video(body: GenerateVideoReq):
    rt = get_runtime()
    try:
        attachments = _decode_attachments(body.attachments, body.images)
    except Exception as exc:
        return JSONResponse(status_code=400, content={"detail": str(exc)})
    mode = "first_last" if body.end_image_media_id else ("first_frame" if body.start_image_media_id else "text_to_video")
    return await _submit_video_turn(
        rt,
        {
            "mode": mode,
            "prompt": body.prompt,
            "projectId": body.project_id.strip() or DEFAULT_PROJECT_ID,
            "durationS": body.duration_s,
            "aspectRatio": _friendly_aspect_ratio(body.aspect_ratio),
            "resolution": body.resolution,
            "modelFamily": body.model_family,
            "startImageMediaId": body.start_image_media_id,
            "endImageMediaId": body.end_image_media_id,
            "attachments": attachments,
        },
    )


@app.post("/api/flow/generate-video-refs")
@app.post("/api/flow/generate-video-omni")
async def generate_video_refs(body: GenerateVideoReq):
    rt = get_runtime()
    try:
        attachments = _decode_attachments(body.attachments, body.images)
    except Exception as exc:
        return JSONResponse(status_code=400, content={"detail": str(exc)})
    return await _submit_video_turn(
        rt,
        {
            "mode": "ingredients",
            "prompt": body.prompt,
            "projectId": body.project_id.strip() or DEFAULT_PROJECT_ID,
            "durationS": body.duration_s,
            "aspectRatio": _friendly_aspect_ratio(body.aspect_ratio),
            "resolution": body.resolution,
            "modelFamily": body.model_family,
            "referenceMediaIds": body.reference_media_ids,
            "attachments": attachments,
        },
    )


@app.post("/api/flow/check-status")
async def check_status(body: CheckStatusReq):
    rt = get_runtime()
    if not rt.bridge.is_connected():
        return JSONResponse(status_code=503, content={"detail": "Flow extension not connected"})

    if body.workflows:
        results: list[dict[str, Any]] = []
        for wf in body.workflows:
            media_id = str(wf.get("primaryMediaId") or wf.get("primary_media_id") or wf.get("name") or "")
            name = str(wf.get("name") or media_id)
            proj_id = str(wf.get("project_id") or wf.get("projectId") or body.project_id)
            if not media_id:
                continue
            cached = rt.db.get_media_url(media_id)
            if cached:
                results.append(
                    {
                        "name": name,
                        "primary_media_id": media_id,
                        "project_id": proj_id,
                        "done": True,
                        "status": "MEDIA_GENERATION_STATUS_SUCCESSFUL",
                        "media": {"media_id": media_id, "url": cached, "resolved_via": "cache"},
                    }
                )
                continue

            resolved_url: str | None = None
            try:
                resp = await rt.bridge.call_rpc(
                    "batch_rpc",
                    {"rpcid": RPC_MEDIA, "freq": media_request(media_id)},
                    serialize_turn=False,
                    timeout_s=30.0,
                )
                raw_text = resp.get("data")
                if isinstance(raw_text, str):
                    for mid, url in extract_media_urls_for_rpc(raw_text, RPC_MEDIA, "video"):
                        rt.db.upsert_media(mid, "video", url, proj_id or None)
                        if mid == media_id or resolved_url is None:
                            resolved_url = url
            except Exception:
                resolved_url = None

            if resolved_url:
                results.append(
                    {
                        "name": name,
                        "primary_media_id": media_id,
                        "project_id": proj_id,
                        "done": True,
                        "status": "MEDIA_GENERATION_STATUS_SUCCESSFUL",
                        "media": {"media_id": media_id, "url": resolved_url, "resolved_via": "as29s"},
                    }
                )
            else:
                results.append(
                    {
                        "name": name,
                        "primary_media_id": media_id,
                        "project_id": proj_id,
                        "done": False,
                        "status": "PENDING",
                    }
                )
        all_done = bool(results) and all(r.get("done") for r in results)
        return {"done": all_done, "status": "COMPLETED" if all_done else "PENDING", "workflows": results}

    if not body.operations:
        return JSONResponse(status_code=400, content={"detail": "Provide workflows or operations"})

    out_ops: list[dict[str, Any]] = []
    for op in body.operations:
        inner = op.get("operation") if isinstance(op.get("operation"), dict) else {}
        op_id = str(inner.get("name") or op.get("name") or "")
        if not op_id:
            continue
        video_url: str | None = None
        try:
            resp = await rt.bridge.call_rpc(
                "batch_rpc",
                {"rpcid": RPC_OPERATION, "freq": operation_request(op_id)},
                serialize_turn=False,
                timeout_s=30.0,
            )
            raw_text = resp.get("data")
            if isinstance(raw_text, str):
                parsed = extract_media_urls_for_rpc(raw_text, RPC_OPERATION, "video")
                if parsed:
                    mid, u = parsed[0]
                    rt.db.upsert_media(mid, "video", u, None)
                    video_url = u
        except Exception:
            pass

        if video_url is None and body.project_id.strip():
            pid = body.project_id.strip()
            try:
                list_resp = await rt.bridge.call_rpc(
                    "batch_rpc",
                    {"rpcid": RPC_PROJECT_MEDIA, "freq": project_media_request(pid), "match": op_id},
                    serialize_turn=False,
                    timeout_s=30.0,
                )
                ltext = list_resp.get("data")
                if isinstance(ltext, str):
                    mid = find_media_id_in_listing(ltext, op_id)
                    if mid:
                        mresp = await rt.bridge.call_rpc(
                            "batch_rpc",
                            {"rpcid": RPC_MEDIA, "freq": media_request(mid)},
                            serialize_turn=False,
                            timeout_s=30.0,
                        )
                        mtext = mresp.get("data")
                        if isinstance(mtext, str):
                            mparsed = extract_media_urls(mtext, "video")
                            if mparsed:
                                rmid, u = mparsed[0]
                                rt.db.upsert_media(rmid, "video", u, pid)
                                video_url = u
            except Exception:
                pass

        if video_url:
            out_ops.append({"operation": {"name": op_id}, "status": "MEDIA_GENERATION_STATUS_SUCCESSFUL", "fifeUrl": video_url})
        else:
            out_ops.append({"operation": {"name": op_id}, "status": "MEDIA_GENERATION_STATUS_PENDING"})
    return {"operations": out_ops}


@app.post("/api/flow/export-image")
@app.post("/api/flow/download-2k")
async def export_image(body: ExportImageReq):
    rt = get_runtime()
    if not rt.bridge.is_connected():
        return JSONResponse(status_code=503, content={"detail": "Flow extension not connected"})

    pid = body.project_id.strip() or DEFAULT_PROJECT_ID
    quality = body.quality.strip().upper() or "2K"
    resolved_url = (body.image_url or "").strip() or (rt.db.get_media_url(body.media_id.strip()) if body.media_id else None)
    try:
        res = await rt.bridge.call_rpc(
            "export_flow_image",
            {"mediaId": body.media_id, "imageUrl": resolved_url, "projectId": pid, "quality": quality},
            serialize_turn=True,
            timeout_s=120.0,
        )
    except Exception as exc:
        rt.note_issue(str(exc))
        return JSONResponse(status_code=502, content={"detail": str(exc)})

    if res.get("error"):
        err_str = str(res["error"])
        rt.note_issue(err_str)
        return JSONResponse(status_code=502, content={"detail": err_str, "debug": res.get("debug")})

    rt.clear_issue()
    data = res.get("data") or {}
    source = "blob"
    b64 = None
    if isinstance(data.get("rawText"), str):
        spr = extract_upscaled_image_base64(data["rawText"])
        if spr:
            b64 = spr
            source = "sprcad"
    if not b64 and isinstance(data.get("encodedImage"), str):
        b64 = data["encodedImage"]

    if not b64:
        return JSONResponse(status_code=502, content={"detail": "FLOW_EXPORT_NO_IMAGE_BYTES", "data": data})
    raw_bytes = _decode_image_b64(b64)
    if not raw_bytes:
        return JSONResponse(status_code=502, content={"detail": "FLOW_EXPORT_INVALID_BASE64"})

    mime_type = _detect_image_mime(raw_bytes) or str(data.get("mimeType") or "image/jpeg")
    ext = "png" if mime_type == "image/png" else ("webp" if mime_type == "image/webp" else "jpg")
    resolved_mid = str(data.get("mediaId") or body.media_id or "flow-image")
    resolved_pid = str(data.get("projectId") or pid)

    if body.output_path and body.output_path.strip():
        dest = Path(body.output_path.strip())
    else:
        fname = f"{_sanitize_name(resolved_mid)}_{quality.lower()}_{int(time.time())}.{ext}"
        dest = rt.data_dir / "downloads" / fname

    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(raw_bytes)
    export_id = f"exp_{uuid.uuid4().hex}"
    rt.db.create_export(export_id, resolved_mid, resolved_pid, quality, mime_type, str(dest), len(raw_bytes))

    return {
        "ok": True,
        "export_id": export_id,
        "local_url": f"/api/flow/exports/{export_id}",
        "delete_url": f"/api/flow/exports/{export_id}",
        "flow_type": "ui",
        "transport": "ui_turn",
        "quality": quality,
        "media_id": resolved_mid,
        "project_id": resolved_pid,
        "file_path": str(dest),
        "bytes": len(raw_bytes),
        "mime_type": mime_type,
        "source": source,
    }


@app.get("/api/flow/exports")
async def list_exports():
    rt = get_runtime()
    rows = rt.db.list_exports(50)
    for r in rows:
        r["local_url"] = f"/api/flow/exports/{r['export_id']}"
        r["delete_url"] = f"/api/flow/exports/{r['export_id']}"
    return {"exports": rows}


@app.get("/api/flow/exports/{export_id}")
async def get_export(
    export_id: str,
    delete: bool = Query(default=False),
    auto_delete: bool = Query(default=False),
):
    rt = get_runtime()
    rec = rt.db.get_export(export_id)
    if not rec:
        return JSONResponse(status_code=404, content={"detail": "Export not found"})
    fp = Path(rec["file_path"])
    if not fp.is_file():
        return JSONResponse(status_code=404, content={"detail": "Export file missing on disk"})
    if delete or auto_delete:
        data = fp.read_bytes()
        rt.db.delete_export(export_id)
        try:
            if rt.data_dir.resolve() in fp.resolve().parents:
                fp.unlink(missing_ok=True)
        except OSError:
            pass
        from fastapi.responses import Response
        return Response(content=data, media_type=rec["mime_type"])
    return FileResponse(path=str(fp), media_type=rec["mime_type"], filename=fp.name)


@app.delete("/api/flow/exports/{export_id}")
async def delete_export(export_id: str):
    rt = get_runtime()
    rec = rt.db.delete_export(export_id)
    if not rec:
        return JSONResponse(status_code=404, content={"detail": "Export not found"})
    fp = Path(rec["file_path"])
    deleted = False
    try:
        if rt.data_dir.resolve() in fp.resolve().parents and fp.is_file():
            fp.unlink()
            deleted = True
    except OSError:
        pass
    return {"ok": True, "export_id": export_id, "deleted": deleted}


@app.get("/api/flow/media")
async def list_media():
    rt = get_runtime()
    return {"media": rt.db.list_recent_media(50)}
