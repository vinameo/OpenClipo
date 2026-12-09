# OpenClipo — Studio (Desktop App)

Standalone desktop studio for **Idea → Script → Storyboard → Images → Motion → Film**, running on macOS (Apple Silicon & Intel) and Windows 10/11 with **zero login required**.

## Quick Start (Development)

Prerequisites: Node 20+, `pnpm`, Rust (`rustup`), Python 3.11+, and `ffmpeg`.

```bash
# 1. Prepare Python sidecar virtualenv once
cd ../ai-media-kit
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt -r requirements-dev.txt

# 2. Run Studio desktop app
cd ../studio
pnpm install
pnpm app:dev        # opens Tauri desktop window + auto-starts ai-media-kit Python sidecar
pnpm dev            # UI-only preview in browser at http://localhost:1420
pnpm typecheck && pnpm test
cd src-tauri && cargo test
```

## Packaging a Standalone Release

```bash
# 1. Build standalone PyInstaller sidecar binary into studio/src-tauri/binaries/
cd ../ai-media-kit && .venv/bin/python scripts/build_sidecar.py

# 2. Download static ffmpeg & ffprobe binaries into studio/src-tauri/binaries/
cd ../studio && node scripts/fetch-ffmpeg.mjs

# 3. Package Tauri installer (.dmg on macOS, .exe/.msi on Windows)
pnpm app:build:release
```

## Architecture

```text
┌──────────────────────── WebView (React 19 + TS) ───────────────────────┐
│  app/            Root -> App (no login gate), TopBar, 4-pane layout    │
│  features/       6 stages + sidebar, inspector, timeline, settings     │
│  store/          Zustand: project, jobs, settings                      │
│  services/       generate.ts (AI dispatch), assets.ts (disk & export)  │
│  providers/      unified AiProvider interface + local/cloud adapters   │
└───────────────┬──────────────────────────────────────┬─────────────────┘
                │ invoke() (Tauri commands)            │ HTTP (plugin-http)
┌───────────────▼──────────── Rust shell ──┐   ┌───────▼─────────────────────────────┐
│ project.rs   project folder I/O          │   │ Python Sidecar (ai-media-kit):      │
│ media.rs     bundled ffmpeg / ffprobe    │   │   Gemini Bridge  :8775 / WS :9775   │
│ secrets.rs   OS Keychain / Cred Manager  │   │   Flow Bridge    :8776 / WS :9776   │
│ sidecar.rs   spawns & monitors sidecar   │   │   Voice Colab    :8777              │
└──────────────────────────────────────────┘   │ Cloud APIs: OpenAI, Gemini, Claude  │
                                               └─────────────────────────────────────┘
```
