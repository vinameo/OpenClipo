/**
 * fetch() that works for AI providers from the desktop app.
 * In Tauri we use the Rust HTTP client (plugin-http): no CORS limits, and the
 * allowed hosts are listed in src-tauri/capabilities/default.json.
 * In browser dev mode we fall back to window.fetch.
 */
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { isTauri } from "./tauri";

export async function httpFetch(input: string, init?: RequestInit): Promise<Response> {
  return isTauri() ? tauriFetch(input, init) : fetch(input, init);
}

export class HttpError extends Error {
  constructor(public status: number, public body: string, url: string) {
    super(`HTTP ${status} from ${new URL(url).host}: ${body.slice(0, 300)}`);
  }
}

export async function postJson<T>(url: string, body: unknown, headers: Record<string, string> = {}, signal?: AbortSignal): Promise<T> {
  const res = await httpFetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) throw new HttpError(res.status, await res.text(), url);
  return (await res.json()) as T;
}

export async function getJson<T>(url: string, headers: Record<string, string> = {}, signal?: AbortSignal): Promise<T> {
  const res = await httpFetch(url, { headers, signal });
  if (!res.ok) throw new HttpError(res.status, await res.text(), url);
  return (await res.json()) as T;
}
