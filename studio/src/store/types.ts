import type { AspectRatio, Capability } from "@/providers/types";

/** The six steps of the workflow, in order. */
export type StageId = "idea" | "script" | "storyboard" | "images" | "motion" | "film";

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
  };
}
