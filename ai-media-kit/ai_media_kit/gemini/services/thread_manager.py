"""ThreadManager — manages ephemeral (use-and-delete) vs persistent threads."""
from __future__ import annotations

import logging
from typing import Any, Optional

from fastapi import HTTPException

from ai_media_kit.gemini.config import AUTO_DELETE_EPHEMERAL, DEFAULT_THREAD_MODE
from ai_media_kit.gemini.db import crud
from ai_media_kit.gemini.protocol import bard_codec as bc
from ai_media_kit.gemini.services.bridge_client import BridgeClient

logger = logging.getLogger(__name__)


class ThreadManager:
    """Handles lifecycle and sticky-profile routing for conversation threads."""

    async def prepare_thread(
        self,
        *,
        thread_mode: Optional[str] = None,
        thread_id: Optional[str] = None,
        model: str = "hydrogen",
        thinking_level: str = "medium",
        aspect_ratio: str = "16:9",
        title: Optional[str] = None,
    ) -> dict[str, Any]:
        """Resolve an existing persistent thread or create a new local thread row."""
        if thread_id:
            existing = await crud.get_thread(thread_id)
            if not existing:
                raise HTTPException(status_code=404, detail=f"Thread {thread_id} not found")
            if existing["status"] == "DELETED":
                raise HTTPException(status_code=409, detail=f"Thread {thread_id} was already deleted")
            return existing

        mode = (thread_mode or DEFAULT_THREAD_MODE).strip().lower()
        if mode not in ("ephemeral", "persistent"):
            raise HTTPException(status_code=400, detail="thread_mode must be 'ephemeral' or 'persistent'")

        return await crud.create_thread(
            profile_id=None,
            mode=mode,
            model=model,
            thinking_level=thinking_level,
            aspect_ratio=aspect_ratio,
            title=title,
        )

    async def bind_remote_state(
        self,
        thread_id: str,
        *,
        profile_id: Optional[str],
        gem_conversation_id: Optional[str],
        response_id: Optional[str] = None,
        choice_id: Optional[str] = None,
    ) -> Optional[dict[str, Any]]:
        """Persist profile ownership and remote Gemini conversation IDs."""
        if profile_id:
            await crud.upsert_profile(profile_id)
        updates: dict[str, Any] = {}
        if profile_id:
            updates["profile_id"] = profile_id
        if gem_conversation_id:
            updates["gem_conversation_id"] = bc.normalize_conversation_id(gem_conversation_id)
        if response_id:
            updates["last_response_id"] = response_id
        if choice_id:
            updates["last_choice_id"] = choice_id
        return await crud.update_thread(thread_id, **updates)

    async def delete_remote_conversation(
        self,
        client: BridgeClient,
        *,
        gem_conversation_id: str,
        profile_id: Optional[str] = None,
    ) -> bool:
        """Delete a conversation on gemini.google.com via `GzXR5e`."""
        try:
            freq = bc.delete_conversation_request(gem_conversation_id)
            res = await client.batch_rpc(
                bc.RPC_DELETE_CONVERSATION,
                freq,
                pinned_profile_id=profile_id,
                timeout=20.0,
            )
            if res.get("error"):
                logger.warning("Remote delete %s failed: %s", gem_conversation_id, res["error"])
                return False
            logger.info("Deleted remote Gemini conversation %s", gem_conversation_id)
            return True
        except Exception as exc:
            logger.warning("Remote delete %s exception: %s", gem_conversation_id, exc)
            return False

    async def finalize_ephemeral_if_needed(
        self,
        client: BridgeClient,
        thread_id: str,
    ) -> bool:
        """Delete remote chat for ephemeral threads AFTER assets have been saved locally."""
        if not AUTO_DELETE_EPHEMERAL:
            return False
        thread = await crud.get_thread(thread_id)
        if not thread or thread.get("mode") != "ephemeral":
            return False
        cid = thread.get("gem_conversation_id")
        if not cid:
            await crud.update_thread(thread_id, status="DELETED")
            return False
        deleted = await self.delete_remote_conversation(
            client,
            gem_conversation_id=cid,
            profile_id=thread.get("profile_id"),
        )
        if deleted:
            await crud.update_thread(thread_id, status="DELETED")
        return deleted

    async def delete_thread(
        self,
        client: BridgeClient,
        thread_id: str,
        *,
        delete_remote: bool = True,
    ) -> dict[str, Any]:
        thread = await crud.get_thread(thread_id)
        if not thread:
            raise HTTPException(status_code=404, detail="Thread not found")
        remote_deleted = False
        if delete_remote and thread.get("gem_conversation_id"):
            remote_deleted = await self.delete_remote_conversation(
                client,
                gem_conversation_id=thread["gem_conversation_id"],
                profile_id=thread.get("profile_id"),
            )
        await crud.update_thread(thread_id, status="DELETED")
        return {"id": thread_id, "status": "DELETED", "remote_deleted": remote_deleted}


_thread_manager: ThreadManager | None = None


def get_thread_manager() -> ThreadManager:
    global _thread_manager
    if _thread_manager is None:
        _thread_manager = ThreadManager()
    return _thread_manager
