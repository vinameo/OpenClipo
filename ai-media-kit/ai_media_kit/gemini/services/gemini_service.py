"""GeminiService — orchestrates chat & Create Image turns across Bridge + DB + AssetStore."""
from __future__ import annotations

import asyncio
import base64
import json
import logging
from pathlib import Path
from typing import Any, AsyncIterator, Optional

from fastapi import HTTPException

from ai_media_kit.gemini.db import crud
from ai_media_kit.gemini.protocol import bard_codec as bc
from ai_media_kit.gemini.services.asset_store import enrich_asset_metadata, get_asset_store, image_dimensions
from ai_media_kit.gemini.services.attachments import enforce_attachment_limits
from ai_media_kit.gemini.services.bridge_client import get_bridge_client
from ai_media_kit.gemini.services.image_verify import ImageComparisonResult, compare_images
from ai_media_kit.gemini.services.thread_manager import get_thread_manager

logger = logging.getLogger(__name__)


class GeminiService:
    """High-level service for Chat and Create Image turns on gemini.google.com."""

    async def _load_attachments(self, asset_ids: list[str] | None) -> list[dict[str, str]]:
        clean_ids = [aid for aid in (asset_ids or []) if aid]
        if not clean_ids:
            return []
        enforce_attachment_limits(len(clean_ids), 0)

        resolved_paths: list[tuple[str, Path, str]] = []
        total_bytes = 0
        for aid in clean_ids:
            row = await crud.get_asset(aid)
            if not row or not row.get("local_path"):
                raise HTTPException(status_code=404, detail=f"Attachment asset {aid} not found")
            path = Path(row["local_path"])
            if not path.exists():
                raise HTTPException(status_code=404, detail=f"Attachment file missing for {aid}")
            mime = str(row.get("mime_type") or "image/png").split(";")[0].strip().lower()
            if not mime.startswith("image/"):
                raise HTTPException(
                    status_code=400,
                    detail=f"Asset {aid} has unsupported media type '{mime}'; only image files allowed",
                )
            total_bytes += path.stat().st_size
            enforce_attachment_limits(len(clean_ids), total_bytes)
            resolved_paths.append((aid, path, row.get("mime_type") or "image/png"))

        return [
            {
                "assetId": aid,
                "filename": path.name,
                "mimeType": mime_type,
                "base64": base64.b64encode(path.read_bytes()).decode("ascii"),
            }
            for aid, path, mime_type in resolved_paths
        ]

    @staticmethod
    def _turn_to_reconciled(t: bc.ConversationTurn) -> dict[str, Any]:
        return {
            "conversation_id": t.conversation_id,
            "response_id": t.response_id,
            "choice_id": t.choice_id,
            "text": t.text,
            "remote_image_urls": t.image_urls,
            "revised_prompts": t.revised_prompts,
            "upsample_targets": t.upsample_targets,
        }

    async def _reconcile_turn(
        self,
        *,
        profile_id: Optional[str],
        gem_conversation_id: Optional[str],
        prompt: str,
    ) -> dict[str, Any]:
        """Use captured MaZiqc / hNvQHb batchexecute RPCs to fetch clean metadata & text."""
        client = get_bridge_client()
        cid = gem_conversation_id
        if not cid:
            try:
                res = await client.batch_rpc(
                    bc.RPC_LIST_CONVERSATIONS,
                    bc.list_conversations_request(limit=10),
                    pinned_profile_id=profile_id,
                    timeout=15.0,
                )
                if not res.get("error") and res.get("data"):
                    payload = bc.first_payload(res["data"], bc.RPC_LIST_CONVERSATIONS)
                    convs = bc.parse_conversations(payload)
                    if convs:
                        cid = convs[0].conversation_id
            except Exception as exc:
                logger.debug("MaZiqc lookup skipped: %s", exc)

        if not cid:
            return {}

        try:
            res = await client.batch_rpc(
                bc.RPC_GET_CONVERSATION,
                bc.get_conversation_request(cid, limit=10),
                pinned_profile_id=profile_id,
                timeout=20.0,
            )
            if res.get("error"):
                logger.info("hNvQHb reconcile cid=%s error=%s", cid, res.get("error"))
            elif res.get("data"):
                payload = bc.first_payload(res["data"], bc.RPC_GET_CONVERSATION)
                turns = bc.parse_conversation_turns(payload)
                # Prefer the turn matching our prompt, else the newest turn
                chosen: Optional[bc.ConversationTurn] = None
                for t in reversed(turns):
                    if t.prompt and prompt.strip() in t.prompt:
                        chosen = t
                        break
                if chosen is None and turns:
                    chosen = turns[-1]
                if chosen is not None:
                    logger.info(
                        "hNvQHb reconcile cid=%s turns=%d chosen_resp=%s upsample_targets=%d",
                        cid,
                        len(turns),
                        chosen.response_id,
                        len(chosen.upsample_targets),
                    )
                    return self._turn_to_reconciled(chosen)
                logger.info("hNvQHb reconcile cid=%s turns=0", cid)
        except Exception as exc:
            logger.info("hNvQHb reconcile skipped cid=%s: %s", cid, exc)

        return {"conversation_id": bc.normalize_conversation_id(cid)}

    async def _fetch_upscale_turns(
        self,
        *,
        cid: str,
        profile_id: Optional[str],
    ) -> list[bc.ConversationTurn]:
        """Fetch conversation turns via hNvQHb with short retry for post-turn 1167 indexing delay."""
        client = get_bridge_client()
        delays = (0.0, 0.8, 1.0, 1.2, 1.5)
        last_error: Optional[str] = None
        for delay_s in delays:
            if delay_s:
                await asyncio.sleep(delay_s)
            conv_res = await client.batch_rpc(
                bc.RPC_GET_CONVERSATION,
                bc.get_conversation_request(cid, limit=10),
                pinned_profile_id=profile_id,
                timeout=20.0,
            )
            if conv_res.get("error"):
                last_error = str(conv_res["error"])
                continue
            try:
                conv_payload = bc.first_payload(conv_res.get("data") or "", bc.RPC_GET_CONVERSATION)
                turns = bc.parse_conversation_turns(conv_payload)
                if turns:
                    return turns
                last_error = "No turns found in conversation"
            except bc.BardRpcError as exc:
                last_error = str(exc)
                logger.info("hNvQHb upscale lookup retry cid=%s: %s", cid, last_error)
        if last_error == "No turns found in conversation":
            raise HTTPException(status_code=404, detail=last_error)
        raise HTTPException(status_code=502, detail=last_error or "hNvQHb failed")

    async def fetch_upsampled_image(
        self,
        *,
        target: bc.ImageUpsampleTarget,
        profile_id: Optional[str] = None,
        suffix: str = "=s0-d-I",
        force_rpc: bool = False,
    ) -> dict[str, Any]:
        """Run `c8o8Fe` (or reuse cached upsampled URL) and download full-res 2K image bytes."""
        client = get_bridge_client()
        raw_url = target.upsampled_url if (not force_rpc and target.upsampled_url) else None
        rpc_called = False
        if not raw_url:
            bare_cid = bc.bare_conversation_id(target.conversation_id)
            up_res = await client.batch_rpc(
                bc.RPC_UPSAMPLE_IMAGE,
                bc.upsample_image_request(target),
                source_path=f"/app/{bare_cid}",
                pinned_profile_id=profile_id,
                timeout=60.0,
            )
            if up_res.get("error"):
                raise HTTPException(status_code=502, detail=up_res["error"])
            up_payload = bc.first_payload(up_res.get("data") or "", bc.RPC_UPSAMPLE_IMAGE)
            raw_url = bc.parse_upsample_image_url(up_payload)
            rpc_called = True
            if not raw_url:
                raise HTTPException(status_code=502, detail="c8o8Fe did not return an upsampled image URL")

        target_url = bc.upgrade_lh3_url(raw_url, suffix=suffix)
        media_res = await client.fetch_media(target_url, pinned_profile_id=profile_id)
        if media_res.get("error"):
            raise HTTPException(status_code=502, detail=media_res["error"])

        data = media_res.get("data") or {}
        b64 = data.get("base64")
        if not b64:
            raise HTTPException(status_code=502, detail="No image payload returned")

        raw = base64.b64decode(b64)
        mime = str(data.get("mimeType") or "image/png").split(";")[0].strip()
        width, height = image_dimensions(raw)
        if not raw or not width or not height:
            raise HTTPException(status_code=502, detail="Upsampled download returned invalid image bytes")

        return {
            "bytes": raw,
            "mime_type": mime,
            "requested_url": target_url,
            "width": width,
            "height": height,
            "rpc_called": rpc_called,
            "conversation_id": target.conversation_id,
            "image_id": target.image_id,
        }

    async def _fetch_normal_image_bytes(
        self,
        url: Optional[str],
        *,
        profile_id: Optional[str] = None,
    ) -> Optional[tuple[bytes, str]]:
        """Download a normal/watermarked Gemini image URL for verification or fallback."""
        if not url:
            return None
        try:
            media_res = await get_bridge_client().fetch_media(url, pinned_profile_id=profile_id)
            if media_res.get("error"):
                logger.debug("Normal image reference fetch failed for %s: %s", url, media_res["error"])
                return None
            data = media_res.get("data") or {}
            b64 = data.get("base64")
            if not b64:
                return None
            raw = base64.b64decode(b64)
            width, height = image_dimensions(raw)
            if not raw or not width or not height:
                return None
            mime = str(data.get("mimeType") or "image/png").split(";")[0].strip()
            return raw, mime
        except Exception as exc:
            logger.debug("Normal image reference fetch raised for %s: %s", url, exc)
            return None

    async def _resolve_local_upscale_reference(
        self,
        *,
        thread_id: Optional[str],
        turn: bc.ConversationTurn,
        turn_index: int,
        image_index: int,
    ) -> Optional[tuple[dict[str, Any], bytes]]:
        """Locate an existing local generated_image asset for the target turn to verify 2K against."""
        if not thread_id:
            return None
        messages = await crud.list_messages(thread_id)
        assistant_msgs = [m for m in messages if m.get("role") == "assistant"]
        matched_msg: Optional[dict[str, Any]] = None
        if turn.response_id:
            for msg in assistant_msgs:
                raw_meta = msg.get("raw_metadata")
                if not raw_meta:
                    continue
                try:
                    meta = json.loads(raw_meta) if isinstance(raw_meta, str) else raw_meta
                except json.JSONDecodeError:
                    continue
                if isinstance(meta, dict) and meta.get("response_id") == turn.response_id:
                    matched_msg = msg
                    break

        msgs_with_assets: list[tuple[dict[str, Any], list[dict[str, Any]]]] = []
        if matched_msg is not None:
            msg_assets = await crud.list_assets_for_message(matched_msg["id"], kind="generated_image")
            if msg_assets:
                msgs_with_assets.append((matched_msg, msg_assets))
        else:
            for msg in assistant_msgs:
                msg_assets = await crud.list_assets_for_message(msg["id"], kind="generated_image")
                if msg_assets:
                    msgs_with_assets.append((msg, msg_assets))

        if not msgs_with_assets:
            return None
        try:
            _, target_assets = msgs_with_assets[0] if matched_msg is not None else msgs_with_assets[turn_index]
        except IndexError:
            _, target_assets = msgs_with_assets[-1]
        if not (0 <= image_index < len(target_assets)):
            return None
        asset_row = target_assets[image_index]
        local_path = asset_row.get("local_path")
        if not local_path:
            return None
        path = Path(local_path)
        if not path.exists():
            return None
        return asset_row, path.read_bytes()

    @staticmethod
    def _verify_2k_against_normal(
        *,
        upscaled_bytes: bytes,
        normal_bytes: Optional[bytes],
        context: str,
    ) -> tuple[bool, Optional[ImageComparisonResult]]:
        """Verify downloaded 2K image matches normal/displayed image; log and reject mismatches."""
        if normal_bytes is None:
            return True, None
        cmp = compare_images(normal_bytes, upscaled_bytes)
        if not cmp.matched:
            logger.warning(
                "2K verification mismatch (%s): reason=%s dhash=%s mae=%s ncc=%s ref=%s cand=%s; discarding 2K and falling back to normal image",
                context,
                cmp.reason,
                cmp.dhash_distance,
                cmp.mae,
                cmp.ncc,
                cmp.ref_size,
                cmp.cand_size,
            )
        return cmp.matched, cmp

    async def upscale_image(
        self,
        *,
        thread_id: Optional[str] = None,
        conversation_id: Optional[str] = None,
        turn_index: int = -1,
        image_index: int = 0,
        profile_id: Optional[str] = None,
        image_quality: Optional[str] = "2k",
        suffix: Optional[str] = None,
        force_rpc: bool = False,
        filename: Optional[str] = None,
    ) -> dict[str, Any]:
        """Upscale/export an existing generated image on a Gemini conversation at 2K resolution."""
        cid = conversation_id
        resolved_profile_id = profile_id
        if thread_id:
            thread = await crud.get_thread(thread_id)
            if not thread:
                raise HTTPException(status_code=404, detail="Thread not found")
            cid = cid or thread.get("gem_conversation_id")
            resolved_profile_id = resolved_profile_id or thread.get("profile_id")
        if not cid:
            raise HTTPException(status_code=400, detail="Provide thread_id with remote conversation or conversation_id")

        quality_info = bc.resolve_image_quality(image_quality)
        resolved_suffix = suffix or quality_info.get("download_suffix") or "=s0-d-I"

        turns = await self._fetch_upscale_turns(cid=cid, profile_id=resolved_profile_id)
        if not turns:
            raise HTTPException(status_code=404, detail="No turns found in conversation")
        try:
            turn = turns[turn_index]
        except IndexError as exc:
            raise HTTPException(status_code=404, detail=f"turn_index {turn_index} out of range") from exc
        if not turn.upsample_targets:
            raise HTTPException(status_code=404, detail="No upsample-eligible generated image found in turn")
        try:
            target = turn.upsample_targets[image_index]
        except IndexError as exc:
            raise HTTPException(status_code=404, detail=f"image_index {image_index} out of range") from exc

        local_ref = await self._resolve_local_upscale_reference(
            thread_id=thread_id,
            turn=turn,
            turn_index=turn_index,
            image_index=image_index,
        )
        ref_asset: Optional[dict[str, Any]] = local_ref[0] if local_ref else None
        ref_bytes: Optional[bytes] = local_ref[1] if local_ref else None
        ref_mime = (ref_asset or {}).get("mime_type") or "image/png"
        normal_url = target.watermarked_url or (
            turn.image_urls[image_index] if image_index < len(turn.image_urls) else None
        )

        dl = await self.fetch_upsampled_image(
            target=target,
            profile_id=resolved_profile_id,
            suffix=resolved_suffix,
            force_rpc=force_rpc,
        )

        if ref_bytes is None and quality_info.get("uses_upsample_rpc") and normal_url and normal_url != dl["requested_url"]:
            fetched_ref = await self._fetch_normal_image_bytes(normal_url, profile_id=resolved_profile_id)
            if fetched_ref is not None:
                ref_bytes, ref_mime = fetched_ref

        matched, cmp = self._verify_2k_against_normal(
            upscaled_bytes=dl["bytes"],
            normal_bytes=ref_bytes,
            context=f"upscale cid={dl['conversation_id']} idx={image_index}",
        )
        store = get_asset_store()
        if not matched and ref_bytes is not None:
            fallback_reason = f"2k_mismatch:{cmp.reason}" if cmp else "2k_mismatch"
            if ref_asset is not None:
                saved = enrich_asset_metadata(ref_asset, ref_bytes)
            else:
                saved = await store.save_bytes(
                    ref_bytes,
                    kind="generated_image",
                    mime_type=ref_mime,
                    thread_id=thread_id,
                    remote_url=normal_url,
                    filename=filename,
                )
            out = {
                "ok": True,
                "rpc_called": dl["rpc_called"],
                "conversation_id": dl["conversation_id"],
                "image_id": dl["image_id"],
                "requested_url": dl["requested_url"],
                "image_quality": "1k",
                "requested_image_quality": quality_info["key"],
                "fallback_to_normal": True,
                "fallback_reason": fallback_reason,
                **saved,
            }
            if cmp is not None:
                out["verification"] = cmp.to_dict()
            return out

        saved = await store.save_bytes(
            dl["bytes"],
            kind="generated_image",
            mime_type=dl["mime_type"],
            thread_id=thread_id,
            remote_url=dl["requested_url"],
            filename=filename,
        )
        out = {
            "ok": True,
            "rpc_called": dl["rpc_called"],
            "conversation_id": dl["conversation_id"],
            "image_id": dl["image_id"],
            "requested_url": dl["requested_url"],
            "image_quality": quality_info["key"],
            "requested_image_quality": quality_info["key"],
            "fallback_to_normal": False,
            **saved,
        }
        if cmp is not None and not cmp.skipped:
            out["verification"] = cmp.to_dict()
        return out

    async def stream_turn(
        self,
        *,
        prompt: str,
        thread_mode: Optional[str] = None,
        thread_id: Optional[str] = None,
        model: Optional[str] = None,
        thinking_level: Optional[str] = None,
        create_image: bool = False,
        aspect_ratio: Optional[str] = None,
        image_quality: Optional[str] = None,
        attachment_asset_ids: Optional[list[str]] = None,
    ) -> AsyncIterator[dict[str, Any]]:
        """Execute a turn and yield incremental delta events followed by a final result event."""
        model_info = bc.resolve_model(model)
        thinking_info = bc.resolve_thinking_level(thinking_level)
        ratio = bc.resolve_aspect_ratio(aspect_ratio)
        quality_info = bc.resolve_image_quality(image_quality)

        tm = get_thread_manager()
        thread = await tm.prepare_thread(
            thread_mode=thread_mode,
            thread_id=thread_id,
            model=model_info["key"],
            thinking_level=thinking_info["key"],
            aspect_ratio=ratio,
            title=prompt[:80],
        )
        tid = thread["id"]
        pinned_profile_id = thread.get("profile_id")
        existing_cid = thread.get("gem_conversation_id")

        attachments = await self._load_attachments(attachment_asset_ids)
        await crud.add_message(
            thread_id=tid,
            role="user",
            content=prompt,
            model=model_info["key"],
            attachments=attachment_asset_ids,
        )

        client = get_bridge_client()
        params = {
            "prompt": prompt,
            "conversationId": bc.bare_conversation_id(existing_cid) if existing_cid else None,
            "modelKey": model_info["key"],
            "modelLabels": model_info.get("ui_labels") or [model_info["display_name"]],
            "thinkingKey": thinking_info["key"],
            "thinkingLabels": thinking_info.get("ui_labels") or [thinking_info["display_name"]],
            "createImage": bool(create_image),
            "aspectRatio": ratio,
            "attachments": attachments,
        }

        rate_kind = "image" if create_image else "chat"
        final_data: dict[str, Any] = {}
        streamed_text = ""
        used_profile_id = pinned_profile_id

        async for item in client.stream_command(
            params,
            method="run_turn",
            timeout_per_chunk=180.0 if create_image else 120.0,
            pinned_profile_id=pinned_profile_id,
            rate_kind=rate_kind,
            model=model_info["key"],
        ):
            if item.get("profile_id"):
                used_profile_id = item["profile_id"]
            if item.get("error"):
                status = item.get("status") or 502
                logger.error(
                    "Gemini turn failed (status=%s, thread=%s, profile=%s, code=%s): %s",
                    status,
                    tid,
                    used_profile_id,
                    item.get("error_code"),
                    item["error"],
                )
                yield {
                    "event": "error",
                    "status": status,
                    "error_code": item.get("error_code"),
                    "stop_recommended": bool(item.get("stop_recommended")),
                    "profiles_checked": item.get("profiles_checked"),
                    "model": item.get("model") or model_info["key"],
                    "error": item["error"],
                    "thread_id": tid,
                }
                return
            if "chunk" in item:
                delta = str(item["chunk"] or "")
                if delta:
                    streamed_text += delta
                    yield {"event": "delta", "delta": delta, "thread_id": tid}
                continue
            if item.get("done"):
                final_data = item.get("data") or {}

        raw_cid = final_data.get("conversationId") or existing_cid
        reconciled = await self._reconcile_turn(
            profile_id=used_profile_id,
            gem_conversation_id=raw_cid,
            prompt=prompt,
        )
        final_images = final_data.get("images") or []
        if (
            create_image
            and quality_info.get("uses_upsample_rpc")
            and final_images
            and not reconciled.get("upsample_targets")
            and raw_cid
        ):
            # Poll hNvQHb briefly because image metadata often finishes indexing ~1-3s after DOM render
            for delay_s in (0.8, 1.0, 1.2, 1.5):
                await asyncio.sleep(delay_s)
                reconciled = await self._reconcile_turn(
                    profile_id=used_profile_id,
                    gem_conversation_id=raw_cid,
                    prompt=prompt,
                )
                if reconciled.get("upsample_targets"):
                    break
        final_cid = reconciled.get("conversation_id") or (
            bc.normalize_conversation_id(raw_cid) if raw_cid else None
        )
        final_text = final_data.get("text") or streamed_text or reconciled.get("text") or ""
        thoughts = final_data.get("thoughts") or None

        await tm.bind_remote_state(
            tid,
            profile_id=used_profile_id,
            gem_conversation_id=final_cid,
            response_id=reconciled.get("response_id"),
            choice_id=reconciled.get("choice_id"),
        )

        msg = await crud.add_message(
            thread_id=tid,
            role="assistant",
            content=final_text,
            thoughts=thoughts,
            model=model_info["key"],
            raw_metadata={
                "gem_conversation_id": final_cid,
                "response_id": reconciled.get("response_id"),
                "choice_id": reconciled.get("choice_id"),
                "revised_prompts": reconciled.get("revised_prompts", []),
            },
        )

        # Save all extracted images locally BEFORE any ephemeral remote deletion!
        store = get_asset_store()
        saved_assets: list[dict[str, Any]] = []
        fallback_reasons: list[str] = []
        remote_urls = reconciled.get("remote_image_urls") or []
        upsample_targets = reconciled.get("upsample_targets") or []
        total_images = max(
            len(final_images),
            len(upsample_targets) if (create_image and quality_info.get("uses_upsample_rpc")) else 0,
        )
        for idx in range(total_images):
            img_item = final_images[idx] if idx < len(final_images) else {}
            normal_b64 = img_item.get("base64")
            normal_bytes: Optional[bytes] = base64.b64decode(normal_b64) if normal_b64 else None
            normal_mime = img_item.get("mimeType") or "image/png"
            normal_url = remote_urls[idx] if idx < len(remote_urls) else img_item.get("src")

            saved: Optional[dict[str, Any]] = None
            item_fallback_reason: Optional[str] = None
            item_cmp: Optional[ImageComparisonResult] = None

            if create_image and quality_info.get("uses_upsample_rpc") and idx < len(upsample_targets):
                target = upsample_targets[idx]
                try:
                    dl = await self.fetch_upsampled_image(
                        target=target,
                        profile_id=used_profile_id,
                        suffix=quality_info.get("download_suffix") or "=s0-d-I",
                    )
                    if normal_bytes is None:
                        ref_url = target.watermarked_url or (remote_urls[idx] if idx < len(remote_urls) else None)
                        if ref_url and ref_url != dl["requested_url"]:
                            fetched_ref = await self._fetch_normal_image_bytes(ref_url, profile_id=used_profile_id)
                            if fetched_ref is not None:
                                normal_bytes, normal_mime = fetched_ref
                                normal_url = ref_url

                    matched, item_cmp = self._verify_2k_against_normal(
                        upscaled_bytes=dl["bytes"],
                        normal_bytes=normal_bytes,
                        context=f"turn tid={tid} idx={idx}",
                    )
                    if matched:
                        saved = await store.save_bytes(
                            dl["bytes"],
                            kind="generated_image",
                            mime_type=dl["mime_type"],
                            thread_id=tid,
                            message_id=msg["id"],
                            remote_url=dl["requested_url"],
                        )
                        saved["image_quality"] = quality_info["key"]
                        if item_cmp is not None and not item_cmp.skipped:
                            saved["verification"] = item_cmp.to_dict()
                    else:
                        item_fallback_reason = f"2k_mismatch:{item_cmp.reason}" if item_cmp else "2k_mismatch"
                except Exception as exc:
                    item_fallback_reason = "2k_export_failed"
                    logger.warning("2K c8o8Fe export failed for image %d; falling back to canvas capture: %s", idx, exc)

            if saved is None:
                if normal_bytes is None:
                    ref_url = (
                        upsample_targets[idx].watermarked_url
                        if idx < len(upsample_targets) and upsample_targets[idx].watermarked_url
                        else (remote_urls[idx] if idx < len(remote_urls) else None)
                    )
                    fetched_ref = await self._fetch_normal_image_bytes(ref_url, profile_id=used_profile_id)
                    if fetched_ref is not None:
                        normal_bytes, normal_mime = fetched_ref
                        normal_url = ref_url
                if normal_bytes is None:
                    continue
                saved = await store.save_bytes(
                    normal_bytes,
                    kind="generated_image",
                    mime_type=normal_mime,
                    thread_id=tid,
                    message_id=msg["id"],
                    remote_url=normal_url,
                )
                saved["image_quality"] = "1k"
                if item_fallback_reason:
                    saved["fallback_reason"] = item_fallback_reason
                    fallback_reasons.append(item_fallback_reason)
                    if item_cmp is not None:
                        saved["verification"] = item_cmp.to_dict()
            saved_assets.append(saved)

        remote_deleted = await tm.finalize_ephemeral_if_needed(client, tid)

        actual_quality: Optional[str] = None
        if create_image:
            if saved_assets and all(a.get("image_quality") == "1k" for a in saved_assets):
                actual_quality = "1k"
            else:
                actual_quality = quality_info["key"]

        yield {
            "event": "done",
            "thread_id": tid,
            "thread_mode": thread["mode"],
            "remote_deleted": remote_deleted,
            "profile_id": used_profile_id,
            "gem_conversation_id": final_cid,
            "model": model_info["key"],
            "thinking_level": thinking_info["key"],
            "aspect_ratio": ratio if create_image else None,
            "image_quality": actual_quality,
            "requested_image_quality": quality_info["key"] if create_image else None,
            "quality_fallback_reason": fallback_reasons[0] if fallback_reasons else None,
            "text": final_text,
            "thoughts": thoughts,
            "revised_prompts": reconciled.get("revised_prompts", []),
            "assets": saved_assets,
        }

    async def run_turn(self, **kwargs: Any) -> dict[str, Any]:
        """Run a non-streaming turn and return the complete result dict."""
        result: dict[str, Any] = {}
        async for ev in self.stream_turn(**kwargs):
            if ev.get("event") == "error":
                status = int(ev.get("status") or 502)
                if ev.get("stop_recommended") or status == 429:
                    raise HTTPException(
                        status_code=429,
                        detail={
                            "error_code": ev.get("error_code") or "QUOTA_EXHAUSTED",
                            "stop_recommended": True,
                            "model": ev.get("model"),
                            "profiles_checked": ev.get("profiles_checked"),
                            "message": ev["error"],
                        },
                    )
                raise HTTPException(status_code=status, detail=ev["error"])
            if ev.get("event") == "done":
                result = ev
        if not result:
            logger.error("Gemini turn produced no completion event (kwargs=%s)", list(kwargs.keys()))
            raise HTTPException(status_code=502, detail="Turn produced no completion event")
        return result


_service: GeminiService | None = None


def get_gemini_service() -> GeminiService:
    global _service
    if _service is None:
        _service = GeminiService()
    return _service
