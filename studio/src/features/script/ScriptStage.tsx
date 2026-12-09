import { ScissorsLineDashed, Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useRun } from "@/lib/useRun";
import { generateText } from "@/services/generate";
import { useProject } from "@/store/project";
import { ProviderPicker } from "../settings/ProviderPicker";
import { parseScenes } from "../workflow/parseScenes";
import { SCRIPT_SYSTEM, SPLIT_SYSTEM, scriptPrompt } from "../workflow/prompts";
import { StageFrame } from "../workflow/StageFrame";

export function ScriptStage() {
  const { t } = useTranslation();
  const { project, patch, replaceScenes, setStage } = useProject();
  const write = useRun();
  const split = useRun();

  const onWrite = () =>
    write.run(async () => {
      const text = await generateText(t("script.jobWrite"), { system: SCRIPT_SYSTEM, prompt: scriptPrompt(project) });
      patch({ script: text });
    });

  const onSplit = () =>
    split.run(async () => {
      if (project.scenes.length && !confirm(t("script.confirmReplaceScenes", { count: project.scenes.length }))) return;
      const text = await generateText(t("script.jobSplit"), { system: SPLIT_SYSTEM, prompt: project.script, temperature: 0.3 });
      replaceScenes(parseScenes(text));
      setStage("storyboard");
    });

  return (
    <StageFrame
      id="script"
      actions={
        <>
          <ProviderPicker cap="text" />
          <Button variant="default" onClick={onWrite} disabled={write.busy}>
            <Sparkles /> {write.busy ? t("script.writing") : t("script.writeFromIdea")}
          </Button>
          <Button onClick={onSplit} disabled={split.busy || !project.script.trim()}>
            <ScissorsLineDashed /> {split.busy ? t("script.splitting") : t("script.splitIntoScenes")}
          </Button>
        </>
      }
    >
      <div className="h-full p-4">
        <Textarea
          className="h-full min-h-full font-mono text-[13px]"
          placeholder={t("script.placeholder")}
          value={project.script}
          onChange={(e) => patch({ script: e.target.value })}
        />
      </div>
    </StageFrame>
  );
}
