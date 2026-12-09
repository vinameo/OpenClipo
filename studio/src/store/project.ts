import { create } from "zustand";
import { i18n } from "@/i18n";
import { uid } from "@/lib/utils";
import { core, isTauri } from "@/lib/tauri";
import type { Capability } from "@/providers/types";
import { newProject, type Project, type ProviderChoice, type Scene, type StageId } from "./types";

const LS_KEY = "openclipo.lastProject";

interface ProjectState {
  project: Project;
  stage: StageId;
  selectedSceneId: string | null;
  dirty: boolean;

  setStage(s: StageId): void;
  selectScene(id: string | null): void;
  patch(p: Partial<Project>): void;
  setProvider(cap: Capability, choice: ProviderChoice): void;

  addScene(partial?: Partial<Scene>): string;
  updateScene(id: string, patch: Partial<Scene>): void;
  removeScene(id: string): void;
  moveScene(from: number, to: number): void;
  replaceScenes(scenes: Scene[]): void;

  save(): Promise<void>;
  open(root: string): Promise<void>;
  createOnDisk(parent: string, name: string): Promise<void>;
}

export function makeScene(partial: Partial<Scene> = {}): Scene {
  return {
    id: uid("scene"),
    title: i18n.t("defaults.newScene"),
    description: "",
    narration: "",
    imagePrompt: "",
    motionPrompt: "",
    durationSec: 5,
    ...partial,
  };
}

function loadLocal(): Project {
  const base = newProject(i18n.t("defaults.untitledFilm"));
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) return { ...base, ...(JSON.parse(raw) as Project) };
  } catch {
    /* fall through to a fresh project */
  }
  return base;
}

export const useProject = create<ProjectState>((set, get) => {
  const touch = (fn: (p: Project) => Project) =>
    set((s) => ({ project: { ...fn(s.project), updatedAt: new Date().toISOString() }, dirty: true }));

  return {
    project: loadLocal(),
    stage: "idea",
    selectedSceneId: null,
    dirty: false,

    setStage: (stage) => set({ stage }),
    selectScene: (selectedSceneId) => set({ selectedSceneId }),
    patch: (p) => touch((prev) => ({ ...prev, ...p })),
    setProvider: (cap, choice) => touch((p) => ({ ...p, providers: { ...p.providers, [cap]: choice } })),

    addScene: (partial) => {
      const scene = makeScene(partial);
      touch((p) => ({ ...p, scenes: [...p.scenes, scene] }));
      set({ selectedSceneId: scene.id });
      return scene.id;
    },
    updateScene: (id, patch) =>
      touch((p) => ({ ...p, scenes: p.scenes.map((s) => (s.id === id ? { ...s, ...patch } : s)) })),
    removeScene: (id) =>
      touch((p) => ({ ...p, scenes: p.scenes.filter((s) => s.id !== id) })),
    moveScene: (from, to) =>
      touch((p) => {
        const scenes = [...p.scenes];
        const [m] = scenes.splice(from, 1);
        scenes.splice(to, 0, m);
        return { ...p, scenes };
      }),
    replaceScenes: (scenes) => touch((p) => ({ ...p, scenes })),

    async save() {
      const { project } = get();
      localStorage.setItem(LS_KEY, JSON.stringify(project));
      if (isTauri() && project.root) await core.saveProject(project.root, project);
      set({ dirty: false });
    },
    async open(root) {
      const data = (await core.loadProject(root)) as Project;
      set({ project: { ...newProject(i18n.t("defaults.untitledFilm")), ...data, root }, dirty: false, selectedSceneId: null, stage: "idea" });
    },
    async createOnDisk(parent, name) {
      const project = { ...get().project, name };
      const h = await core.createProject(parent, name, project);
      set({ project: { ...project, root: h.root }, dirty: false });
      await get().save();
    },
  };
});

/** Autosave to localStorage (and disk when a folder is set) 1.5 s after the last change. */
let timer: ReturnType<typeof setTimeout> | undefined;
useProject.subscribe((s) => {
  if (!s.dirty) return;
  clearTimeout(timer);
  timer = setTimeout(() => void useProject.getState().save().catch(console.error), 1500);
});
