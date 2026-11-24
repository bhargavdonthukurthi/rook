import {
  useLayoutEffect,
  useRef,
  type FocusEvent,
  type KeyboardEvent,
  type RefObject,
} from "react";

const FOCUSABLE = "button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled)";

/**
 * One tab stop for a toolbar of buttons (the WAI-ARIA toolbar pattern): Tab reaches the toolbar once, the left and
 * right arrow keys (and Home / End) move between its buttons. A row of the sheet has about ten controls, so without
 * this a keyboard user tabs ten times past every row. `preferred` is the button Tab lands on first.
 */
export function useRovingFocus(
  ref: RefObject<HTMLElement | null>,
  preferred?: string,
  /** True while something is being dragged: the arrow keys then belong to the drag. */
  paused = false,
) {
  const active = useRef<HTMLElement | null>(null);

  const items = (): HTMLElement[] =>
    ref.current ? [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)] : [];

  const apply = () => {
    const list = items();
    if (list.length === 0) return;
    const current =
      (active.current && list.includes(active.current) ? active.current : null) ??
      (preferred ? ref.current?.querySelector<HTMLElement>(preferred) : null) ??
      list[0]!;
    for (const element of list) element.tabIndex = element === current ? 0 : -1;
  };

  // After every render: buttons come and go (a split button, disabled ones) and drag attributes re-apply tabindex.
  useLayoutEffect(apply);

  return {
    onFocus: (event: FocusEvent<HTMLElement>) => {
      const target = event.target as HTMLElement;
      if (!items().includes(target)) return;
      active.current = target;
      apply();
    },
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (
        paused ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)
      )
        return;
      const list = items();
      const at = list.indexOf(event.target as HTMLElement);
      if (at < 0) return;
      event.preventDefault();
      const last = list.length - 1;
      const to =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? last
            : Math.min(last, Math.max(0, at + (event.key === "ArrowRight" ? 1 : -1)));
      list[to]?.focus();
    },
  };
}
