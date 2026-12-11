import type { AspectRatio, Capability } from "@/providers/types";

/** The canonical five steps of the workflow, in order (change 0001). */
export type StageId = "idea" | "script" | "assets" | "storyboard" | "production";

/** Legacy six-step stage names found in old `project.json` files. */
export type LegacyStageId = "images" | "motion" | "film";

/** Normalize any (possibly legacy) stage value to the canonical 5-step id. */
export function normalizeStageId(value: unknown): StageId {
  switch (value) {
    case "idea":
    case "script":
    case "assets":
    case "storyboard":
    case "production":
      return value;
    case "images":
      return "assets";
    case "motion":
    case "film":
      return "production";
    default:
      return "idea";
  }
}

/**
 * A mergeable project field, matching `FieldKey` in studio-rust:
 * top-level keys plus `scenes:order` and per-scene `scene:<id>` keys.
 */
export type FieldKey =
  | "name"
  | "aspectRatio"
  | "idea"
  | "script"
  | "providers"
  | "scenes:order"
  | `scene:${string}`;

/** Who last mutated the document (`lastModifiedBy` in project.json). */
export interface ActorAttribution {
  kind: "ui" | "mcp";
  actor: string;
  tool?: string;
  summary?: string;
}

export interface AssetRef {
  mime: string;
  /** Remote URL (provider result) or asset:// URL for a local file. */
  url?: string;
  /** Absolute path once saved into the project folder. */
  path?: string;
  base64?: string;
  providerId?: string;
  createdAt: string;
}

export interface Scene {
  id: string;
  title: string;
  /** What happens: the storyboard text. */
  description: string;
  narration: string;
  imagePrompt: string;
  motionPrompt: string;
  durationSec: number;
  image?: AssetRef;
  video?: AssetRef;
  voice?: AssetRef;
  // Optional production metadata (additive, backward-compatible; change 0001).
  chapter?: string;
  page?: string;
  visualDesc?: string;
  emotion?: string;
  shotType?: string;
  sfxCue?: string;
  stillAsset?: AssetRef | string;
  stillMode?: "static" | "split_3step";
}

export interface ProviderChoice {
  providerId: string;
  model: string;
}

export interface Project {
  version: 1;
  name: string;
  /** Folder on disk; empty while the project is only in memory. */
  root: string;
  aspectRatio: AspectRatio;
  idea: { brief: string; expanded: string };
  script: string;
  scenes: Scene[];
  /** Which provider + model each capability uses in this project. */
  providers: Partial<Record<Capability, ProviderChoice>>;
  updatedAt: string;
  /** Monotonic workspace revision (`>= 1`); legacy documents default to 1. */
  revision: number;
  lastModifiedBy?: ActorAttribution;
  activeStage: StageId;
  selectedSceneId?: string | null;
}

export const DEFAULT_PROVIDERS: Project["providers"] = {
  text: { providerId: "gemini-kit", model: "hydrogen" },
  image: { providerId: "gemini-kit", model: "hydrogen" },
  video: { providerId: "flowkit", model: "omni_flash" },
  speech: { providerId: "voice-kit", model: "omnivoice" },
};

export function newProject(name: string): Project {
  return {
    version: 1,
    name,
    root: "",
    aspectRatio: "16:9",
    idea: { brief: "", expanded: "" },
    script: "",
    scenes: [],
    providers: { ...DEFAULT_PROVIDERS },
    updatedAt: new Date().toISOString(),
    revision: 1,
    activeStage: "idea",
    selectedSceneId: null,
  };
}

/**
 * Coerce an untrusted/legacy document (localStorage, old project.json) into a
 * canonical Project: revision defaults to 1, legacy stage names normalize,
 * and optional scene metadata is preserved as-is.
 */
export function normalizeProject(raw: unknown, fallbackName: string): Project {
  const base = newProject(fallbackName);
  if (!raw || typeof raw !== "object") return base;
  const doc = raw as Partial<Project> & { stage?: unknown };
  const revision =
    typeof doc.revision === "number" && doc.revision >= 1 ? Math.floor(doc.revision) : 1;
  return {
    ...base,
    ...doc,
    version: 1,
    revision,
    activeStage: normalizeStageId(doc.activeStage ?? doc.stage),
    selectedSceneId: doc.selectedSceneId ?? null,
    scenes: Array.isArray(doc.scenes) ? doc.scenes : [],
    idea: { ...base.idea, ...(doc.idea ?? {}) },
    providers: { ...base.providers, ...(doc.providers ?? {}) },
  };
}
