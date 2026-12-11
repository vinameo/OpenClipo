import { useEffect, useState } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import { core, isTauri } from "@/lib/tauri";
import { FilmStage } from "@/features/film/FilmStage";
import { IdeaStage } from "@/features/idea/IdeaStage";
import { ImagesStage } from "@/features/images/ImagesStage";
import { Inspector } from "@/features/inspector/Inspector";
import { ScriptStage } from "@/features/script/ScriptStage";
import { SettingsDialog } from "@/features/settings/SettingsDialog";
import { Sidebar } from "@/features/sidebar/Sidebar";
import { StoryboardStage } from "@/features/storyboard/StoryboardStage";
import { Timeline } from "@/features/timeline/Timeline";
import { JobsBar } from "@/features/workflow/JobsBar";
import { initWorkspaceSync, useProject } from "@/store/project";
import { useSettings } from "@/store/settings";
import type { StageId } from "@/store/types";
import { TopBar } from "./TopBar";

/**
 * Canonical 5-step stages mapped to the legacy stage views until change
 * 0006 replaces them: `assets` -> ImagesStage, `production` -> FilmStage.
 */
const STAGE_VIEW: Record<StageId, () => React.JSX.Element> = {
  idea: IdeaStage,
  script: ScriptStage,
  assets: ImagesStage,
  storyboard: StoryboardStage,
  production: FilmStage,
};

const Handle = ({ v = false }: { v?: boolean }) => (
  <Separator className={v ? "h-px bg-border hover:bg-primary data-[separator=active]:bg-primary" : "w-px bg-border hover:bg-primary data-[separator=active]:bg-primary"} />
);

/**
 * Editor layout:
 * ┌──────────── top bar (steps) ────────────┐
 * │ sidebar │   current step    │ inspector │
 * │         ├───────────────────┤           │
 * │         │     timeline      │           │
 * └──────────── jobs / status ──────────────┘
 */
export function App() {
  const stage = useProject((s) => s.stage);
  const [settings, setSettings] = useState(false);
  const View = STAGE_VIEW[stage];

  useEffect(() => {
    if (!isTauri()) return;
    // Rust-owned settings (with one-time legacy migration) + workspace events.
    void useSettings
      .getState()
      .hydrate()
      .catch(console.error);
    initWorkspaceSync();
    void core.voiceServerInfo().then(
      (info) => {
        const current = useSettings.getState().baseUrls["voice-kit"];
        if (!current || current === "http://127.0.0.1:8890") {
          useSettings.getState().setBaseUrl("voice-kit", info.baseUrl);
        }
      },
      () => undefined,
    );
    void core.geminiServerInfo().then(
      (info) => {
        const current = useSettings.getState().baseUrls["gemini-kit"];
        if (!current || current === "http://127.0.0.1:8888") {
          useSettings.getState().setBaseUrl("gemini-kit", info.baseUrl);
        }
      },
      () => undefined,
    );
    void core.flowServerInfo().then(
      (info) => {
        const current = useSettings.getState().baseUrls["flowkit"];
        if (!current || current === "http://127.0.0.1:8100") {
          useSettings.getState().setBaseUrl("flowkit", info.baseUrl);
        }
      },
      () => undefined,
    );
  }, []);

  return (
    <div className="flex h-full flex-col">
      <TopBar onSettings={() => setSettings(true)} />
      <Group orientation="horizontal" className="min-h-0 flex-1">
        <Panel defaultSize={220} minSize={180} maxSize={360}>
          <Sidebar />
        </Panel>
        <Handle />
        <Panel minSize="30">
          <Group orientation="vertical">
            <Panel minSize="30">
              <View />
            </Panel>
            <Handle v />
            <Panel defaultSize={170} minSize={110} maxSize={400}>
              <Timeline />
            </Panel>
          </Group>
        </Panel>
        <Handle />
        <Panel defaultSize={300} minSize={240} maxSize={480}>
          <Inspector />
        </Panel>
      </Group>
      <JobsBar />
      {settings && <SettingsDialog onClose={() => setSettings(false)} />}
    </div>
  );
}
