import { useState } from "react";

/** Wrap an async action: tracks busy state; errors are already shown in the Jobs bar. */
export function useRun() {
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      console.error(e);
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
}
