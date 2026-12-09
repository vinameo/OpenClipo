import { App } from "@/app/App";
import { useThemeSync } from "@/lib/theme";

export function Root() {
  useThemeSync();
  return <App />;
}
