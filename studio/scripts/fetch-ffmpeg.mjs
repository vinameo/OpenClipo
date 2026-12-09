#!/usr/bin/env node
/**
 * Download static ffmpeg + ffprobe binaries into `studio/src-tauri/binaries/`
 * named with the Tauri v2 target-triple suffix (`ffmpeg-<triple>[.exe]`, `ffprobe-<triple>[.exe]`).
 *
 * Usage:
 *   node scripts/fetch-ffmpeg.mjs
 *   node scripts/fetch-ffmpeg.mjs --target aarch64-apple-darwin
 *   node scripts/fetch-ffmpeg.mjs --target x86_64-apple-darwin
 *   node scripts/fetch-ffmpeg.mjs --target x86_64-pc-windows-msvc
 */
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const BINARIES_DIR = resolve(__dirname, "../src-tauri/binaries");

function detectTargetTriple() {
  const argIdx = process.argv.indexOf("--target");
  if (argIdx !== -1 && process.argv[argIdx + 1]) {
    return process.argv[argIdx + 1].trim();
  }
  if (process.env.TAURI_ENV_TARGET_TRIPLE) {
    return process.env.TAURI_ENV_TARGET_TRIPLE.trim();
  }
  try {
    const out = execFileSync("rustc", ["-vV"], { encoding: "utf8" });
    const hostLine = out.split("\n").find((l) => l.startsWith("host:"));
    if (hostLine) return hostLine.slice(5).trim();
  } catch {
    // Fallback to Node platform/arch
  }
  if (process.platform === "darwin") {
    return process.arch === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin";
  }
  if (process.platform === "win32") {
    return "x86_64-pc-windows-msvc";
  }
  return "x86_64-unknown-linux-gnu";
}

const SOURCES = {
  "aarch64-apple-darwin": {
    ffmpeg: "https://www.osxexperts.net/ffmpeg71arm.zip",
    ffprobe: "https://www.osxexperts.net/ffprobe71arm.zip",
    kind: "macos-zip-per-tool",
  },
  "x86_64-apple-darwin": {
    ffmpeg: "https://evermeet.cx/ffmpeg/getrelease/ffmpeg/zip",
    ffprobe: "https://evermeet.cx/ffmpeg/getrelease/ffprobe/zip",
    kind: "macos-zip-per-tool",
  },
  "x86_64-pc-windows-msvc": {
    archive: "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip",
    kind: "windows-gyan-zip",
  },
};

async function downloadFile(url, dest) {
  console.log(`Downloading ${url}...`);
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} downloading ${url}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  writeFileSync(dest, buf);
}

async function main() {
  const triple = detectTargetTriple();
  const isWin = triple.includes("windows");
  const ext = isWin ? ".exe" : "";
  const ffmpegDest = join(BINARIES_DIR, `ffmpeg-${triple}${ext}`);
  const ffprobeDest = join(BINARIES_DIR, `ffprobe-${triple}${ext}`);

  mkdirSync(BINARIES_DIR, { recursive: true });

  if (existsSync(ffmpegDest) && existsSync(ffprobeDest) && !process.argv.includes("--force")) {
    console.log(`ffmpeg & ffprobe already staged for ${triple} in ${BINARIES_DIR}`);
    return;
  }

  // If system ffmpeg/ffprobe already match the native host and --copy-system is passed, copy locally.
  if (process.argv.includes("--copy-system")) {
    const whichCmd = process.platform === "win32" ? "where" : "which";
    const sysFfmpeg = execFileSync(whichCmd, ["ffmpeg"], { encoding: "utf8" }).split(/\r?\n/)[0].trim();
    const sysFfprobe = execFileSync(whichCmd, ["ffprobe"], { encoding: "utf8" }).split(/\r?\n/)[0].trim();
    copyFileSync(sysFfmpeg, ffmpegDest);
    copyFileSync(sysFfprobe, ffprobeDest);
    if (!isWin) {
      chmodSync(ffmpegDest, 0o755);
      chmodSync(ffprobeDest, 0o755);
    }
    console.log(`Copied system ffmpeg & ffprobe for ${triple}`);
    return;
  }

  const src = SOURCES[triple];
  if (!src) {
    throw new Error(`No preconfigured static ffmpeg source for target ${triple}. Pass --copy-system or place binaries manually.`);
  }

  const workDir = join(tmpdir(), `openclipo-ffmpeg-${Date.now()}`);
  mkdirSync(workDir, { recursive: true });
  try {
    if (src.kind === "macos-zip-per-tool") {
      for (const [tool, url, dest] of [
        ["ffmpeg", src.ffmpeg, ffmpegDest],
        ["ffprobe", src.ffprobe, ffprobeDest],
      ]) {
        const zipPath = join(workDir, `${tool}.zip`);
        const extractDir = join(workDir, tool);
        mkdirSync(extractDir, { recursive: true });
        await downloadFile(url, zipPath);
        execFileSync("ditto", ["-x", "-k", zipPath, extractDir]);
        copyFileSync(join(extractDir, tool), dest);
        chmodSync(dest, 0o755);
      }
    } else if (src.kind === "windows-gyan-zip") {
      const zipPath = join(workDir, "ffmpeg-win.zip");
      const extractDir = join(workDir, "extracted");
      mkdirSync(extractDir, { recursive: true });
      await downloadFile(src.archive, zipPath);
      if (process.platform === "win32") {
        execFileSync("powershell", [
          "-NoProfile",
          "-Command",
          `Expand-Archive -LiteralPath '${zipPath}' -DestinationPath '${extractDir}' -Force`,
        ]);
      } else {
        execFileSync("unzip", ["-q", zipPath, "-d", extractDir]);
      }
      const findBin = (toolName) => {
        const out = execFileSync(
          process.platform === "win32" ? "powershell" : "find",
          process.platform === "win32"
            ? ["-NoProfile", "-Command", `(Get-ChildItem -Path '${extractDir}' -Recurse -Filter '${toolName}').FullName | Select-Object -First 1`]
            : [extractDir, "-name", toolName],
          { encoding: "utf8" },
        )
          .split(/\r?\n/)[0]
          .trim();
        if (!out) throw new Error(`Could not locate ${toolName} in extracted archive`);
        return out;
      };
      copyFileSync(findBin("ffmpeg.exe"), ffmpegDest);
      copyFileSync(findBin("ffprobe.exe"), ffprobeDest);
    }
    console.log(`Staged ${ffmpegDest} and ${ffprobeDest}`);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
