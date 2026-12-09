import { Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/field";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useRun } from "@/lib/useRun";
import type { AspectRatio } from "@/providers/types";
import { generateText } from "@/services/generate";
import { useProject } from "@/store/project";
import { ProviderPicker } from "../settings/ProviderPicker";
import { IDEA_SYSTEM } from "../workflow/prompts";
import { StageFrame } from "../workflow/StageFrame";

export function IdeaStage() {
  const { t } = useTranslation();
  const { project, patch, setStage } = useProject();
  const { busy, run } = useRun();

  const develop = () =>
    run(async () => {
      const text = await generateText(t("idea.jobDevelop"), { system: IDEA_SYSTEM, prompt: project.idea.brief });
      patch({ idea: { ...useProject.getState().project.idea, expanded: text } });
    });

  return (
    <StageFrame id="idea" actions={<ProviderPicker cap="text" />}>
      <div className="mx-auto grid max-w-5xl gap-4 p-4 lg:grid-cols-2">
        <div className="space-y-3">
          <div>
            <Label>{t("idea.yourIdea")}</Label>
            <Textarea
              className="min-h-48"
              placeholder={t("idea.briefPlaceholder")}
              value={project.idea.brief}
              onChange={(e) => patch({ idea: { ...project.idea, brief: e.target.value } })}
            />
          </div>
          <div className="flex items-end gap-2">
            <div className="w-40">
              <Label>{t("idea.aspectRatio")}</Label>
              <Select value={project.aspectRatio} onChange={(e) => patch({ aspectRatio: e.target.value as AspectRatio })}>
                <option value="16:9">{t("idea.ratio16x9")}</option>
                <option value="9:16">{t("idea.ratio9x16")}</option>
                <option value="1:1">{t("idea.ratio1x1")}</option>
              </Select>
            </div>
            <Button variant="default" disabled={busy || !project.idea.brief.trim()} onClick={develop}>
              <Sparkles /> {busy ? t("idea.writing") : t("idea.developBtn")}
            </Button>
          </div>
        </div>
        <div>
          <Label>{t("idea.aiExpanded")}</Label>
          <Textarea
            className="min-h-80"
            placeholder={t("idea.expandedPlaceholder")}
            value={project.idea.expanded}
            onChange={(e) => patch({ idea: { ...project.idea, expanded: e.target.value } })}
          />
          <div className="mt-2 flex justify-end">
            <Button onClick={() => setStage("script")} disabled={!project.idea.expanded}>
              {t("idea.nextToScript")}
            </Button>
          </div>
        </div>
      </div>
    </StageFrame>
  );
}
