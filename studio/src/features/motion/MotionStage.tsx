import { Clapperboard, Mic, Sparkles, Video } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Empty } from "@/components/ui/misc";
import { i18n } from "@/i18n";
import { useRun } from "@/lib/useRun";
import { generateSpeech, generateVideo } from "@/services/generate";
import { useProject } from "@/store/project";
import type { Scene } from "@/store/types";
import { ProviderPicker } from "../settings/ProviderPicker";
import { SceneThumb } from "../storyboard/SceneThumb";
import { StageFrame } from "../workflow/StageFrame";

async function generateSceneVideo(scene: Scene) {
  const { project, updateScene } = useProject.getState();
  const [first] = await generateVideo(i18n.t("motion.jobVideoPrefix", { title: scene.title }), {
    prompt: scene.motionPrompt || scene.description,
    aspectRatio: project.aspectRatio,
    imageUrl: scene.image?.url,
    durationSec: scene.durationSec,
  });
  if (!first) throw new Error(i18n.t("errors.providerNoVideo"));
  updateScene(scene.id, { video: first });
}

async function generateSceneVoice(scene: Scene, voice: string) {
  if (!scene.narration.trim()) throw new Error(i18n.t("errors.noNarration", { scene: scene.title }));
  const [first] = await generateSpeech(i18n.t("motion.jobVoicePrefix", { title: scene.title }), { voice, text: scene.narration });
  if (first) useProject.getState().updateScene(scene.id, { voice: first });
}

function MotionRow({ scene, index, voice }: { scene: Scene; index: number; voice: string }) {
  const { t } = useTranslation();
  const ar = useProject((s) => s.project.aspectRatio);
  const selectScene = useProject((s) => s.selectScene);
  const v = useRun();
  const a = useRun();
  return (
    <div className="flex gap-3 rounded-lg border border-border bg-card p-2" onClick={() => selectScene(scene.id)}>
      <SceneThumb scene={scene} ar={ar} preferVideo className="w-64 shrink-0" />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex items-center gap-2">
          <span className="text-[11px] font-semibold text-muted-foreground">#{index + 1}</span>
          <span className="truncate font-medium">{scene.title}</span>
          {scene.video && <Badge variant="success">{t("motion.hasVideo")}</Badge>}
          {scene.voice && <Badge variant="primary">{t("motion.hasVoice")}</Badge>}
        </div>
        <p className="line-clamp-2 text-[12px] text-muted-foreground">{scene.motionPrompt || t("motion.noMotionPrompt")}</p>
        {scene.voice?.url && <audio src={scene.voice.url} controls className="h-8 w-full" />}
        <div className="mt-auto flex gap-2">
          <Button size="sm" disabled={v.busy} onClick={() => v.run(() => generateSceneVideo(scene))}>
            <Video /> {v.busy ? t("motion.generatingVideo") : scene.video ? t("motion.regenerateVideo") : t("motion.generateVideo")}
          </Button>
          <Button size="sm" disabled={a.busy || !voice} onClick={() => a.run(() => generateSceneVoice(scene, voice))}>
            <Mic /> {a.busy ? t("motion.generatingVoice") : t("motion.generateVoice")}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function MotionStage() {
  const { t } = useTranslation();
  const scenes = useProject((s) => s.project.scenes);
  const [voice, setVoice] = useState("LuLu voice v1");
  const all = useRun();
  const missing = scenes.filter((s) => !s.video);

  return (
    <StageFrame
      id="production"
      actions={
        <>
          <ProviderPicker cap="video" />
          <ProviderPicker cap="speech" />
          <Input className="h-7 w-36" value={voice} onChange={(e) => setVoice(e.target.value)} title={t("motion.voiceTitle")} />
          <Button variant="default" disabled={all.busy || missing.length === 0} onClick={() => all.run(async () => { for (const s of missing) await generateSceneVideo(s); })}>
            <Sparkles /> {t("motion.generateMissingVideos", { count: missing.length })}
          </Button>
        </>
      }
    >
      {scenes.length === 0 ? (
        <Empty icon={<Clapperboard className="size-8" />} title={t("motion.emptyTitle")} />
      ) : (
        <div className="space-y-2 p-4">
          {scenes.map((s, i) => (
            <MotionRow key={s.id} scene={s} index={i} voice={voice} />
          ))}
        </div>
      )}
    </StageFrame>
  );
}
