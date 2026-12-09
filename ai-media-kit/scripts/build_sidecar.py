#!/usr/bin/env python3
"""Package ai-media-kit into a standalone Tauri v2 externalBin binary using PyInstaller."""
from __future__ import annotations

import argparse
import os
import platform
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BINARIES_DIR = ROOT.parent / "studio" / "src-tauri" / "binaries"


def detect_target_triple() -> str:
    env_target = os.environ.get("TAURI_ENV_TARGET_TRIPLE", "").strip()
    if env_target:
        return env_target
    p = subprocess.run(["rustc", "-vV"], capture_output=True, text=True)
    if p.returncode == 0:
        for line in p.stdout.splitlines():
            if line.startswith("host:"):
                return line.split(":", 1)[1].strip()
    sys_name = platform.system().lower()
    mach = platform.machine().lower()
    if sys_name == "darwin":
        return "aarch64-apple-darwin" if mach in ("arm64", "aarch64") else "x86_64-apple-darwin"
    if sys_name == "windows":
        return "x86_64-pc-windows-msvc"
    return "x86_64-unknown-linux-gnu"


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--target", default="", help="Override Rust target triple")
    ap.add_argument("--out-dir", type=Path, default=BINARIES_DIR, help="Destination binaries folder")
    args = ap.parse_args()

    triple = args.target.strip() or detect_target_triple()
    ext = ".exe" if "windows" in triple else ""
    bin_name = f"ai-media-kit-{triple}"
    sep = ";" if os.name == "nt" else ":"

    data_args = [
        "--add-data",
        f"{ROOT / 'ai_media_kit' / 'gemini' / 'models.json'}{sep}ai_media_kit/gemini",
        "--add-data",
        f"{ROOT / 'ai_media_kit' / 'flow_batch' / 'models.json'}{sep}ai_media_kit/flow_batch",
        "--add-data",
        f"{ROOT / 'ai_media_kit' / 'flow_batch' / 'providers.json'}{sep}ai_media_kit/flow_batch",
        "--add-data",
        f"{ROOT / 'voices'}{sep}voices",
    ]

    cmd = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--noconfirm",
        "--clean",
        "--onefile",
        "--name",
        bin_name,
        "--distpath",
        str(args.out_dir),
        "--workpath",
        str(ROOT / "build" / "pyinstaller"),
        "--specpath",
        str(ROOT / "build"),
        *data_args,
        str(ROOT / "ai_media_kit" / "main.py"),
    ]
    print("+", " ".join(cmd), flush=True)
    args.out_dir.mkdir(parents=True, exist_ok=True)
    res = subprocess.run(cmd, cwd=ROOT)
    if res.returncode != 0:
        return res.returncode

    built = args.out_dir / f"{bin_name}{ext}"
    if not built.is_file():
        sys.exit(f"Expected sidecar binary not found: {built}")
    print(f"Built sidecar binary: {built} ({built.stat().st_size / (1024 * 1024):.1f} MB)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
