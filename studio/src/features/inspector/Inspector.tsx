import { SlidersHorizontal } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Empty, PanelHeader } from "@/components/ui/misc";
import { Textarea } from "@/components/ui/textarea";
import { useProject } from "@/store/project";

/** Right panel: edit the selected scene's text and prompts. */
export function Inspector() {
  const { t } = useTranslation();
  const { project, selectedSceneId, updateScene } = useProject();
  const scene = project.scenes.find((s) => s.id === selectedSceneId);

  return (
    <div className="flex h-full flex-col bg-card">
      <PanelHeader title={t("inspector.title")} />
      {!scene ? (
        <Empty icon={<SlidersHorizontal className="size-6" />} title={t("inspector.emptyTitle")} hint={t("inspector.emptyHint")} />
      ) : (
        <div className="min-h-0 flex-1 space-y-3 overflow-auto p-3">
          <div>
            <Label>{t("inspector.sceneTitle")}</Label>
            <Input value={scene.title} onChange={(e) => updateScene(scene.id, { title: e.target.value })} />
          </div>
          <div>
            <Label>{t("inspector.durationSec")}</Label>
            <Input type="number" min={1} max={60} value={scene.durationSec}
              onChange={(e) => updateScene(scene.id, { durationSec: Math.max(1, Number(e.target.value) || 1) })} />
          </div>
          <div>
            <Label>{t("inspector.description")}</Label>
            <Textarea value={scene.description} onChange={(e) => updateScene(scene.id, { description: e.target.value })} />
          </div>
          <div>
            <Label>{t("inspector.narration")}</Label>
            <Textarea value={scene.narration} onChange={(e) => updateScene(scene.id, { narration: e.target.value })} />
          </div>
          <div>
            <Label>{t("inspector.imagePrompt")}</Label>
            <Textarea value={scene.imagePrompt} onChange={(e) => updateScene(scene.id, { imagePrompt: e.target.value })} />
          </div>
          <div>
            <Label>{t("inspector.motionPrompt")}</Label>
            <Textarea value={scene.motionPrompt} onChange={(e) => updateScene(scene.id, { motionPrompt: e.target.value })} />
          </div>
          {(scene.image || scene.video || scene.voice) && (
            <div className="space-y-1 text-[11px] text-muted-foreground">
              {scene.image && <div>{t("inspector.assetImage", { value: scene.image.path ?? scene.image.providerId ?? "" })}</div>}
              {scene.video && <div>{t("inspector.assetVideo", { value: scene.video.path ?? scene.video.providerId ?? "" })}</div>}
              {scene.voice && <div>{t("inspector.assetVoice", { value: scene.voice.path ?? scene.voice.providerId ?? "" })}</div>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
