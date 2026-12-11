/**
 * Thin, typed wrappers around the Rust commands in src-tauri/src/commands.
 * Every wrapper also works in a plain browser (`pnpm dev`) with a fallback,
 * so the UI can be built without launching the desktop shell.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { FieldKey, Project, StageId } from "@/store/types";

import { confirm as tauriConfirm } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";

export const isTauri = (): boolean => "__TAURI_INTERNALS__" in window;

export interface ProjectHandle {
  root: string;
  file: string;
}

/** `<appDataDir>/settings.json` shape owned by studio-rust (change 0001). */
export interface MediaKitPorts {
  geminiHttp: number;
  geminiWs: number;
  flowHttp: number;
  flowWs: number;
  voiceHttp: number;
  flowMode: "extension" | "api";
}

export interface ExportPrefs {
  capcutDraftsDir: string | null;
  resolution: "1080p" | "2k" | "4k";
  includeSrt: boolean;
  includeMetadata: boolean;
}

export interface AppSettings {
  defaultProjectsDir: string;
  lastActiveProjectRoot: string | null;
  language: "en" | "vi";
  theme: "system" | "light" | "dark";
  /** App-level default; Rust validates 16:9 | 9:16 (project aspectRatio is wider). */
  defaultAspectRatio: "16:9" | "9:16";
  historyLimit: number;
  mcpPort: number;
  mediaKitPorts: MediaKitPorts;
  exportPrefs: ExportPrefs;
  /** Unknown fields from newer builds are preserved verbatim by Rust. */
  [extra: string]: unknown;
}

export const DEFAULT_MEDIA_KIT_PORTS: MediaKitPorts = {
  geminiHttp: 8775,
  geminiWs: 9775,
  flowHttp: 8776,
  flowWs: 9776,
  voiceHttp: 8777,
  flowMode: "extension",
};

export const DEFAULT_EXPORT_PREFS: ExportPrefs = {
  capcutDraftsDir: null,
  resolution: "1080p",
  includeSrt: false,
  includeMetadata: false,
};

/** Defaults Rust returns when settings.json does not exist yet (not written back). */
export function defaultAppSettings(defaultProjectsDir = ""): AppSettings {
  return {
    defaultProjectsDir,
    lastActiveProjectRoot: null,
    language: "en",
    theme: "system",
    defaultAspectRatio: "16:9",
    historyLimit: 50,
    mcpPort: 8778,
    mediaKitPorts: { ...DEFAULT_MEDIA_KIT_PORTS },
    exportPrefs: { ...DEFAULT_EXPORT_PREFS },
  };
}

export interface ProjectIndexEntry {
  rootPath: string;
  name: string;
  aspectRatio: string;
  activeStage: StageId;
  sceneCount: number;
  chapterCount: number;
  revision: number;
  thumbnailRelPath: string | null;
  lastOpenedAt: string;
  updatedAt: string;
}

export interface AuditLogEntry {
  id: number;
  projectRoot: string;
  revision: number;
  actorKind: string;
  actorName: string;
  toolName: string | null;
  summary: string;
  changedFieldsJson: string;
  snapshotFilename: string | null;
  createdAt: string;
}

/** Payload of `workspace://state-updated` and workspace IPC replies. */
export interface WorkspaceSnapshot {
  project: Project;
  root: string;
  revision: number;
  activeStage: StageId;
  selectedSceneId: string | null;
  changedFields: FieldKey[];
  source: string;
}

/** Structured `REVISION_CONFLICT` rejection from `sync_project_draft`. */
export interface RevisionConflict {
  code: "REVISION_CONFLICT";
  currentRevision: number;
  conflictingFields: FieldKey[];
  latestValues: Record<string, unknown>;
}

/** Parse a Tauri rejection into a RevisionConflict, or null if it is another error. */
export function parseRevisionConflict(error: unknown): RevisionConflict | null {
  const candidate =
    typeof error === "string"
      ? (() => {
          try {
            return JSON.parse(error) as unknown;
          } catch {
            return null;
          }
        })()
      : error;
  if (
    candidate &&
    typeof candidate === "object" &&
    (candidate as RevisionConflict).code === "REVISION_CONFLICT" &&
    typeof (candidate as RevisionConflict).currentRevision === "number"
  ) {
    return candidate as RevisionConflict;
  }
  return null;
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

  // App settings + project index/audit (settings.json / studio.db in Rust).
  // In a plain browser these fall back to defaults / empty lists so the UI
  // still builds and runs without the desktop shell.
  getAppSettings: (): Promise<AppSettings> =>
    isTauri() ? invoke<AppSettings>("get_app_settings") : Promise.resolve(defaultAppSettings()),
  updateAppSettings: (settings: AppSettings): Promise<AppSettings> =>
    isTauri() ? invoke<AppSettings>("update_app_settings", { settings }) : Promise.resolve(settings),
  listRecentProjects: (limit?: number): Promise<ProjectIndexEntry[]> =>
    isTauri() ? invoke<ProjectIndexEntry[]>("list_recent_projects", { limit }) : Promise.resolve([]),
  listProjectAuditLogs: (projectRoot: string, limit?: number): Promise<AuditLogEntry[]> =>
    isTauri()
      ? invoke<AuditLogEntry[]>("list_project_audit_logs", { projectRoot, limit })
      : Promise.resolve([]),

  // Authoritative workspace state (field-level draft sync).
  getWorkspaceSnapshot: (): Promise<WorkspaceSnapshot | null> =>
    isTauri() ? invoke<WorkspaceSnapshot | null>("get_workspace_snapshot") : Promise.resolve(null),
  syncProjectDraft: (args: {
    baseRevision: number;
    patch: Record<string, unknown>;
    dirtyFields: FieldKey[];
    force?: boolean;
    source?: string;
  }): Promise<WorkspaceSnapshot> =>
    invoke<WorkspaceSnapshot>("sync_project_draft", {
      baseRevision: args.baseRevision,
      patch: args.patch,
      dirtyFields: args.dirtyFields,
      force: args.force ?? false,
      source: args.source ?? "ui",
    }),
  onWorkspaceStateUpdated: (
    handler: (snapshot: WorkspaceSnapshot) => void,
  ): Promise<UnlistenFn> =>
    isTauri()
      ? listen<WorkspaceSnapshot>("workspace://state-updated", (event) => handler(event.payload))
      : Promise.resolve(() => undefined),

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
