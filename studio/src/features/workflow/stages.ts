import { Clapperboard, Image, LayoutGrid, Lightbulb, ScrollText, type LucideIcon } from "lucide-react";
import type { StageId } from "@/store/types";

export interface StageDef {
  id: StageId;
  icon: LucideIcon;
}

/**
 * Canonical 5-step workflow (change 0001). Until change 0006 replaces the
 * legacy stage views, `assets` renders the old ImagesStage and `production`
 * renders the old FilmStage (see App.tsx); MotionStage is reachable only
 * through the production view mapping there.
 */
export const STAGES: StageDef[] = [
  { id: "idea", icon: Lightbulb },
  { id: "script", icon: ScrollText },
  { id: "assets", icon: Image },
  { id: "storyboard", icon: LayoutGrid },
  { id: "production", icon: Clapperboard },
];
