import { i18n } from "@/i18n";

/**
 * The common provider layer.
 *
 * Every AI service (cloud API or one of the local kits) implements AiProvider.
 * The UI only ever talks to this interface, so adding a new service means
 * writing one file in this folder and adding it to registry.ts.
 */
export type Capability = "text" | "image" | "video" | "speech" | "music";

export type ProviderKind = "cloud" | "local-kit";

export interface ProviderInfo {
  id: string;
  name: string;
  kind: ProviderKind;
  /** What the provider can do, with suggested model ids (the user can type others). */
  models: Partial<Record<Capability, string[]>>;
  needsKey: boolean;
  defaultBaseUrl: string;
  docsUrl?: string;
  /** "planned" providers are listed in Settings but not callable yet. */
  status: "ready" | "planned";
}

export interface ProviderContext {
  baseUrl: string;
  apiKey?: string | null;
  signal?: AbortSignal;
  onProgress?: (p: Progress) => void;
}

export interface Progress {
  message: string;
  /** 0..1 when known */
  ratio?: number;
}

export interface TextRequest {
  model: string;
  prompt: string;
  system?: string;
  temperature?: number;
}

export interface TextResult {
  text: string;
}

export type AspectRatio = "16:9" | "9:16" | "1:1" | "4:3" | "3:4";

export interface ImageRequest {
  model: string;
  prompt: string;
  aspectRatio: AspectRatio;
  count?: number;
}

export interface VideoRequest {
  model: string;
  prompt: string;
  aspectRatio: AspectRatio;
  /** Start frame: a URL or data: URL of an image. */
  imageUrl?: string;
  durationSec?: number;
}

export interface SpeechRequest {
  voice: string;
  text: string;
  model?: string;
}

/** A generated file. Exactly one of url / base64 is set. */
export interface MediaItem {
  mime: string;
  url?: string;
  base64?: string;
}

export interface MediaResult {
  items: MediaItem[];
  /** Provider-specific ids (job id, media id) kept for follow-up calls. */
  meta?: Record<string, unknown>;
}

export interface HealthResult {
  ok: boolean;
  detail: string;
}

export interface AiProvider {
  info: ProviderInfo;
  health(ctx: ProviderContext): Promise<HealthResult>;
  listModels?(ctx: ProviderContext): Promise<string[]>;
  text?(req: TextRequest, ctx: ProviderContext): Promise<TextResult>;
  image?(req: ImageRequest, ctx: ProviderContext): Promise<MediaResult>;
  video?(req: VideoRequest, ctx: ProviderContext): Promise<MediaResult>;
  speech?(req: SpeechRequest, ctx: ProviderContext): Promise<MediaResult>;
}

export function supports(p: AiProvider, cap: Capability): boolean {
  if (p.info.status !== "ready") return false;
  const fn = { text: p.text, image: p.image, video: p.video, speech: p.speech, music: undefined }[cap];
  return typeof fn === "function";
}

/** Poll until done, with a timeout. Used by async video/speech jobs. */
export async function pollUntil<T>(
  check: () => Promise<{ done: boolean; value?: T; message?: string; ratio?: number }>,
  ctx: ProviderContext,
  { intervalMs = 4000, timeoutMs = 15 * 60_000 } = {},
): Promise<T> {
  const start = Date.now();
  for (;;) {
    if (ctx.signal?.aborted) throw new DOMException("Cancelled", "AbortError");
    const r = await check();
    if (r.done) return r.value as T;
    ctx.onProgress?.({ message: r.message ?? i18n.t("providers.processing"), ratio: r.ratio });
    if (Date.now() - start > timeoutMs) throw new Error(i18n.t("errors.providerTimeout"));
    await new Promise((res) => setTimeout(res, intervalMs));
  }
}
