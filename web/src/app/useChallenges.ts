// Challenges: awarded when an outcome, a crash or a measured fix meets one, with a notice for each.
import { useCallback, useRef } from "react";
import { CHALLENGES } from "../learn/challenges";
import type { CheckContext } from "../learn/outcome";
import type { Progress } from "../learn/progress";
import type { Notify } from "./useToasts";

/** Returns judge(ctx): award every challenge ctx satisfies that was not already completed. */
export function useChallenges(completed: Progress["challenges"], unlock: (ids: string[]) => void, notify: Notify) {
  const completedRef = useRef(completed);
  completedRef.current = completed;

  return useCallback(
    (ctx: CheckContext) => {
      const fresh = CHALLENGES.filter((c) => !(c.id in completedRef.current) && c.check(ctx));
      if (!fresh.length) return;
      // Record them now, so a second check before the next render does not award them again.
      completedRef.current = { ...completedRef.current, ...Object.fromEntries(fresh.map((c) => [c.id, Date.now()])) };
      unlock(fresh.map((c) => c.id));
      notify(...fresh.map((c) => ({ title: `Challenge complete: ${c.title}`, body: c.goal })));
    },
    [unlock, notify],
  );
}
