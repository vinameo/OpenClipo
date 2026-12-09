# OpenClipo AI Media Kit (`ai-media-kit`)

Unified Python sidecar for **OpenClipo** desktop studio, combining three local AI bridge services into a single `asyncio` process and standalone PyInstaller binary:

| Service | HTTP Port | Extension WS Port | Purpose |
|---|---|---|---|
| **Gemini Bridge** (`ai_media_kit.gemini`) | `127.0.0.1:8775` | `127.0.0.1:9775` | OpenAI-compatible chat & image generation via `gemini.google.com` Chrome sub-extension |
| **Flow Bridge** (`ai_media_kit.flow`) | `127.0.0.1:8776` | `127.0.0.1:9776` | Image, 2K export & Omni/Veo video generation via `flow.google.com` Chrome sub-extension |
| **Voice Colab** (`ai_media_kit.voice_colab`) | `127.0.0.1:8777` | — | OmniVoice voice-cloning TTS via Google Colab T4 GPU |

## Local Development

```bash
cd ai-media-kit
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt -r requirements-dev.txt

# Run all 3 services together
.venv/bin/python -m ai_media_kit.main

# Run test suite
.venv/bin/python -m pytest -q

# Package standalone binary for Tauri v2 externalBin
.venv/bin/python scripts/build_sidecar.py
```
