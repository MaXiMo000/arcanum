// Keyboard behaviour shared by the modal dialogs: focus moves into a dialog when it opens and back to where it was
// when it closes, Tab and Shift+Tab cycle through the dialog's own controls, and Escape closes it.
import { useEffect, useRef, type RefObject } from "react";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * onClose: what Escape does, or null while the dialog cannot be closed.
 * first: a selector for the control to focus on opening; the dialog element itself by default.
 */
export function useModal(dialog: RefObject<HTMLElement | null>, onClose: (() => void) | null, first?: string) {
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const root = dialog.current;
    if (!root) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ((first && root.querySelector<HTMLElement>(first)) || root).focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        close.current?.();
        return;
      }
      if (e.key !== "Tab") return;
      const controls = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.getClientRects().length);
      const active = document.activeElement;
      const edge = e.shiftKey ? active === controls[0] || active === root : active === controls[controls.length - 1];
      if (edge || !controls.length || !root.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? controls[controls.length - 1] : controls[0])?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      opener?.focus();
    };
  }, [dialog, first]);
}
