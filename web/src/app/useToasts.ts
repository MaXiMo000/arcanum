// Short notices in a corner of the page, until the visitor dismisses them.
import { useCallback, useRef, useState } from "react";
import type { Toast } from "../components/Toasts";

export type Notify = (...notes: Omit<Toast, "id">[]) => void;

export function useToasts() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const ids = useRef(0);
  const notify: Notify = useCallback(
    (...notes) => setToasts((all) => [...all, ...notes.map((note) => ({ ...note, id: ++ids.current }))]),
    [],
  );
  const dismiss = useCallback((id: number) => setToasts((all) => all.filter((t) => t.id !== id)), []);
  return { toasts, notify, dismiss };
}
