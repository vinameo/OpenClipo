<p align="center">
  <img src="studio/src-tauri/icons/128x128.png" width="84" height="84" alt="OpenClipo Logo" />
</p>

<h1 align="center">OpenClipo</h1>

<p align="center">
  <strong>Free & Open-Source Desktop AI Studio for 2D Animated Short Films</strong><br />
  <em>Idea → Script → Storyboard → Images → Motion → MP4</em>
</p>

<p align="center">
  <a href="https://github.com/vinameo/OpenClipo/releases/latest"><img src="https://img.shields.io/github/v/release/vinameo/OpenClipo?label=Download&color=8b5cf6" alt="Latest Release" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/Tauri-v2-24C8D8?logo=tauri&logoColor=white" alt="Tauri v2" />
  <img src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black" alt="React 19" />
  <img src="https://img.shields.io/badge/Python-Sidecar-3776AB?logo=python&logoColor=white" alt="Python Sidecar" />
</p>

---

## Highlights

- **100% Standalone Desktop App — Zero Login:** Open OpenClipo on macOS or Windows and jump directly into the Studio workspace. No account registration, no remote login server, no watermarks.
- **6-Step Filmmaking Pipeline:** Go from a 2-sentence premise to logline & screenplay, drag-and-drop storyboard, per-scene keyframes, animated clips, voice narration, and final H.264 MP4 export.
- **Tauri v2 + React 19 + Bundled Python Sidecar (`ai-media-kit`) & `ffmpeg`:**
  - Release installers come pre-bundled with the compiled `ai-media-kit` Python sidecar and static `ffmpeg`/`ffprobe` binaries — zero manual Python or `ffmpeg` installation required.
  - Connect to your signed-in **Gemini Web** and **Google Flow** tabs through the included Chrome MV3 Extension (`openclipo-extension.zip`), run **OmniVoice** voice cloning via Google Colab T4, or plug in official **OpenAI / Gemini API / Anthropic Claude** keys stored safely in OS Keychain / Credential Manager.
- **Local-First Project Folders:** Each film is a plain directory (`project.json`, `assets/images/`, `assets/video/`, `assets/audio/`, `renders/`).
- **Bilingual UI & Themes:** Built-in **English & Tiếng Việt** interface with Light, Dark, and System themes.

---

## Download & Installation

Grab the latest installer from **[GitHub Releases](https://github.com/vinameo/OpenClipo/releases/latest)**:

| Platform | File | First-Launch Note (Unsigned Community Build) |
|---|---|---|
| **macOS (Apple Silicon & Intel)** | `OpenClipo_*.dmg` | Move `OpenClipo.app` to Applications, then **Right-click → Open** (or allow in *System Settings → Privacy & Security*). |
| **Windows 10 / 11 (64-bit)** | `OpenClipo_*_x64-setup.exe` / `.msi` | If Windows SmartScreen appears on first launch, click **More info → Run anyway**. |
| **Chrome Browser Bridge** *(optional)* | `openclipo-extension.zip` | Unzip, open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select the `extension` folder. |

---

## Repository Architecture

```text
OpenClipo/
├── studio/           # Tauri v2 (Rust shell) + React 19 + TypeScript + Tailwind 4 + Konva desktop app
├── ai-media-kit/     # Unified Python FastAPI + WebSocket + SQLite sidecar (:8775 Gemini, :8776 Flow, :8777 Voice)
├── extension/        # Chrome Manifest V3 browser bridge extension for Gemini Web & Google Flow
├── website/          # Zero-dependency static HTML/CSS/JS SEO landing page (Cloudflare Pages -> openclipo.com)
└── docs/project/     # System design docs & Architecture Decision Records (ADRs)
```

---

## Development Setup

### Prerequisites
- **Node.js 20+** with `corepack enable` (`pnpm`)
- **Rust** (`rustup` stable)
- **Python 3.11+**
- **ffmpeg** (installed via `brew install ffmpeg` / `winget install Gyan.FFmpeg`, or fetched automatically via `node studio/scripts/fetch-ffmpeg.mjs`)

### 1. Set up Python Sidecar (`ai-media-kit`)
```bash
cd ai-media-kit
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt -r requirements-dev.txt
.venv/bin/python -m pytest -q
```

### 2. Run OpenClipo Studio in Development Mode
`SidecarManager` in Tauri automatically launches `ai-media-kit` from `ai-media-kit/.venv` during development:
```bash
cd studio
pnpm install
pnpm app:dev
```

### 3. Build Standalone Production Installer Locally
```bash
# 1. Compile ai-media-kit into studio/src-tauri/binaries/ai-media-kit-<target-triple>
cd ai-media-kit && .venv/bin/python scripts/build_sidecar.py

# 2. Stage static ffmpeg & ffprobe binaries into studio/src-tauri/binaries/
cd ../studio && node scripts/fetch-ffmpeg.mjs

# 3. Package Tauri desktop installer (.dmg / .exe / .msi)
pnpm app:build:release
```

### 4. Build Static Landing Page (`website/`)
```bash
cd website
node scripts/build.mjs
node --test tests/landing.test.mjs
node scripts/serve.mjs   # http://127.0.0.1:4321
```

---

## License

Released under the [MIT License](LICENSE).
