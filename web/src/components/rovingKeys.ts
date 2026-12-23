import type { KeyboardEvent } from "react";

/**
 * Keyboard for a tab list or radio group of buttons, as the ARIA patterns describe: the selected button
 * is the group's one Tab stop (give the others tabIndex -1), and the arrow keys, Home and End move to
 * another button and select it.
 */
export function rovingKeys(event: KeyboardEvent<HTMLElement>) {
  const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(":scope > [role=tab], :scope > [role=radio]")].filter(
    (b) => !b.disabled,
  );
  const at = items.indexOf(document.activeElement as HTMLButtonElement);
  const to = { ArrowLeft: at - 1, ArrowUp: at - 1, ArrowRight: at + 1, ArrowDown: at + 1, Home: 0, End: items.length - 1 }[event.key];
  if (at < 0 || to === undefined) return;
  event.preventDefault();
  const next = items[(to + items.length) % items.length]!;
  next.focus();
  next.click();
}
