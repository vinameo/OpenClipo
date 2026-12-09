"""Gemini-native Chat, Create Image, Upload, Assets, and Thread management routes."""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Literal, Optional

from fastapi import APIRouter, File, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field

from ai_media_kit.gemini.db import crud
from ai_media_kit.gemini.services.asset_store import get_asset_store
from ai_media_kit.gemini.services.attachments import (
    AttachmentInput,
    InlineAttachment,
    combine_attachment_sources,
    decode_inline_attachment,
    enforce_attachment_limits,
    multipart_openapi_schema,
    parse_json_or_multipart,
    validate_and_stage_attachments,
    validate_image_payload,
)
from ai_media_kit.gemini.services.bridge_client import get_bridge_client
from ai_media_kit.gemini.services.gemini_service import get_gemini_service
from ai_media_kit.gemini.services.thread_manager import get_thread_manager

router = APIRouter(prefix="/api", tags=["gemini"])


class ChatRequest(BaseModel):
    prompt: str
    thread_mode: Optional[Literal["ephemeral", "persistent"]] = Field(
        default=None,
        description=(
            "'ephemeral' = one-shot chat, auto-deletes remote Gemini thread after completion; "
            "'persistent' = durable multi-turn thread pinned to owning profile."
        ),
    )
    thread_id: Optional[str] = Field(
        default=None,
        description="Existing persistent thread_id to continue.",
    )
    model: Optional[str] = Field(default=None, description="Defaults to 'hydrogen'.")
    thinking_level: Optional[str] = Field(
        default=None,
        description="Defaults to 'medium' ('Trung bình'). Also accepts 'low'/'Thấp', 'high'/'Cao'.",
    )
    create_image: bool = False
    aspect_ratio: Optional[str] = Field(
        default=None,
        description="Defaults to '16:9' when create_image=true. Supports '16:9', '9:16', '1:1', '4:3', '3:4'.",
    )
    image_quality: Optional[str] = Field(
        default=None,
        description="Defaults to '2k' (native 2752x1536 on 16:9 via c8o8Fe). Pass '1k' or 'standard' for inline canvas resolution.",
    )
    attachment_asset_ids: Optional[list[str]] = None
    attachments: Optional[list[AttachmentInput]] = Field(
        default=None,
        description="Inline base64/data-URI images (combined with asset IDs/multipart files: max 5 files, 10 MB total).",
    )
    images: Optional[list[AttachmentInput]] = Field(
        default=None,
        description="Alias for `attachments`.",
    )
    stream: bool = False


class GenerateImageRequest(BaseModel):
    prompt: str
    thread_mode: Optional[Literal["ephemeral", "persistent"]] = Field(
        default=None,
        description=(
            "Use 'ephemeral' for standalone batch images (prevents context leakage); "
            "use 'persistent' if you plan to follow up with /api/image/edit."
        ),
    )
    thread_id: Optional[str] = None
    model: Optional[str] = Field(default=None, description="Defaults to 'hydrogen'.")
    thinking_level: Optional[str] = Field(default=None, description="Defaults to 'medium' ('Trung bình').")
    aspect_ratio: Optional[str] = Field(default=None, description="Defaults to '16:9'.")
    image_quality: Optional[str] = Field(
        default=None,
        description="Defaults to '2k' (native 2752x1536 on 16:9 via c8o8Fe). Pass '1k' or 'standard' for fast inline canvas.",
    )
    attachment_asset_ids: Optional[list[str]] = None
    attachments: Optional[list[AttachmentInput]] = Field(
        default=None,
        description="Inline base64/data-URI images (combined with asset IDs/multipart files: max 5 files, 10 MB total).",
    )
    images: Optional[list[AttachmentInput]] = Field(
        default=None,
        description="Alias for `attachments`.",
    )


class EditImageRequest(BaseModel):
    prompt: str
    thread_id: Optional[str] = None
    source_asset_id: Optional[str] = None
    attachment_asset_ids: Optional[list[str]] = None
    attachments: Optional[list[AttachmentInput]] = Field(
        default=None,
        description="Inline base64/data-URI images (combined with asset IDs/multipart files: max 5 files, 10 MB total).",
    )
    images: Optional[list[AttachmentInput]] = Field(
        default=None,
        description="Alias for `attachments`.",
    )
    model: Optional[str] = None
    thinking_level: Optional[str] = None
    aspect_ratio: Optional[str] = None
    image_quality: Optional[str] = Field(
        default=None,
        description="Defaults to '2k' (native 2752x1536 on 16:9 via c8o8Fe). Pass '1k' or 'standard' for fast inline canvas.",
    )


class UpscaleImageRequest(BaseModel):
    thread_id: Optional[str] = Field(
        default=None,
        description="Persistent Gemini Kit thread_id containing the generated image.",
    )
    conversation_id: Optional[str] = Field(
        default=None,
        description="Remote gemini.google.com conversation ID (e.g. 'c_40d309c8df2ce8ca').",
    )
    turn_index: int = -1
    image_index: int = 0
    image_quality: str = "2k"
    profile_id: Optional[str] = None
    force_rpc: bool = False


class UploadBase64Request(BaseModel):
    image_base64: str
    mime_type: str = "image/png"
    filename: str = "upload.png"


class DeleteAssetsBatchRequest(BaseModel):
    asset_ids: list[str] = Field(
        ...,
        description="List of asset IDs to delete from disk and SQLite after the external AI has downloaded them.",
    )


async def _parse_request_and_stage_attachments(
    request: Request,
    model_cls: Any,
    *,
    require_edit_source: bool = False,
) -> tuple[Any, list[str]]:
    body, upload_files = await parse_json_or_multipart(request, model_cls)
    existing_ids, inline_items = combine_attachment_sources(
        attachment_asset_ids=getattr(body, "attachment_asset_ids", None),
        source_asset_id=getattr(body, "source_asset_id", None),
        attachments=getattr(body, "attachments", None),
        images=getattr(body, "images", None),
    )

    if require_edit_source and not getattr(body, "thread_id", None) and not existing_ids and not inline_items and not upload_files:
        raise HTTPException(
            status_code=400,
            detail="Provide thread_id, source_asset_id, attachment_asset_ids, inline attachments, or uploaded image files",
        )

    staged_ids = await validate_and_stage_attachments(
        existing_asset_ids=existing_ids,
        inline_items=inline_items,
        upload_files=upload_files,
    )
    return body, staged_ids


@router.post("/chat", openapi_extra=multipart_openapi_schema(ChatRequest))
async def chat(request: Request):
    body, staged_ids = await _parse_request_and_stage_attachments(request, ChatRequest)
    svc = get_gemini_service()
    if body.stream:
        async def _sse():
            async for ev in svc.stream_turn(
                prompt=body.prompt,
                thread_mode=body.thread_mode,
                thread_id=body.thread_id,
                model=body.model,
                thinking_level=body.thinking_level,
                create_image=body.create_image,
                aspect_ratio=body.aspect_ratio,
                image_quality=body.image_quality,
                attachment_asset_ids=staged_ids or None,
            ):
                yield f"data: {json.dumps(ev, ensure_ascii=False)}\n\n"
        return StreamingResponse(_sse(), media_type="text/event-stream")

    return await svc.run_turn(
        prompt=body.prompt,
        thread_mode=body.thread_mode,
        thread_id=body.thread_id,
        model=body.model,
        thinking_level=body.thinking_level,
        create_image=body.create_image,
        aspect_ratio=body.aspect_ratio,
        image_quality=body.image_quality,
        attachment_asset_ids=staged_ids or None,
    )


@router.post("/image/generate", openapi_extra=multipart_openapi_schema(GenerateImageRequest))
async def generate_image(request: Request):
    body, staged_ids = await _parse_request_and_stage_attachments(request, GenerateImageRequest)
    svc = get_gemini_service()
    return await svc.run_turn(
        prompt=body.prompt,
        thread_mode=body.thread_mode,
        thread_id=body.thread_id,
        model=body.model,
        thinking_level=body.thinking_level,
        create_image=True,
        aspect_ratio=body.aspect_ratio,
        image_quality=body.image_quality,
        attachment_asset_ids=staged_ids or None,
    )


@router.post("/image/edit", openapi_extra=multipart_openapi_schema(EditImageRequest))
async def edit_image(request: Request):
    body, staged_ids = await _parse_request_and_stage_attachments(
        request,
        EditImageRequest,
        require_edit_source=True,
    )
    svc = get_gemini_service()
    return await svc.run_turn(
        prompt=body.prompt,
        thread_mode="persistent",
        thread_id=body.thread_id,
        model=body.model,
        thinking_level=body.thinking_level,
        create_image=True,
        aspect_ratio=body.aspect_ratio,
        image_quality=body.image_quality,
        attachment_asset_ids=staged_ids or None,
    )


@router.post(
    "/image/upscale",
    summary="Export/upscale an existing generated image at 2K via c8o8Fe",
    description="Fetches the 2K full-resolution image (e.g. 2752x1536) for a persistent thread or remote Gemini conversation.",
)
async def upscale_image(body: UpscaleImageRequest) -> dict[str, Any]:
    return await get_gemini_service().upscale_image(
        thread_id=body.thread_id,
        conversation_id=body.conversation_id,
        turn_index=body.turn_index,
        image_index=body.image_index,
        profile_id=body.profile_id,
        image_quality=body.image_quality,
        force_rpc=body.force_rpc,
    )


@router.post("/upload")
async def upload_file(file: UploadFile = File(...)) -> dict[str, Any]:
    raw = await file.read()
    mime = validate_image_payload(raw, mime_type=file.content_type, filename=file.filename)
    enforce_attachment_limits(1, len(raw))
    store = get_asset_store()
    return await store.save_bytes(
        raw,
        kind="input_file",
        mime_type=mime,
        filename=file.filename or "upload.png",
    )


@router.post("/upload-base64")
async def upload_base64(body: UploadBase64Request) -> dict[str, Any]:
    raw, mime, fname = decode_inline_attachment(
        InlineAttachment(
            image_base64=body.image_base64,
            mime_type=body.mime_type,
            filename=body.filename,
        )
    )
    enforce_attachment_limits(1, len(raw))
    store = get_asset_store()
    return await store.save_bytes(
        raw,
        kind="input_file",
        mime_type=mime,
        filename=fname or "upload.png",
    )


@router.get(
    "/assets",
    summary="List staged assets",
    description=(
        "List files currently staged in gemini-kit local storage. External AI callers should "
        "call DELETE /api/assets/{asset_id} after downloading each needed file."
    ),
)
async def list_assets(limit: int = 100) -> dict[str, Any]:
    rows = await crud.list_assets(limit=limit)
    for r in rows:
        r["local_url"] = f"/api/assets/{r['id']}"
        r["delete_url"] = f"/api/assets/{r['id']}"
    return {"assets": rows}


@router.get(
    "/assets/{asset_id}",
    summary="Download a generated or uploaded asset",
    description=(
        "Download the binary asset file. Note for external AI callers: once you have "
        "downloaded and saved this file on your side, call DELETE /api/assets/{asset_id} "
        "to delete the temporary copy on the gemini-kit server."
    ),
)
async def get_asset(asset_id: str):
    row = await crud.get_asset(asset_id)
    if not row or not row.get("local_path"):
        raise HTTPException(status_code=404, detail="Asset not found")
    path = Path(row["local_path"])
    if not path.exists():
        raise HTTPException(status_code=404, detail="Asset file missing on disk")
    return FileResponse(path, media_type=row.get("mime_type") or "application/octet-stream")


@router.delete(
    "/assets/{asset_id}",
    summary="Delete a staged asset file after download",
    description=(
        "Delete an asset file from gemini-kit disk (output/assets/) and SQLite. "
        "External AI systems should call this immediately after downloading the asset."
    ),
)
async def delete_asset(asset_id: str) -> dict[str, Any]:
    res = await get_asset_store().delete_asset(asset_id)
    if not res:
        raise HTTPException(status_code=404, detail="Asset not found")
    return res


@router.post(
    "/assets/delete-batch",
    summary="Delete multiple staged asset files after download",
    description="Batch cleanup endpoint for external AI systems to remove multiple downloaded assets at once.",
)
async def delete_assets_batch(body: DeleteAssetsBatchRequest) -> dict[str, Any]:
    store = get_asset_store()
    deleted: list[str] = []
    not_found: list[str] = []
    for aid in body.asset_ids:
        res = await store.delete_asset(aid)
        if res:
            deleted.append(aid)
        else:
            not_found.append(aid)
    return {"ok": True, "deleted": deleted, "not_found": not_found}


@router.get("/threads")
async def list_threads(status: str = "ACTIVE", limit: int = 50) -> dict[str, Any]:
    return {"threads": await crud.list_threads(status=status, limit=limit)}


@router.get("/threads/{thread_id}")
async def get_thread(thread_id: str) -> dict[str, Any]:
    thread = await crud.get_thread(thread_id)
    if not thread:
        raise HTTPException(status_code=404, detail="Thread not found")
    messages = await crud.list_messages(thread_id)
    return {"thread": thread, "messages": messages}


@router.delete("/threads/{thread_id}")
async def delete_thread(
    thread_id: str,
    delete_remote: bool = Query(default=True),
) -> dict[str, Any]:
    return await get_thread_manager().delete_thread(
        get_bridge_client(),
        thread_id,
        delete_remote=delete_remote,
    )
