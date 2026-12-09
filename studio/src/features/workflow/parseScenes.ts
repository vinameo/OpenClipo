import { i18n } from "@/i18n";
import { makeScene } from "@/store/project";
import type { Scene } from "@/store/types";

/**
 * Parse the scene list an LLM returned. Models often wrap JSON in ```json fences
 * or add a sentence before it, so take the outermost [...] block.
 */
export function parseScenes(text: string): Scene[] {
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start < 0 || end <= start) throw new Error(i18n.t("errors.scenesNotJson"));
  const raw = JSON.parse(text.slice(start, end + 1)) as unknown;
  if (!Array.isArray(raw)) throw new Error(i18n.t("errors.scenesNotArray"));
  return raw.map((r, i) => {
    const o = (r ?? {}) as Record<string, unknown>;
    const str = (k: string) => (typeof o[k] === "string" ? (o[k] as string) : "");
    const dur = Number(o.durationSec);
    return makeScene({
      title: str("title") || i18n.t("defaults.sceneN", { n: i + 1 }),
      description: str("description"),
      narration: str("narration"),
      imagePrompt: str("imagePrompt"),
      motionPrompt: str("motionPrompt"),
      durationSec: Number.isFinite(dur) && dur > 0 ? Math.min(Math.max(dur, 2), 20) : 5,
    });
  });
}
