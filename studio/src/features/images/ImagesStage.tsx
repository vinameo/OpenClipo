import { ImageIcon, Sparkles, Wand2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/misc";
import { i18n } from "@/i18n";
import { cn } from "@/lib/utils";
import { useRun } from "@/lib/useRun";
import { generateImage } from "@/services/generate";
import { useProject } from "@/store/project";
import type { Scene } from "@/store/types";
import { ProviderPicker } from "../settings/ProviderPicker";
import { SceneThumb } from "../storyboard/SceneThumb";
import { StageFrame } from "../workflow/StageFrame";

export async function generateSceneImage(scene: Scene) {
  const { project, updateScene } = useProject.getState();
  const prompt = scene.imagePrompt || scene.description;
  if (!prompt.trim()) throw new Error(i18n.t("errors.noImagePrompt", { scene: scene.title }));
  const [first] = await generateImage(i18n.t("images.jobPrefix", { title: scene.title }), { prompt, aspectRatio: project.aspectRatio });
  if (!first) throw new Error(i18n.t("errors.providerNoImage"));
  updateScene(scene.id, { image: first });
}

function ImageCard({ scene, index }: { scene: Scene; index: number }) {
  const { t } = useTranslation();
  const { project, selectedSceneId, selectScene } = useProject();
  const { busy, run } = useRun();
  return (
    <div
      onClick={() => selectScene(scene.id)}
      className={cn("rounded-lg border bg-card p-2", selectedSceneId === scene.id ? "border-primary" : "border-border")}
    >
      <div className="mb-1.5 flex items-center gap-1.5">
        <span className="text-[11px] font-semibold text-muted-foreground">#{index + 1}</span>
        <span className="flex-1 truncate font-medium">{scene.title}</span>
      </div>
      <SceneThumb scene={scene} ar={project.aspectRatio} className={busy ? "animate-pulse" : undefined} />
      <Button size="sm" className="mt-2 w-full" disabled={busy} onClick={(e) => { e.stopPropagation(); void run(() => generateSceneImage(scene)); }}>
        <Wand2 /> {busy ? t("images.generating") : scene.image ? t("images.regenerate") : t("images.generate")}
      </Button>
    </div>
  );
}

export function ImagesStage() {
  const { t } = useTranslation();
  const scenes = useProject((s) => s.project.scenes);
  const all = useRun();
  const missing = scenes.filter((s) => !s.image);

  return (
    <StageFrame
      id="images"
      actions={
        <>
          <ProviderPicker cap="image" />
          <Button variant="default" disabled={all.busy || missing.length === 0} onClick={() => all.run(async () => { for (const s of missing) await generateSceneImage(s); })}>
            <Sparkles /> {t("images.generateMissing", { count: missing.length })}
          </Button>
        </>
      }
    >
      {scenes.length === 0 ? (
        <Empty icon={<ImageIcon className="size-8" />} title={t("images.emptyTitle")} hint={t("images.emptyHint")} />
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-3 p-4">
          {scenes.map((s, i) => (
            <ImageCard key={s.id} scene={s} index={i} />
          ))}
        </div>
      )}
    </StageFrame>
  );
}
