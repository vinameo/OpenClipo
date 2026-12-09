// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/i18n";
import { useJobs } from "./jobs";
import { useProject } from "./project";
import { useSettings } from "./settings";
import { newProject } from "./types";

describe("localized data defaults and job messages", () => {
  beforeEach(async () => {
    localStorage.clear();
    useSettings.setState({ baseUrls: {}, language: "en", theme: "system" });
    await i18n.changeLanguage("en");
    useJobs.setState({ jobs: [] });
    useProject.setState({
      project: newProject(i18n.t("defaults.untitledFilm")),
      stage: "idea",
      selectedSceneId: null,
      dirty: false,
    });
  });

  it("uses English message on useJobs.start() when language is en", () => {
    const job = useJobs.getState().start("Develop idea", "gemini-kit");
    expect(job.message).toBe("Submitting…");
  });

  it("keeps existing scene default title when switching language (scenario: Tên mặc định khi tạo cảnh)", () => {
    useSettings.getState().setLanguage("vi");
    const viSceneId = useProject.getState().addScene();

    useSettings.getState().setLanguage("en");
    const enSceneId = useProject.getState().addScene();

    const scenes = useProject.getState().project.scenes;
    expect(scenes.find((s) => s.id === viSceneId)?.title).toBe("Cảnh mới");
    expect(scenes.find((s) => s.id === enSceneId)?.title).toBe("New scene");
  });
});
