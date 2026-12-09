import { Clapperboard, Film, Image, Lightbulb, LayoutGrid, ScrollText, type LucideIcon } from "lucide-react";
import type { StageId } from "@/store/types";

export interface StageDef {
  id: StageId;
  icon: LucideIcon;
}

export const STAGES: StageDef[] = [
  { id: "idea", icon: Lightbulb },
  { id: "script", icon: ScrollText },
  { id: "storyboard", icon: LayoutGrid },
  { id: "images", icon: Image },
  { id: "motion", icon: Clapperboard },
  { id: "film", icon: Film },
];
