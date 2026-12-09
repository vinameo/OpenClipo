import { migrateLegacyStorage } from "./legacy";

if (typeof window !== "undefined" && typeof window.localStorage !== "undefined") {
  migrateLegacyStorage(window.localStorage);
}
