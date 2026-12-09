"""Voice Colab Kit — FastAPI server for OmniVoice TTS via Google Colab T4."""
from __future__ import annotations

import asyncio
import logging
from contextlib import asynccontextmanager

import uvicorn
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from ai_media_kit.voice_colab import config
from ai_media_kit.voice_colab.api.tts import router as tts_router
from ai_media_kit.voice_colab.db.schema import close_db, init_db
from ai_media_kit.voice_colab.services.colab_runner import get_colab_runner
from ai_media_kit.voice_colab.services.voice_registry import list_voices
from ai_media_kit.voice_colab.worker.processor import get_worker

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    config.OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    await init_db()

    worker = get_worker()
    worker_task = asyncio.create_task(worker.start()) if config.WORKER_ENABLED else None
    logger.info(
        "Voice Colab Kit API listening on http://%s:%d (session=%s, gpu=%s)",
        config.API_HOST,
        config.API_PORT,
        config.COLAB_SESSION_NAME,
        config.COLAB_GPU,
    )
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
        await close_db()
        logger.info("Voice Colab Kit stopped")


app = FastAPI(
    title="Voice Colab Kit (OmniVoice T4)",
    version="1.0.0",
    description="Async FastAPI + SQLite TTS server running OmniVoice on Google Colab T4 GPU.",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(tts_router)


@app.get("/health")
async def health_check() -> dict:
    runner = get_colab_runner()
    voices = list_voices()
    return {
        "status": "ok",
        "service": "openclipo-voice-colab",
        "engine": "python",
        "voices_count": len(voices),
        "colab_session": config.COLAB_SESSION_NAME,
        "colab_gpu": config.COLAB_GPU,
        "model_warm": runner.is_model_warm,
    }


def main() -> None:
    uvicorn.run(
        "ai_media_kit.voice_colab.main:app",
        host=config.API_HOST,
        port=config.API_PORT,
        reload=False,
    )


if __name__ == "__main__":
    main()
