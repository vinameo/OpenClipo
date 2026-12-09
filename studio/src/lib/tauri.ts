/**
 * Thin, typed wrappers around the Rust commands in src-tauri/src/commands.
 * Every wrapper also works in a plain browser (`pnpm dev`) with a fallback,
 * so the UI can be built without launching the desktop shell.
 */
import { invoke } from "@tauri-apps/api/core";
import { confirm as tauriConfirm } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";

export const isTauri = (): boolean => "__TAURI_INTERNALS__" in window;

export interface ProjectHandle {
  root: string;
  file: string;
}

export interface FfmpegInfo {
  path: string;
  version: string;
}

export interface VoiceServerInfo {
  host: string;
  port: number;
  baseUrl: string;
  running: boolean;
  managedByStudio: boolean;
  voicesDir: string;
  dataDir: string;
  envSource: string;
  engine: string;
  lastError: string | null;
}

export interface GeminiServerInfo {
  host: string;
  apiPort: number;
  wsPort: number;
  baseUrl: string;
  wsUrl: string;
  running: boolean;
  managedByStudio: boolean;
  extensionConnected: boolean;
  flowType: "ui" | "api";
  dataDir: string;
  envSource: string;
  engine: string;
  lastError: string | null;
}

export interface FlowServerInfo {
  host: string;
  wsHost: string;
  apiPort: number;
  wsPort: number;
  baseUrl: string;
  wsUrl: string;
  running: boolean;
  managedByStudio: boolean;
  extensionConnected: boolean;
  flowType: "ui" | "api";
  dataDir: string;
  envSource: string;
  engine: string;
  lastError: string | null;
}

const LS_SECRET = (p: string) => `openclipo.secret.${p}`;

export const core = {
  createProject: (parent: string, name: string, initial: unknown) =>
    invoke<ProjectHandle>("create_project", { parent, name, initial }),
  loadProject: (root: string) => invoke<unknown>("load_project", { root }),
  saveProject: (root: string, data: unknown) => invoke<void>("save_project", { root, data }),
  writeAsset: (root: string, rel: string, bytes: Uint8Array) =>
    invoke<string>("write_asset", { root, rel, bytes: Array.from(bytes) }),

  ffmpegInfo: () => invoke<FfmpegInfo>("ffmpeg_info"),
  probeMedia: (path: string) => invoke<unknown>("probe_media", { path }),
  makePreview: (input: string, output: string) => invoke<string>("make_preview", { input, output }),
  imageToClip: (image: string, seconds: number, output: string) =>
    invoke<string>("image_to_clip", { image, seconds, output }),
  concatClips: (inputs: string[], output: string) => invoke<string>("concat_clips", { inputs, output }),

  voiceServerInfo: () => invoke<VoiceServerInfo>("voice_server_info"),
  startVoiceServer: () => invoke<VoiceServerInfo>("start_voice_server"),
  stopVoiceServer: () => invoke<VoiceServerInfo>("stop_voice_server"),

  geminiServerInfo: () => invoke<GeminiServerInfo>("gemini_server_info"),
  startGeminiServer: () => invoke<GeminiServerInfo>("start_gemini_server"),
  stopGeminiServer: () => invoke<GeminiServerInfo>("stop_gemini_server"),

  flowServerInfo: () => invoke<FlowServerInfo>("flow_server_info"),
  startFlowServer: () => invoke<FlowServerInfo>("start_flow_server"),
  stopFlowServer: () => invoke<FlowServerInfo>("stop_flow_server"),
};

export async function openExternal(url: string): Promise<void> {
  if (isTauri()) {
    await openUrl(url);
    return;
  }
  window.open(url, "_blank", "noopener");
}

export async function confirmDialog(message: string): Promise<boolean> {
  if (isTauri()) {
    return tauriConfirm(message);
  }
  return window.confirm(message);
}

/** API keys: OS keychain in the app, localStorage only in browser dev mode. */
export const secrets = {
  async get(provider: string): Promise<string | null> {
    if (!isTauri()) return localStorage.getItem(LS_SECRET(provider));
    return invoke<string | null>("get_secret", { provider });
  },
  async set(provider: string, value: string): Promise<void> {
    if (!isTauri()) return void localStorage.setItem(LS_SECRET(provider), value);
    return invoke("set_secret", { provider, value });
  },
  async remove(provider: string): Promise<void> {
    if (!isTauri()) return void localStorage.removeItem(LS_SECRET(provider));
    return invoke("delete_secret", { provider });
  },
};
