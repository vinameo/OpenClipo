// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n";
import * as registry from "@/providers/registry";
import type { AiProvider } from "@/providers/types";
import { useJobs } from "@/store/jobs";
import { useProject } from "@/store/project";
import { useSettings } from "@/store/settings";
import { newProject } from "@/store/types";
import { generateImage } from "./generate";

describe("generateImage mid-flight language switch", () => {
  beforeEach(async () => {
    localStorage.clear();
    useSettings.setState({ baseUrls: {}, language: "en", theme: "system" });
    await i18n.changeLanguage("en");
    useJobs.setState({ jobs: [] });
    useProject.setState({
      project: newProject(i18n.t("defaults.untitledFilm")),
      stage: "images",
      selectedSceneId: null,
      dirty: false,
    });
  });

  it("does not cancel an in-flight job when language changes and formats completion in the new language", async () => {
    let resolveImage!: (v: { items: Array<{ mime: string; url: string }> }) => void;
    const pending = new Promise<{ items: Array<{ mime: string; url: string }> }>((res) => {
      resolveImage = res;
    });

    const fakeProvider: AiProvider = {
      info: {
        id: "gemini-kit",
        name: "Fake Gemini Kit",
        kind: "local-kit",
        models: { image: ["hydrogen"] },
        needsKey: false,
        defaultBaseUrl: "http://127.0.0.1:8775",
        status: "ready",
      },
      health: async () => ({ ok: true, detail: "Running" }),
      image: vi.fn((_req, ctx) => {
        expect(ctx.signal?.aborted).toBe(false);
        return pending;
      }),
    };
    const spy = vi.spyOn(registry, "getProvider").mockReturnValue(fakeProvider);

    try {
      const promise = generateImage("Image: Scene 1", { prompt: "a fox", aspectRatio: "16:9" });
      expect(useJobs.getState().jobs[0].state).toBe("running");
      expect(useJobs.getState().jobs[0].message).toBe("Submitting…");

      // Switch language while the job is running
      useSettings.getState().setLanguage("vi");
      await i18n.changeLanguage("vi");
      expect(useJobs.getState().jobs[0].state).toBe("running");

      resolveImage({ items: [{ mime: "image/png", url: "https://example.com/fox.png" }] });
      const assets = await promise;

      expect(assets).toHaveLength(1);
      expect(useJobs.getState().jobs[0].state).toBe("done");
      expect(useJobs.getState().jobs[0].message).toBe("Xong");
    } finally {
      spy.mockRestore();
    }
  });
});
