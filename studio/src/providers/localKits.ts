/**
 * Providers for the three local kits already in /Users/.../OpenClipo:
 *   flowkit         (Google Flow via Chrome extension)  http://127.0.0.1:8776
 *   gemini-kit      (gemini.google.com via extension)   http://127.0.0.1:8775
 *   voice-colab-kit (OmniVoice TTS on Colab T4, Rust)    http://127.0.0.1:8777
 *
 * Each kit runs its own FastAPI server; the Studio only calls its REST API.
 * Flow responses are raw Google payloads, so media URLs are found by walking the JSON.
 */
import { i18n } from "@/i18n";
import { getJson, postJson } from "@/lib/http";
import { pollUntil, type AiProvider, type AspectRatio, type MediaItem } from "./types";

/** Walk any JSON and collect http(s) URLs that look like images or video. */
export function findMediaUrls(data: unknown, kind: "image" | "video"): string[] {
  const out = new Set<string>();
  const keyHint = kind === "video" ? /video|fifeurl|servingurl/i : /image|fifeurl|servingurl|url/i;
  const walk = (v: unknown, key = "") => {
    if (typeof v === "string") {
      if (/^https?:\/\//.test(v) && (keyHint.test(key) || (kind === "video" ? /\.mp4(\?|$)/ : /\.(png|jpe?g|webp)(\?|$)/).test(v))) out.add(v);
    } else if (Array.isArray(v)) v.forEach((x) => walk(x, key));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, k);
  };
  walk(data);
  return [...out];
}

const FLOW_IMAGE_AR: Record<AspectRatio, string> = {
  "16:9": "IMAGE_ASPECT_RATIO_LANDSCAPE",
  "4:3": "IMAGE_ASPECT_RATIO_LANDSCAPE",
  "9:16": "IMAGE_ASPECT_RATIO_PORTRAIT",
  "3:4": "IMAGE_ASPECT_RATIO_PORTRAIT",
  "1:1": "IMAGE_ASPECT_RATIO_SQUARE",
};
const FLOW_VIDEO_AR = (ar: AspectRatio) => (ar === "9:16" || ar === "3:4" ? "VIDEO_ASPECT_RATIO_PORTRAIT" : "VIDEO_ASPECT_RATIO_LANDSCAPE");

export const flowkit: AiProvider = {
  info: {
    id: "flowkit",
    name: "FlowKit (Google Flow)",
    kind: "local-kit",
    needsKey: false,
    defaultBaseUrl: "http://127.0.0.1:8776",
    status: "ready",
    models: { image: ["default"], video: ["omni_flash", "veo"] },
  },
  async health(ctx) {
    const r = await getJson<Record<string, unknown>>(`${ctx.baseUrl}/api/flow/status`, {}, ctx.signal);
    const connected = Boolean(r.connected ?? r.extension_connected ?? r.ok);
    return {
      ok: connected,
      detail: connected ? i18n.t("providers.flowkit.extConnected") : i18n.t("providers.flowkit.extNotConnected"),
    };
  },
  async image(req, ctx) {
    const data = await postJson<unknown>(
      `${ctx.baseUrl}/api/flow/generate-image`,
      {
        prompt: req.prompt,
        aspect_ratio: FLOW_IMAGE_AR[req.aspectRatio],
        count: req.count ?? 1,
        ...(req.model !== "default" ? { image_model: req.model } : {}),
      },
      {},
      ctx.signal,
    );
    return { items: findMediaUrls(data, "image").map((url) => ({ mime: "image/png", url })), meta: { raw: data } };
  },
  async video(req, ctx) {
    const submit = await postJson<{
      flowkitPolling?: { workflows?: unknown[]; operations?: unknown[]; project_id?: string };
    }>(
      `${ctx.baseUrl}/api/flow/generate-video-omni-text`,
      { prompt: req.prompt, duration_s: req.durationSec ?? 8, aspect_ratio: FLOW_VIDEO_AR(req.aspectRatio) },
      {},
      ctx.signal,
    );
    const directUrls = findMediaUrls(submit, "video");
    if (directUrls.length) {
      return { items: directUrls.map((url) => ({ mime: "video/mp4", url })), meta: { submit } };
    }
    const workflows = submit.flowkitPolling?.workflows ?? [];
    const operations = submit.flowkitPolling?.operations ?? [];
    const project_id = submit.flowkitPolling?.project_id ?? "";
    if (!workflows.length && !operations.length) {
      throw new Error(i18n.t("errors.flowkitNoPolling"));
    }
    const urls = await pollUntil<string[]>(async () => {
      const s = await postJson<unknown>(
        `${ctx.baseUrl}/api/flow/check-status`,
        workflows.length ? { workflows, project_id } : { operations, project_id },
        {},
        ctx.signal,
      );
      const found = findMediaUrls(s, "video");
      return found.length ? { done: true, value: found } : { done: false, message: i18n.t("providers.flowkit.renderingVideo") };
    }, ctx);
    return { items: urls.map((url) => ({ mime: "video/mp4", url })), meta: { workflows, operations } };
  },
};

export const geminiKit: AiProvider = {
  info: {
    id: "gemini-kit",
    name: "Gemini Kit (gemini.google.com)",
    kind: "local-kit",
    needsKey: false,
    defaultBaseUrl: "http://127.0.0.1:8775",
    status: "ready",
    models: { text: ["hydrogen"], image: ["hydrogen"] },
  },
  async health(ctx) {
    await getJson(`${ctx.baseUrl}/health`, {}, ctx.signal);
    return { ok: true, detail: i18n.t("providers.geminiKit.running") };
  },
  async text(req, ctx) {
    const r = await postJson<{ choices: { message: { content: string } }[] }>(
      `${ctx.baseUrl}/v1/chat/completions`,
      {
        model: req.model,
        thread_mode: "ephemeral",
        messages: [...(req.system ? [{ role: "system", content: req.system }] : []), { role: "user", content: req.prompt }],
      },
      {},
      ctx.signal,
    );
    return { text: r.choices[0]?.message.content ?? "" };
  },
  async image(req, ctx) {
    const data = await postJson<unknown>(
      `${ctx.baseUrl}/api/image/generate`,
      { prompt: req.prompt, model: req.model, aspect_ratio: req.aspectRatio, thread_mode: "ephemeral" },
      {},
      ctx.signal,
    );
    // gemini-kit stores images locally and serves them under /api/assets/...; absolute URLs pass through.
    const urls = findMediaUrls(data, "image").map((u) => (u.startsWith("/") ? `${ctx.baseUrl}${u}` : u));
    return { items: urls.map((url) => ({ mime: "image/png", url })), meta: { raw: data } };
  },
};

export const voiceKit: AiProvider = {
  info: {
    id: "voice-kit",
    name: "Voice Colab Kit (OmniVoice)",
    kind: "local-kit",
    needsKey: false,
    defaultBaseUrl: "http://127.0.0.1:8777",
    status: "ready",
    models: { speech: ["omnivoice"] },
  },
  async health(ctx) {
    await getJson(`${ctx.baseUrl}/health`, {}, ctx.signal);
    return { ok: true, detail: i18n.t("providers.voiceKit.running") };
  },
  async listModels(ctx) {
    const r = await getJson<
      { voices?: { voice_name?: string; name?: string }[] } | { voice_name?: string; name?: string }[]
    >(`${ctx.baseUrl}/api/voices`, {}, ctx.signal);
    const list = Array.isArray(r) ? r : (r.voices ?? []);
    return list.map((v) => v.voice_name ?? v.name ?? "").filter(Boolean);
  },
  async speech(req, ctx) {
    const job = await postJson<{ job_id: string; status_url: string; audio_url: string }>(
      `${ctx.baseUrl}/api/tts`,
      { voice_name: req.voice, text: req.text },
      {},
      ctx.signal,
    );
    await pollUntil<void>(async () => {
      const s = await getJson<{
        status: string;
        stage?: string;
        error?: string;
        error_message?: string;
      }>(`${ctx.baseUrl}/api/tts/${job.job_id}`, {}, ctx.signal);
      const st = s.status.toLowerCase();
      if (st === "failed") throw new Error(s.error_message ?? s.error ?? i18n.t("errors.ttsFailed"));
      return { done: st === "completed" || st === "done", message: i18n.t("providers.voiceKit.progress", { stage: s.stage ?? s.status }) };
    }, ctx, { intervalMs: 5000 });
    const audioUrl = job.audio_url.startsWith("/") ? `${ctx.baseUrl}${job.audio_url}` : job.audio_url;
    const item: MediaItem = { mime: "audio/mpeg", url: audioUrl };
    return { items: [item], meta: { jobId: job.job_id } };
  },
};
