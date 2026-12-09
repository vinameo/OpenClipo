"""WebSocket & HTTP-callback bridge between Flow server and OpenClipo Flow Chrome sub-extension."""
from __future__ import annotations

import asyncio
import json
import secrets
import time
import uuid
from dataclasses import dataclass
from typing import Any

import websockets

from ai_media_kit.flow.db import FlowDb, utc_now_iso


@dataclass
class ConnectedFlowClient:
    conn_id: str
    profile_id: str
    extension_version: str | None
    sub_extension: str | None
    connected_at: str
    send_fn: Any  # async callable(str) -> None


class FlowBridge:
    def __init__(self, db: FlowDb, max_concurrent: int = 1, min_interval_ms: int = 3000) -> None:
        self.db = db
        self.callback_secret = secrets.token_hex(32)
        self.max_concurrent = max(1, max_concurrent)
        self.min_interval_ms = max(0, min_interval_ms)
        self._sem = asyncio.Semaphore(self.max_concurrent)
        self._clients: dict[str, ConnectedFlowClient] = {}
        self._pending: dict[str, asyncio.Future[dict[str, Any]]] = {}
        self._waiting = 0
        self._active = 0
        self._total_enqueued = 0
        self._total_completed = 0
        self._last_finished_at: float | None = None

    def queue_status(self) -> dict[str, Any]:
        return {
            "max_concurrent": self.max_concurrent,
            "min_interval_ms": self.min_interval_ms,
            "active": self._active,
            "waiting": self._waiting,
            "total_enqueued": self._total_enqueued,
            "total_completed": self._total_completed,
        }

    def verify_callback_secret(self, candidate: str | None) -> bool:
        return bool(candidate) and secrets.compare_digest(candidate, self.callback_secret)

    def is_connected(self) -> bool:
        return len(self._clients) > 0

    def list_profiles(self) -> list[dict[str, Any]]:
        return [
            {
                "profile_id": c.profile_id,
                "extension_version": c.extension_version,
                "sub_extension": c.sub_extension,
                "connected_at": c.connected_at,
            }
            for c in self._clients.values()
        ]

    def register_client(self, client: ConnectedFlowClient) -> None:
        self._clients[client.conn_id] = client

    def unregister_client(self, conn_id: str) -> None:
        self._clients.pop(conn_id, None)

    def resolve_callback(self, payload: dict[str, Any]) -> bool:
        req_id = payload.get("id")
        if not isinstance(req_id, str) or not req_id:
            return False
        fut = self._pending.pop(req_id, None)
        if fut is not None and not fut.done():
            fut.set_result(payload)
            return True
        return False

    async def call_rpc(
        self,
        method: str,
        params: dict[str, Any],
        serialize_turn: bool = True,
        timeout_s: float = 60.0,
    ) -> dict[str, Any]:
        if serialize_turn:
            self._waiting += 1
            self._total_enqueued += 1
            await self._sem.acquire()
            self._waiting -= 1
            self._active += 1
            try:
                if self.min_interval_ms > 0 and self._last_finished_at is not None:
                    elapsed = time.monotonic() - self._last_finished_at
                    needed = (self.min_interval_ms / 1000.0) - elapsed
                    if needed > 0:
                        await asyncio.sleep(needed)
                return await self._dispatch_rpc(method, params, timeout_s)
            finally:
                self._active -= 1
                self._total_completed += 1
                self._last_finished_at = time.monotonic()
                self._sem.release()
        return await self._dispatch_rpc(method, params, timeout_s)

    async def _dispatch_rpc(self, method: str, params: dict[str, Any], timeout_s: float) -> dict[str, Any]:
        client = next(iter(self._clients.values()), None)
        if client is None:
            raise RuntimeError("Flow extension not connected")

        req_id = str(uuid.uuid4())
        loop = asyncio.get_running_loop()
        fut: asyncio.Future[dict[str, Any]] = loop.create_future()
        self._pending[req_id] = fut

        msg = json.dumps({"id": req_id, "sub": "flow", "method": method, "params": params})
        try:
            await client.send_fn(msg)
        except Exception as exc:
            self._pending.pop(req_id, None)
            raise RuntimeError("Flow extension WebSocket closed") from exc

        try:
            return await asyncio.wait_for(fut, timeout=timeout_s)
        except asyncio.TimeoutError as exc:
            self._pending.pop(req_id, None)
            raise RuntimeError(f"Flow RPC '{method}' timed out after {timeout_s:.0f}s") from exc

    async def handle_ws(self, websocket: Any) -> None:
        conn_id = str(uuid.uuid4())
        send_lock = asyncio.Lock()

        async def _send(raw: str) -> None:
            async with send_lock:
                await websocket.send(raw)

        await _send(json.dumps({"type": "callback_secret", "secret": self.callback_secret}))
        client = ConnectedFlowClient(
            conn_id=conn_id,
            profile_id=f"flow-{conn_id[:8]}",
            extension_version=None,
            sub_extension="flow",
            connected_at=utc_now_iso(),
            send_fn=_send,
        )
        self.register_client(client)

        try:
            async for raw in websocket:
                if not isinstance(raw, str):
                    continue
                try:
                    data = json.loads(raw)
                except json.JSONDecodeError:
                    continue
                if not isinstance(data, dict):
                    continue
                mtype = data.get("type", "")
                if mtype == "ping":
                    await _send(json.dumps({"type": "pong"}))
                elif mtype == "extension_ready":
                    pid = str(data.get("profileId") or "").strip() or client.profile_id
                    client.profile_id = pid
                    client.extension_version = data.get("extensionVersion")
                    client.sub_extension = data.get("subExtension") or "flow"
                    client.connected_at = utc_now_iso()
                elif mtype == "media_urls_refresh":
                    urls = data.get("urls")
                    if isinstance(urls, list):
                        for item in urls:
                            if isinstance(item, dict):
                                mid = item.get("mediaId")
                                mkind = item.get("mediaType") or "video"
                                murl = item.get("url")
                                if mid and murl:
                                    self.db.upsert_media(str(mid), str(mkind), str(murl), None)
                elif "id" in data:
                    self.resolve_callback(data)
        except websockets.ConnectionClosed:
            pass
        finally:
            self.unregister_client(conn_id)
