"""Gemini Kit — FastAPI (:8888) + Extension WebSocket Server (:9888)."""
from __future__ import annotations

import asyncio
import json
import logging
from contextlib import asynccontextmanager

import websockets
from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from ai_media_kit.gemini.api.bridge import router as bridge_router
from ai_media_kit.gemini.api.gemini import router as gemini_router
from ai_media_kit.gemini.api.jobs import router as jobs_router
from ai_media_kit.gemini.api.openai_compat import router as openai_router
from ai_media_kit.gemini.config import API_HOST, API_PORT, GEMINI_KIT_API_KEY, WS_HOST, WS_PORT
from ai_media_kit.gemini.db.schema import close_db, init_db
from ai_media_kit.gemini.services.bridge_client import get_bridge_client
from ai_media_kit.gemini.services.event_bus import event_bus
from ai_media_kit.gemini.worker.processor import get_worker

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger(__name__)

_PUBLIC_PATHS = {"/health", "/api/ext/callback", "/api/ext/netlog", "/docs", "/openapi.json"}


async def ws_handler(websocket) -> None:
    """Handle one Chrome extension WebSocket connection on :9888."""
    client = get_bridge_client()
    client.set_extension(websocket)

    # Deliver callback_secret immediately on connect; only push capture_mode if explicitly set
    await websocket.send(json.dumps({
        "type": "callback_secret",
        "secret": client.callback_secret,
    }))
    if client.capture_mode_explicit:
        await websocket.send(json.dumps({
            "type": "set_capture_mode",
            "enabled": client.capture_mode,
        }))

    try:
        async for raw in websocket:
            try:
                data = json.loads(raw)
                await client.handle_message(data, websocket)
            except json.JSONDecodeError:
                logger.warning("Invalid JSON from extension")
            except Exception as exc:
                logger.exception("Error handling extension WS message: %s", exc)
    except websockets.ConnectionClosed:
        pass
    finally:
        client.clear_extension(websocket)
        await event_bus.emit("profiles_updated", {"profiles": client.list_profiles()})


async def run_ws_server() -> None:
    """Run WebSocket server for Chrome extension connections."""
    async with websockets.serve(ws_handler, WS_HOST, WS_PORT, max_size=32 * 1024 * 1024):
        logger.info("Extension WebSocket server listening on ws://%s:%d", WS_HOST, WS_PORT)
        await asyncio.Future()


@asynccontextmanager
async def lifespan(app: FastAPI):
    import os
    await init_db()
    ws_enabled = os.environ.get("GEMINI_KIT_ENABLE_WS", "1") == "1"
    worker_enabled = os.environ.get("GEMINI_KIT_ENABLE_WORKER", "1") == "1"
    ws_task = asyncio.create_task(run_ws_server()) if ws_enabled else None
    worker = get_worker()
    worker_task = asyncio.create_task(worker.start()) if worker_enabled else None
    logger.info("Gemini Kit HTTP API starting on http://%s:%d", API_HOST, API_PORT)
    try:
        yield
    finally:
        if worker_task is not None:
            worker.request_shutdown()
            await worker.drain(timeout=10.0)
            worker_task.cancel()
            try:
                await worker_task
            except asyncio.CancelledError:
                pass
        if ws_task is not None:
            ws_task.cancel()
            try:
                await ws_task
            except asyncio.CancelledError:
                pass
        await close_db()
        logger.info("Gemini Kit stopped")


app = FastAPI(
    title="Gemini Kit",
    version="0.1.0",
    description=(
        "Local browser-bridge gateway for gemini.google.com.\n\n"
        "For external AI systems:\n"
        "- Inspect GET /api/capabilities for defaults, thread_mode selection rules, and policies.\n"
        "- Choose thread_mode='ephemeral' for independent calls (auto-deletes remote chat) or "
        "'persistent' for multi-turn/iterative edits.\n"
        "- Assets returned in assets[] are staged temporarily at local_url (/api/assets/{id}). "
        "After downloading an asset, call DELETE /api/assets/{id} (or POST /api/assets/delete-batch) "
        "to remove the staged file from disk.\n"
        "- Stop calling and report to the user if HTTP 429 returns error_code='ALL_PROFILES_QUOTA_EXHAUSTED' "
        "with stop_recommended=true."
    ),
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def optional_api_key_guard(request: Request, call_next):
    """Enforce GEMINI_KIT_API_KEY only when explicitly configured."""
    if GEMINI_KIT_API_KEY and request.url.path not in _PUBLIC_PATHS:
        auth = request.headers.get("authorization", "")
        if auth != f"Bearer {GEMINI_KIT_API_KEY}":
            return JSONResponse(status_code=401, content={"detail": "Unauthorized"})
    return await call_next(request)


app.include_router(bridge_router)
app.include_router(gemini_router)
app.include_router(jobs_router)
app.include_router(openai_router)


@app.websocket("/ws/dashboard")
async def side_panel_ws(websocket: WebSocket) -> None:
    """Real-time EventBus WebSocket for the Chrome Side Panel."""
    origin = (websocket.headers.get("origin") or "").lower()
    if origin and not any(
        origin.startswith(p)
        for p in ("http://127.0.0.1", "http://localhost", "chrome-extension://")
    ):
        await websocket.close(code=4003, reason="Origin not allowed")
        return

    await websocket.accept()
    q = event_bus.subscribe()
    try:
        client = get_bridge_client()
        await websocket.send_text(json.dumps({
            "type": "snapshot",
            "bridge": client.stats,
            "profiles": client.list_profiles(),
        }))
        while True:
            try:
                msg = await asyncio.wait_for(q.get(), timeout=30.0)
                await websocket.send_text(msg)
            except asyncio.TimeoutError:
                await websocket.send_text(json.dumps({"type": "ping"}))
    except WebSocketDisconnect:
        pass
    finally:
        event_bus.unsubscribe(q)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "ai_media_kit.gemini.main:app",
        host=API_HOST,
        port=API_PORT,
        reload=False,
    )
