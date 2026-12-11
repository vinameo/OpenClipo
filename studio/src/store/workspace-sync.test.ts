// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultAppSettings, type AppSettings, type WorkspaceSnapshot } from "@/lib/tauri";
import { useProject } from "./project";
import { SETTINGS_MIGRATED_KEY, useSettings, type SettingsBackend } from "./settings";
import { newProject, normalizeStageId } from "./types";

describe("stage normalization (legacy 6-step -> canonical 5-step)", () => {
  it("maps images to assets and motion/film to production", () => {
    expect(normalizeStageId("images")).toBe("assets");
    expect(normalizeStageId("motion")).toBe("production");
    expect(normalizeStageId("film")).toBe("production");
    expect(normalizeStageId("assets")).toBe("assets");
    expect(normalizeStageId("production")).toBe("production");
    expect(normalizeStageId("bogus")).toBe("idea");
    expect(normalizeStageId(undefined)).toBe("idea");
  });
});

describe("TC08: external field update preserves active typing in another field", () => {
  beforeEach(() => {
    localStorage.clear();
    const project = {
      ...newProject("Demo"),
      root: "/home/test/Movies/OpenClipo/demo",
      revision: 4,
      idea: { brief: "local unsynced brief", expanded: "" },
      script: "old script",
    };
    useProject.setState({
      project,
      stage: "idea",
      selectedSceneId: null,
      dirty: true,
      dirtyFields: ["idea"],
      baseRevision: 4,
      conflict: null,
    });
  });

  it("updates script and revision while keeping the dirty idea text", () => {
    const snapshot: WorkspaceSnapshot = {
      project: {
        ...newProject("Demo"),
        root: "/home/test/Movies/OpenClipo/demo",
        revision: 5,
        idea: { brief: "stale brief from Rust", expanded: "" },
        script: "script updated by an external agent",
      },
      root: "/home/test/Movies/OpenClipo/demo",
      revision: 5,
      activeStage: "script",
      selectedSceneId: null,
      changedFields: ["script"],
      source: "mcp",
    };
    useProject.getState().applyWorkspaceSnapshot(snapshot);
    const state = useProject.getState();
    expect(state.project.script).toBe("script updated by an external agent");
    expect(state.project.idea.brief).toBe("local unsynced brief");
    expect(state.baseRevision).toBe(5);
    expect(state.project.revision).toBe(5);
    expect(state.dirtyFields).toEqual(["idea"]);
    expect(state.dirty).toBe(true);
  });
});

describe("TC09: one-time migration imports legacy settings without overwriting newer settings.json", () => {
  function fakeBackend(initial: AppSettings) {
    let stored = initial;
    const backend: SettingsBackend = {
      getAppSettings: vi.fn(async () => stored),
      updateAppSettings: vi.fn(async (settings: AppSettings) => {
        stored = settings;
        return stored;
      }),
    };
    return {
      backend,
      stored: () => stored,
      customize: (patch: Partial<AppSettings>) => {
        stored = { ...stored, ...patch };
      },
    };
  }

  beforeEach(() => {
    localStorage.clear();
    useSettings.setState({
      baseUrls: {},
      language: "en",
      theme: "system",
      appSettings: null,
      hydrated: false,
    });
  });

  it("migrates vi/dark + last project once, then keeps customized en on later boots", async () => {
    const fake = fakeBackend(defaultAppSettings("/home/test/Movies/OpenClipo"));
    localStorage.setItem(
      "openclipo.settings",
      JSON.stringify({ state: { language: "vi", theme: "dark" }, version: 0 }),
    );
    localStorage.setItem(
      "openclipo.lastProject",
      JSON.stringify({ root: "/home/test/Movies/OpenClipo/demo" }),
    );

    await useSettings.getState().hydrate(fake.backend);
    expect(fake.stored().language).toBe("vi");
    expect(fake.stored().theme).toBe("dark");
    expect(fake.stored().lastActiveProjectRoot).toBe("/home/test/Movies/OpenClipo/demo");
    expect(useSettings.getState().language).toBe("vi");
    expect(useSettings.getState().theme).toBe("dark");
    // Non-destructive: legacy keys remain.
    expect(localStorage.getItem("openclipo.settings")).toContain('"vi"');
    expect(localStorage.getItem(SETTINGS_MIGRATED_KEY)).toBe("1");

    // User later customizes settings.json to en; stale localStorage still says vi.
    fake.customize({ language: "en" });
    const updatesBefore = vi.mocked(fake.backend.updateAppSettings).mock.calls.length;
    await useSettings.getState().hydrate(fake.backend);
    expect(fake.stored().language).toBe("en");
    expect(useSettings.getState().language).toBe("en");
    expect(vi.mocked(fake.backend.updateAppSettings).mock.calls.length).toBe(updatesBefore);
  });

  it("never overwrites an already-customized settings.json even without the marker", async () => {
    const fake = fakeBackend({
      ...defaultAppSettings("/home/test/Movies/OpenClipo"),
      language: "en",
      theme: "dark",
    });
    localStorage.setItem(
      "openclipo.settings",
      JSON.stringify({ state: { language: "vi", theme: "light" }, version: 0 }),
    );
    await useSettings.getState().hydrate(fake.backend);
    expect(fake.stored().language).toBe("en");
    expect(fake.stored().theme).toBe("dark");
    expect(fake.backend.updateAppSettings).not.toHaveBeenCalled();
  });
});
