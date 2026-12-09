// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/i18n";
import { useSettings } from "@/store/settings";
import { makeScene } from "@/store/project";
import { generateSceneImage } from "./ImagesStage";

describe("generateSceneImage", () => {
  beforeEach(async () => {
    localStorage.clear();
    useSettings.setState({ baseUrls: {}, language: "en", theme: "system" });
    await i18n.changeLanguage("en");
  });

  it("throws an English error including scene title when imagePrompt and description are empty", async () => {
    const scene = makeScene({ title: "Fox Intro", imagePrompt: "", description: "" });
    await expect(generateSceneImage(scene)).rejects.toThrow('Scene "Fox Intro" has no image prompt');
  });
});
