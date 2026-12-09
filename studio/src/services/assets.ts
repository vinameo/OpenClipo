/**
 * Bring generated files into the project folder and build the final film with ffmpeg (Rust side).
 */
import { convertFileSrc } from "@tauri-apps/api/core";
import { i18n } from "@/i18n";
import { httpFetch } from "@/lib/http";
import { core, isTauri } from "@/lib/tauri";
import { useProject } from "@/store/project";
import type { AssetRef, Scene } from "@/store/types";

const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "video/mp4": "mp4", "audio/wav": "wav", "audio/mpeg": "mp3" };

async function bytesOf(a: AssetRef): Promise<Uint8Array> {
  if (a.url?.startsWith("data:")) {
    const b64 = a.url.slice(a.url.indexOf(",") + 1);
    return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  }
  if (!a.url) throw new Error(i18n.t("errors.assetNoUrl"));
  const res = await httpFetch(a.url);
  if (!res.ok) throw new Error(i18n.t("errors.assetDownloadHttp", { status: res.status }));
  return new Uint8Array(await res.arrayBuffer());
}

/** Download one asset into <project>/assets/<kind>/ and point the scene at the local file. */
export async function saveAsset(scene: Scene, field: "image" | "video" | "voice"): Promise<AssetRef | undefined> {
  const { project, updateScene } = useProject.getState();
  const a = scene[field];
  if (!a || a.path) return a;
  if (!isTauri() || !project.root) throw new Error(i18n.t("errors.saveProjectFirstAction"));
  const dir = field === "image" ? "images" : field === "video" ? "video" : "audio";
  const rel = `assets/${dir}/${scene.id}-${Date.now()}.${EXT[a.mime] ?? "bin"}`;
  const path = await core.writeAsset(project.root, rel, await bytesOf(a));
  const saved: AssetRef = { ...a, path, url: convertFileSrc(path), base64: undefined };
  updateScene(scene.id, { [field]: saved });
  return saved;
}

/** Make every scene a clip (video, or still image held for durationSec) and join them. */
export async function exportFilm(onStep: (msg: string) => void): Promise<string> {
  const { project } = useProject.getState();
  if (!project.root) throw new Error(i18n.t("errors.saveProjectFirst"));
  await core.ffmpegInfo();
  const clips: string[] = [];
  for (const [i, s] of project.scenes.entries()) {
    onStep(i18n.t("jobs.exportPreparingScene", { index: i + 1, total: project.scenes.length }));
    const video = await saveAsset(s, "video");
    if (video?.path) {
      clips.push(await core.makePreview(video.path, `${project.root}/renders/clip-${i}.mp4`));
      continue;
    }
    const image = await saveAsset(s, "image");
    if (!image?.path) throw new Error(i18n.t("errors.sceneMissingMedia", { index: i + 1 }));
    clips.push(await core.imageToClip(image.path, s.durationSec, `${project.root}/renders/clip-${i}.mp4`));
  }
  onStep(i18n.t("jobs.exportConcatenating"));
  return core.concatClips(clips, `${project.root}/renders/film-${Date.now()}.mp4`);
}
