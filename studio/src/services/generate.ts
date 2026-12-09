/**
 * The one place the UI calls AI. It picks the provider the project chose for a
 * capability, builds the context (base URL + key from the keychain), tracks the
 * call as a Job, and returns the result.
 */
import { i18n } from "@/i18n";
import { secrets } from "@/lib/tauri";
import { getProvider } from "@/providers/registry";
import type { AiProvider, ImageRequest, MediaResult, ProviderContext, SpeechRequest, TextRequest, VideoRequest } from "@/providers/types";
import { useJobs } from "@/store/jobs";
import { useProject } from "@/store/project";
import { useSettings } from "@/store/settings";
import type { AssetRef } from "@/store/types";

async function contextFor(p: AiProvider, signal: AbortSignal, onProgress: ProviderContext["onProgress"]): Promise<ProviderContext> {
  const baseUrl = useSettings.getState().baseUrls[p.info.id] || p.info.defaultBaseUrl;
  const apiKey = p.info.needsKey ? await secrets.get(p.info.id) : null;
  if (p.info.needsKey && !apiKey) throw new Error(i18n.t("errors.missingApiKey", { name: p.info.name }));
  return { baseUrl, apiKey, signal, onProgress };
}

async function tracked<T>(label: string, p: AiProvider, run: (ctx: ProviderContext) => Promise<T>): Promise<T> {
  const jobs = useJobs.getState();
  const job = jobs.start(label, p.info.id);
  try {
    const ctx = await contextFor(p, job.controller.signal, (pr) => jobs.update(job.id, { message: pr.message, ratio: pr.ratio }));
    const out = await run(ctx);
    jobs.update(job.id, { state: "done", message: i18n.t("jobs.done"), ratio: 1 });
    return out;
  } catch (e) {
    const cancelled = e instanceof DOMException && e.name === "AbortError";
    jobs.update(job.id, { state: cancelled ? "cancelled" : "error", message: e instanceof Error ? e.message : String(e) });
    throw e;
  }
}

function choice(cap: "text" | "image" | "video" | "speech") {
  const c = useProject.getState().project.providers[cap];
  if (!c) throw new Error(i18n.t("errors.noProviderSelected", { cap }));
  const p = getProvider(c.providerId);
  return { p, model: c.model };
}

export async function generateText(label: string, req: Omit<TextRequest, "model">): Promise<string> {
  const { p, model } = choice("text");
  if (!p.text) throw new Error(i18n.t("errors.unsupportedText", { name: p.info.name }));
  return (await tracked(label, p, (ctx) => p.text!({ ...req, model }, ctx))).text;
}

export async function generateImage(label: string, req: Omit<ImageRequest, "model">): Promise<AssetRef[]> {
  const { p, model } = choice("image");
  if (!p.image) throw new Error(i18n.t("errors.unsupportedImage", { name: p.info.name }));
  return toAssets(await tracked(label, p, (ctx) => p.image!({ ...req, model }, ctx)), p.info.id);
}

export async function generateVideo(label: string, req: Omit<VideoRequest, "model">): Promise<AssetRef[]> {
  const { p, model } = choice("video");
  if (!p.video) throw new Error(i18n.t("errors.unsupportedVideo", { name: p.info.name }));
  return toAssets(await tracked(label, p, (ctx) => p.video!({ ...req, model }, ctx)), p.info.id);
}

export async function generateSpeech(label: string, req: Omit<SpeechRequest, "model">): Promise<AssetRef[]> {
  const { p, model } = choice("speech");
  if (!p.speech) throw new Error(i18n.t("errors.unsupportedSpeech", { name: p.info.name }));
  return toAssets(await tracked(label, p, (ctx) => p.speech!({ ...req, model }, ctx)), p.info.id);
}

function toAssets(r: MediaResult, providerId: string): AssetRef[] {
  const createdAt = new Date().toISOString();
  return r.items.map((i) => ({
    mime: i.mime,
    url: i.url ?? (i.base64 ? `data:${i.mime};base64,${i.base64}` : undefined),
    providerId,
    createdAt,
  }));
}
