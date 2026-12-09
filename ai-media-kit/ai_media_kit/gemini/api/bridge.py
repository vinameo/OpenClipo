"""Bridge, Health, Capabilities & Live Capture endpoints."""
from __future__ import annotations

import base64
import logging
import mimetypes
import time
from pathlib import Path
from typing import Any, Optional

from fastapi import APIRouter, Header, HTTPException, Request
from pydantic import BaseModel

from ai_media_kit.gemini.config import (
    API_PORT,
    ASSETS_DIR,
    AUTO_DELETE_EPHEMERAL,
    CHAT_MAX_CONCURRENT,
    CHAT_MIN_INTERVAL_S,
    DEFAULT_CREATE_IMAGE_TOOL,
    DEFAULT_IMAGE_ASPECT_RATIO,
    DEFAULT_IMAGE_QUALITY,
    DEFAULT_MODEL,
    DEFAULT_THINKING_LEVEL,
    DEFAULT_THREAD_MODE,
    IMAGE_MAX_CONCURRENT,
    IMAGE_MIN_INTERVAL_S,
    MAX_ATTACHMENT_FILES,
    MAX_ATTACHMENT_TOTAL_BYTES,
    MODELS_CONFIG,
    QUEUE_MAX_CONCURRENT,
    QUEUE_MAX_RETRIES,
    WS_PORT,
)
from ai_media_kit.gemini.db import crud
from ai_media_kit.gemini.protocol import bard_codec as bc
from ai_media_kit.gemini.services.asset_store import image_dimensions
from ai_media_kit.gemini.services.bridge_client import get_bridge_client
from ai_media_kit.gemini.services.capture_store import get_capture_store
from ai_media_kit.gemini.services.event_bus import event_bus
from ai_media_kit.gemini.services.gemini_service import get_gemini_service
from ai_media_kit.gemini.worker.processor import get_worker

logger = logging.getLogger(__name__)

router = APIRouter(tags=["bridge"])


class CaptureModeRequest(BaseModel):
    enabled: bool


class ProbeTabRequest(BaseModel):
    profile_id: Optional[str] = None
    inspect_menus: bool = False


class DownloadImageRequest(BaseModel):
    url: str
    upgrade_full_res: bool = True
    filename: Optional[str] = None
    profile_id: Optional[str] = None


@router.get("/health")
async def health() -> dict[str, Any]:
    client = get_bridge_client()
    worker = get_worker()
    counts = await crud.get_queue_counts()
    return {
        "status": "ok",
        "service": "openclipo-gemini",
        "engine": "python",
        "profiles": client.list_profiles(),
        "api_port": API_PORT,
        "ws_port": WS_PORT,
        "extension_connected": client.connected,
        "bridge": client.stats,
        "queue": {
            "worker_running": worker.is_running,
            "active_workers": worker.active_count,
            "pending": counts["PENDING"],
            "processing": counts["PROCESSING"],
        },
    }


@router.get("/api/profiles")
async def list_profiles() -> dict[str, Any]:
    client = get_bridge_client()
    return {"profiles": client.list_profiles()}


@router.get("/api/capabilities")
async def capabilities() -> dict[str, Any]:
    """Return defaults, available options, and AI guide for thread_mode selection."""
    return {
        "defaults": {
            "model": DEFAULT_MODEL,
            "thinking_level": DEFAULT_THINKING_LEVEL,
            "aspect_ratio": DEFAULT_IMAGE_ASPECT_RATIO,
            "image_quality": DEFAULT_IMAGE_QUALITY,
            "create_image_tool": DEFAULT_CREATE_IMAGE_TOOL,
            "thread_mode": DEFAULT_THREAD_MODE,
            "auto_delete_ephemeral": AUTO_DELETE_EPHEMERAL,
        },
        "limits": {
            "chat_max_concurrent_per_profile": CHAT_MAX_CONCURRENT,
            "chat_min_interval_s": CHAT_MIN_INTERVAL_S,
            "image_max_concurrent_per_profile": IMAGE_MAX_CONCURRENT,
            "image_min_interval_s": IMAGE_MIN_INTERVAL_S,
            "queue_max_concurrent_workers": QUEUE_MAX_CONCURRENT,
            "queue_max_retries": QUEUE_MAX_RETRIES,
            "max_attachment_files": MAX_ATTACHMENT_FILES,
            "max_attachment_total_bytes": MAX_ATTACHMENT_TOTAL_BYTES,
        },
        "attachment_policy": {
            "max_files_per_request": MAX_ATTACHMENT_FILES,
            "max_total_bytes_per_request": MAX_ATTACHMENT_TOTAL_BYTES,
            "accepted_formats": [
                "multipart/form-data file parts (e.g., files=@img1.png -F files=@img2.jpg)",
                "JSON attachments/images array (base64 object or data:image/...;base64,... URI)",
                "attachment_asset_ids / source_asset_id from POST /api/upload or /api/upload-base64",
            ],
            "notes": (
                "Up to 5 image files and at most 10 MB combined total per request across "
                "all attachment sources on /api/image/generate, /api/image/edit, /api/chat, "
                "/api/jobs, /api/jobs/batch, and /v1/chat/completions."
            ),
        },
        "queue_policy": {
            "enqueue_endpoint": "POST /api/jobs",
            "batch_enqueue_endpoint": "POST /api/jobs/batch",
            "batch_status_endpoint": "GET /api/jobs/batch-status?batch_id={batch_id}",
            "queue_status_endpoint": "GET /api/queue/status",
            "cancel_endpoint": "POST /api/jobs/{job_id}/cancel",
            "ai_instruction": (
                "For multiple simultaneous image requests, either submit a batch via POST /api/jobs/batch "
                "(recommended for 3+ images) and poll GET /api/jobs/batch-status?batch_id=... until done=true, "
                "or call POST /api/image/generate where concurrent requests are queued FIFO per profile and "
                "balanced across healthy profiles."
            ),
        },
        "models": MODELS_CONFIG.get("models", {}),
        "thinking_levels": MODELS_CONFIG.get("thinking_levels", {}),
        "aspect_ratios": MODELS_CONFIG.get("aspect_ratios", {}),
        "image_qualities": MODELS_CONFIG.get("image_qualities", {}),
        "asset_lifecycle_policy": {
            "storage_role": "temporary_staging",
            "download_endpoint": "GET /api/assets/{asset_id}",
            "delete_endpoint": "DELETE /api/assets/{asset_id}",
            "batch_delete_endpoint": "POST /api/assets/delete-batch",
            "ai_instruction": (
                "Generated and uploaded files live temporarily in gemini-kit's output/assets/ folder. "
                "When an external AI system downloads an asset from local_url (GET /api/assets/{asset_id}) "
                "and persists it on its own side, it MUST/SHOULD call DELETE /api/assets/{asset_id} "
                "(or POST /api/assets/delete-batch) to delete the staged file and free server disk space."
            ),
        },
        "failover_and_stop_policy": {
            "auto_profile_failover": True,
            "quota_error_code": "ALL_PROFILES_QUOTA_EXHAUSTED",
            "pinned_quota_error_code": "PINNED_PROFILE_QUOTA_EXHAUSTED",
            "ai_action_on_stop_recommended": (
                "If HTTP 429 or stream error includes stop_recommended=true / "
                "error_code='ALL_PROFILES_QUOTA_EXHAUSTED', immediately halt further requests "
                "and report quota exhaustion to the user."
            ),
        },
        "thread_modes": {
            "ephemeral": {
                "description": (
                    "One-shot mode: starts a clean chat, saves outputs and downloads "
                    "generated images locally, then deletes the remote chat on gemini.google.com."
                ),
                "recommended_for": [
                    "Single-turn Q&A, translation, summarization, extraction",
                    "Independent batch image generation without cross-prompt style leakage",
                    "Stateless OpenAI-compatible calls without a thread_id",
                ],
            },
            "persistent": {
                "description": (
                    "Multi-turn mode: keeps a durable thread_id pinned to the owning Google profile "
                    "so subsequent turns or iterative image edits preserve full context. "
                    "Call DELETE /api/threads/{id}?delete_remote=true when finished."
                ),
                "recommended_for": [
                    "Iterative image editing (e.g. 'change background to sunset')",
                    "Multi-scene storytelling needing consistent context",
                    "Multi-step coding/debugging conversations",
                ],
            },
        },
    }


@router.post("/api/ext/callback")
async def ext_callback(
    request: Request,
    x_callback_secret: Optional[str] = Header(default=None),
) -> dict[str, Any]:
    """Authenticated HTTP callback used by the Chrome extension to return RPC/stream completion."""
    client = get_bridge_client()
    if not client.verify_callback_secret(x_callback_secret):
        raise HTTPException(status_code=401, detail="Invalid or missing X-Callback-Secret")

    data = await request.json()
    matched = client.resolve_callback(data)
    return {"ok": matched}


@router.post("/api/ext/netlog")
async def ext_netlog(request: Request) -> dict[str, Any]:
    """Receive sanitized webRequest captures when Capture Mode is enabled."""
    payload = await request.json()
    entry = get_capture_store().record(payload)
    await event_bus.emit("capture_recorded", {
        "file": entry["file"],
        "kind": entry["kind"],
        "path": entry["path"],
        "status_code": entry.get("status_code"),
    })
    logger.info("Captured %s %s -> %s", entry["kind"], entry["path"], entry["file"])
    return {"ok": True, "file": entry["file"], "kind": entry["kind"]}


@router.get("/api/ext/captures")
async def list_captures() -> dict[str, Any]:
    store = get_capture_store()
    items = store.list_recent()
    return {"count": len(items), "captures": items}


@router.delete("/api/ext/captures")
async def clear_captures() -> dict[str, Any]:
    cleared = get_capture_store().clear()
    return {"cleared": cleared}


@router.post("/api/ext/capture-mode")
async def set_capture_mode(body: CaptureModeRequest) -> dict[str, Any]:
    return await get_bridge_client().set_capture_mode(body.enabled)


@router.post("/api/ext/probe-tab")
async def probe_tab(body: ProbeTabRequest | None = None) -> dict[str, Any]:
    pid = body.profile_id if body else None
    result = await get_bridge_client().probe_tab(pinned_profile_id=pid)
    if result.get("error"):
        raise HTTPException(status_code=502, detail=result["error"])
    return result


@router.post("/api/ext/probe-ui")
async def probe_ui(body: ProbeTabRequest | None = None) -> dict[str, Any]:
    pid = body.profile_id if body else None
    inspect_menus = bool(body.inspect_menus) if body else False
    result = await get_bridge_client().probe_ui(
        pinned_profile_id=pid,
        inspect_menus=inspect_menus,
    )
    if result.get("error"):
        raise HTTPException(status_code=502, detail=result["error"])
    return result


def _upgrade_lh3_url(url: str, *, suffix: str = "=s0") -> str:
    """Delegate to `bard_codec.upgrade_lh3_url` (preserved for callers/tests)."""
    return bc.upgrade_lh3_url(url, suffix=suffix)


class InspectConversationRequest(BaseModel):
    conversation_id: str
    limit: int = 10
    profile_id: Optional[str] = None
    include_raw: bool = False


@router.post("/api/ext/inspect-conversation")
async def inspect_conversation(body: InspectConversationRequest) -> dict[str, Any]:
    """Run `hNvQHb` on an existing Gemini conversation and return parsed turns (plus optional raw payload)."""
    res = await get_bridge_client().batch_rpc(
        bc.RPC_GET_CONVERSATION,
        bc.get_conversation_request(body.conversation_id, limit=body.limit),
        pinned_profile_id=body.profile_id,
        timeout=20.0,
    )
    if res.get("error"):
        raise HTTPException(status_code=502, detail=res["error"])
    payload = bc.first_payload(res.get("data") or "", bc.RPC_GET_CONVERSATION)
    turns = bc.parse_conversation_turns(payload)
    out: dict[str, Any] = {
        "ok": True,
        "conversation_id": bc.normalize_conversation_id(body.conversation_id),
        "turns": [
            {
                "conversation_id": t.conversation_id,
                "response_id": t.response_id,
                "choice_id": t.choice_id,
                "prompt": t.prompt,
                "text": t.text,
                "model_wire_id": t.model_wire_id,
                "aspect_pair": t.aspect_pair,
                "image_urls": t.image_urls,
                "revised_prompts": t.revised_prompts,
                "upsample_target_count": len(t.upsample_targets),
            }
            for t in turns
        ],
    }
    if body.include_raw:
        out["raw_payload"] = payload
    return out


class UpscaleRemoteImageRequest(BaseModel):
    conversation_id: str
    turn_index: int = -1
    image_index: int = 0
    profile_id: Optional[str] = None
    suffix: str = "=s0-d-I"
    filename: Optional[str] = None
    force_rpc: bool = True


@router.post("/api/ext/upscale-image")
async def upscale_remote_image(body: UpscaleRemoteImageRequest) -> dict[str, Any]:
    """Fetch 2K high-resolution image via `c8o8Fe` RPC for a generated image in a Gemini conversation."""
    return await get_gemini_service().upscale_image(
        conversation_id=body.conversation_id,
        turn_index=body.turn_index,
        image_index=body.image_index,
        profile_id=body.profile_id,
        suffix=body.suffix,
        force_rpc=body.force_rpc,
        filename=body.filename,
    )


@router.post("/api/ext/scan-images")
async def scan_images(body: ProbeTabRequest | None = None) -> dict[str, Any]:
    pid = body.profile_id if body else None
    result = await get_bridge_client().scan_images(pinned_profile_id=pid)
    if result.get("error"):
        raise HTTPException(status_code=502, detail=result["error"])
    return result


@router.post("/api/ext/download-image")
async def download_image(body: DownloadImageRequest) -> dict[str, Any]:
    target_url = _upgrade_lh3_url(body.url) if body.upgrade_full_res else body.url
    result = await get_bridge_client().fetch_media(target_url, pinned_profile_id=body.profile_id)
    if result.get("error"):
        raise HTTPException(status_code=502, detail=result["error"])

    data = result.get("data") or {}
    b64 = data.get("base64")
    if not b64:
        raise HTTPException(status_code=502, detail="No image payload returned")

    raw = base64.b64decode(b64)
    mime = str(data.get("mimeType") or "image/png").split(";")[0].strip()
    ext = mimetypes.guess_extension(mime) or ".png"
    if ext == ".jpe":
        ext = ".jpg"

    ASSETS_DIR.mkdir(parents=True, exist_ok=True)
    safe_name = Path(body.filename).name if body.filename else f"gemini_{int(time.time() * 1000)}{ext}"
    out_path = ASSETS_DIR / safe_name
    out_path.write_bytes(raw)

    width, height = image_dimensions(raw)
    return {
        "ok": True,
        "requested_url": target_url,
        "mime_type": mime,
        "size_bytes": len(raw),
        "width": width,
        "height": height,
        "local_path": str(out_path),
    }
