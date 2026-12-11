import { create } from "zustand";
import { i18n } from "@/i18n";
import { uid } from "@/lib/utils";
import {
  core,
  isTauri,
  parseRevisionConflict,
  type RevisionConflict,
  type WorkspaceSnapshot,
} from "@/lib/tauri";
import type { Capability } from "@/providers/types";
import {
  newProject,
  normalizeProject,
  normalizeStageId,
  type FieldKey,
  type Project,
  type ProviderChoice,
  type Scene,
  type StageId,
} from "./types";

const LS_KEY = "openclipo.lastProject";
/** Debounce for field-level draft sync to studio-rust. */
export const DRAFT_SYNC_DEBOUNCE_MS = 200;

interface ProjectState {
  project: Project;
  stage: StageId;
  selectedSceneId: string | null;
  dirty: boolean;
  /** Fields edited locally and not yet accepted by studio-rust. */
  dirtyFields: FieldKey[];
  /** Revision the local dirty fields are based on. */
  baseRevision: number;
  /** Last REVISION_CONFLICT from Rust; local dirty text is kept, not clobbered. */
  conflict: RevisionConflict | null;

  setStage(s: StageId): void;
  selectScene(id: string | null): void;
  patch(p: Partial<Project>): void;
  setProvider(cap: Capability, choice: ProviderChoice): void;

  addScene(partial?: Partial<Scene>): string;
  updateScene(id: string, patch: Partial<Scene>): void;
  removeScene(id: string): void;
  moveScene(from: number, to: number): void;
  replaceScenes(scenes: Scene[]): void;

  /** Push dirty fields to studio-rust now (the 200ms debounce calls this). */
  syncDraft(): Promise<void>;
  /** Merge an incoming workspace snapshot without clobbering dirty fields. */
  applyWorkspaceSnapshot(snapshot: WorkspaceSnapshot): void;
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
  // Browser-dev fallback only; in Tauri mode Rust/settings.json own the
  // last-active project and localStorage is not the source of truth.
  if (isTauri()) return newProject(i18n.t("defaults.untitledFilm"));
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) return normalizeProject(JSON.parse(raw), i18n.t("defaults.untitledFilm"));
  } catch {
    /* fall through to a fresh project */
  }
  return newProject(i18n.t("defaults.untitledFilm"));
}

const TOP_LEVEL_FIELDS: FieldKey[] = ["name", "aspectRatio", "idea", "script", "providers"];

function fieldsForPatch(p: Partial<Project>): FieldKey[] {
  const fields: FieldKey[] = [];
  for (const key of Object.keys(p)) {
    if ((TOP_LEVEL_FIELDS as string[]).includes(key)) fields.push(key as FieldKey);
    if (key === "scenes" && p.scenes) {
      fields.push("scenes:order", ...p.scenes.map((s): FieldKey => `scene:${s.id}`));
    }
  }
  return fields;
}

/** Build the sync_project_draft patch payload for the given dirty fields. */
export function buildDraftPatch(
  project: Project,
  dirtyFields: FieldKey[],
  stage: StageId,
  selectedSceneId: string | null,
): Record<string, unknown> {
  const patch: Record<string, unknown> = { activeStage: stage, selectedSceneId };
  let scenesIncluded = false;
  for (const field of dirtyFields) {
    if (field === "name") patch.name = project.name;
    else if (field === "aspectRatio") patch.aspectRatio = project.aspectRatio;
    else if (field === "idea") patch.idea = project.idea;
    else if (field === "script") patch.script = project.script;
    else if (field === "providers") patch.providers = project.providers;
    else if (!scenesIncluded) {
      // scenes:order / scene:<id> travel as the full scenes array; Rust
      // applies per-scene keys from it.
      patch.scenes = project.scenes;
      scenesIncluded = true;
    }
  }
  return patch;
}

let draftTimer: ReturnType<typeof setTimeout> | undefined;
let syncInFlight = false;

function scheduleDraftSync(): void {
  if (!isTauri()) return;
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    void useProject
      .getState()
      .syncDraft()
      .catch(console.error);
  }, DRAFT_SYNC_DEBOUNCE_MS);
}

export const useProject = create<ProjectState>((set, get) => {
  const touch = (fn: (p: Project) => Project, fields: FieldKey[]) => {
    set((s) => ({
      project: { ...fn(s.project), updatedAt: new Date().toISOString() },
      dirty: true,
      dirtyFields: [...new Set([...s.dirtyFields, ...fields])],
    }));
    // 0ms local typing; the Rust draft sync is debounced 200ms and only
    // applies once the project lives in a folder owned by WorkspaceState.
    if (get().project.root) scheduleDraftSync();
  };

  return {
    project: loadLocal(),
    stage: "idea",
    selectedSceneId: null,
    dirty: false,
    dirtyFields: [],
    baseRevision: 1,
    conflict: null,

    setStage: (stage) => {
      const normalized = normalizeStageId(stage);
      set((s) => ({ stage: normalized, project: { ...s.project, activeStage: normalized } }));
      if (get().project.root) scheduleDraftSync();
    },
    selectScene: (selectedSceneId) => {
      set((s) => ({ selectedSceneId, project: { ...s.project, selectedSceneId } }));
      if (get().project.root) scheduleDraftSync();
    },
    patch: (p) => touch((prev) => ({ ...prev, ...p }), fieldsForPatch(p)),
    setProvider: (cap, choice) =>
      touch((p) => ({ ...p, providers: { ...p.providers, [cap]: choice } }), ["providers"]),

    addScene: (partial) => {
      const scene = makeScene(partial);
      touch((p) => ({ ...p, scenes: [...p.scenes, scene] }), ["scenes:order", `scene:${scene.id}`]);
      set({ selectedSceneId: scene.id });
      return scene.id;
    },
    updateScene: (id, patch) =>
      touch(
        (p) => ({ ...p, scenes: p.scenes.map((s) => (s.id === id ? { ...s, ...patch } : s)) }),
        [`scene:${id}`],
      ),
    removeScene: (id) =>
      touch((p) => ({ ...p, scenes: p.scenes.filter((s) => s.id !== id) }), [
        "scenes:order",
        `scene:${id}`,
      ]),
    moveScene: (from, to) =>
      touch(
        (p) => {
          const scenes = [...p.scenes];
          const [m] = scenes.splice(from, 1);
          scenes.splice(to, 0, m);
          return { ...p, scenes };
        },
        ["scenes:order"],
      ),
    replaceScenes: (scenes) =>
      touch((p) => ({ ...p, scenes }), [
        "scenes:order",
        ...scenes.map((s): FieldKey => `scene:${s.id}`),
      ]),

    async syncDraft() {
      const state = get();
      if (!isTauri() || !state.project.root || state.dirtyFields.length === 0 || syncInFlight) {
        return;
      }
      const sentFields = [...state.dirtyFields];
      const sentPatch = buildDraftPatch(
        state.project,
        sentFields,
        state.stage,
        state.selectedSceneId,
      );
      syncInFlight = true;
      try {
        const snapshot = await core.syncProjectDraft({
          baseRevision: state.baseRevision,
          patch: sentPatch,
          dirtyFields: sentFields,
          source: "ui",
        });
        set((s) => {
          // Clear only fields whose local value did not change while the
          // request was in flight; newer keystrokes stay dirty.
          const currentPatch = buildDraftPatch(s.project, sentFields, s.stage, s.selectedSceneId);
          const stillDirty = s.dirtyFields.filter((field) => {
            if (!sentFields.includes(field)) return true;
            const key =
              field === "scenes:order" || field.startsWith("scene:") ? "scenes" : field;
            return JSON.stringify(currentPatch[key]) !== JSON.stringify(sentPatch[key]);
          });
          return {
            baseRevision: snapshot.revision,
            conflict: null,
            dirtyFields: stillDirty,
            dirty: stillDirty.length > 0,
            project: { ...s.project, revision: snapshot.revision },
          };
        });
        if (get().dirtyFields.length > 0) scheduleDraftSync();
      } catch (error) {
        const conflict = parseRevisionConflict(error);
        if (conflict) {
          // Keep the local dirty text and stop auto-retrying; an explicit
          // save() (full save_project) is the user's force-overwrite path.
          set({ conflict });
          return;
        }
        throw error;
      } finally {
        syncInFlight = false;
      }
    },

    applyWorkspaceSnapshot(snapshot) {
      const state = get();
      if (snapshot.root && state.project.root && snapshot.root !== state.project.root) return;
      if (snapshot.revision <= state.baseRevision && state.dirtyFields.length > 0) {
        // Our own draft echo (or a stale event) must not clobber typing.
        if (snapshot.source === "ui") return;
      }
      const incoming = normalizeProject(snapshot.project, state.project.name);
      const dirty = new Set<FieldKey>(state.dirtyFields);
      const merged: Project = { ...incoming, root: snapshot.root || incoming.root };
      // Preserve every locally dirty field; take everything else from Rust.
      if (dirty.has("name")) merged.name = state.project.name;
      if (dirty.has("aspectRatio")) merged.aspectRatio = state.project.aspectRatio;
      if (dirty.has("idea")) merged.idea = state.project.idea;
      if (dirty.has("script")) merged.script = state.project.script;
      if (dirty.has("providers")) merged.providers = state.project.providers;
      const dirtySceneIds = new Set(
        state.dirtyFields
          .filter((f) => f.startsWith("scene:"))
          .map((f) => f.slice("scene:".length)),
      );
      if (dirty.has("scenes:order") || dirtySceneIds.size > 0) {
        const localById = new Map(state.project.scenes.map((s) => [s.id, s]));
        merged.scenes = incoming.scenes.map((scene) =>
          dirtySceneIds.has(scene.id) && localById.has(scene.id)
            ? (localById.get(scene.id) as Scene)
            : scene,
        );
        // Locally added scenes Rust has not seen yet stay, in local order
        // when the order itself is dirty.
        const incomingIds = new Set(incoming.scenes.map((s) => s.id));
        const localOnly = state.project.scenes.filter(
          (s) => dirtySceneIds.has(s.id) && !incomingIds.has(s.id),
        );
        if (dirty.has("scenes:order")) {
          const mergedById = new Map(merged.scenes.map((s) => [s.id, s]));
          merged.scenes = state.project.scenes
            .map((s) => mergedById.get(s.id) ?? s)
            .concat(merged.scenes.filter((s) => !localById.has(s.id)));
        } else {
          merged.scenes = [...merged.scenes, ...localOnly];
        }
      }
      merged.revision = snapshot.revision;
      set({
        project: merged,
        baseRevision: snapshot.revision,
        stage: dirty.size > 0 ? state.stage : normalizeStageId(snapshot.activeStage),
        selectedSceneId:
          dirty.size > 0 ? state.selectedSceneId : (snapshot.selectedSceneId ?? null),
        dirty: state.dirtyFields.length > 0,
      });
    },

    async save() {
      const { project } = get();
      clearTimeout(draftTimer);
      if (isTauri()) {
        // Tauri mode: Rust owns persistence; localStorage is not written.
        if (project.root) {
          await core.saveProject(project.root, {
            ...project,
            activeStage: get().stage,
            selectedSceneId: get().selectedSceneId,
          });
          const snapshot = await core.getWorkspaceSnapshot().catch(() => null);
          set({
            dirty: false,
            dirtyFields: [],
            conflict: null,
            baseRevision: snapshot?.revision ?? get().baseRevision,
            project: snapshot
              ? { ...get().project, revision: snapshot.revision }
              : get().project,
          });
        }
        return;
      }
      localStorage.setItem(LS_KEY, JSON.stringify(project));
      set({ dirty: false, dirtyFields: [] });
    },
    async open(root) {
      const data = await core.loadProject(root);
      const project = { ...normalizeProject(data, i18n.t("defaults.untitledFilm")), root };
      set({
        project,
        dirty: false,
        dirtyFields: [],
        conflict: null,
        baseRevision: project.revision,
        selectedSceneId: project.selectedSceneId ?? null,
        stage: normalizeStageId(project.activeStage),
      });
    },
    async createOnDisk(parent, name) {
      const project = { ...get().project, name, activeStage: get().stage };
      const h = await core.createProject(parent, name, project);
      set({
        project: { ...project, root: h.root },
        dirty: false,
        dirtyFields: [],
        conflict: null,
        baseRevision: project.revision,
      });
      await get().save();
    },
  };
});

let workspaceListenerStarted = false;

/** Subscribe to `workspace://state-updated` once (Tauri mode only). */
export function initWorkspaceSync(): void {
  if (!isTauri() || workspaceListenerStarted) return;
  workspaceListenerStarted = true;
  void core
    .onWorkspaceStateUpdated((snapshot) => {
      useProject.getState().applyWorkspaceSnapshot(snapshot);
    })
    .catch(console.error);
}

/**
 * Browser-dev autosave to localStorage 1.5s after the last change. In Tauri
 * mode the 200ms draft sync above is the autosave path (Rust coalesces the
 * atomic disk flush at 1500ms), so nothing is written to localStorage.
 */
let timer: ReturnType<typeof setTimeout> | undefined;
useProject.subscribe((s) => {
  if (!s.dirty || isTauri()) return;
  clearTimeout(timer);
  timer = setTimeout(() => void useProject.getState().save().catch(console.error), 1500);
});
