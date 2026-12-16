// The crash demo: pull the plug on the engine mid-write, then show what recovery brought back.
import { useCallback, useState, type RefObject } from "react";
import { api, ApiError, type CrashSummary, type EngineState } from "../api";
import type { CheckContext } from "../learn/outcome";

interface Options {
  idRef: RefObject<string | null>;
  state: EngineState | null;
  refresh: () => Promise<void>;
  /** The event feed's side of the demo: the overlay's phases follow the crash and recovery events. */
  startCrash: () => void;
  clearCrash: () => void;
  judge: (ctx: CheckContext) => void;
}

export function useCrashDemo({ idRef, state, refresh, startCrash, clearCrash, judge }: Options) {
  const [open, setOpen] = useState(false);
  const [summary, setSummary] = useState<CrashSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  const crash = useCallback(async (): Promise<CrashSummary | null> => {
    const id = idRef.current;
    if (!id) return null;
    setSummary(null);
    setError(null);
    setOpen(true);
    startCrash();
    try {
      const result = await api.crash(id, true);
      setSummary(result);
      judge({ outcome: null, crash: result, state, earlier: () => undefined });
      return result;
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "the crash demo failed");
      clearCrash();
      return null;
    } finally {
      void refresh();
    }
  }, [idRef, state, refresh, startCrash, clearCrash, judge]);

  const close = useCallback(() => {
    setOpen(false);
    clearCrash();
  }, [clearCrash]);

  return { open, summary, error, crash, close };
}
