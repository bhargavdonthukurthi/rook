/** How long a smooth scroll gets to start moving before it is repeated as an instant jump. */
export const SMOOTH_SCROLL_GRACE_MS = 250;

const reducedMotion = (): boolean => {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
};

/**
 * Scrolls `scroller` so that `target` is at its top. Smooth, except for a person who asked for less motion; and a smooth
 * scroll that has not moved at all a moment later (a pane that is hidden or throttled does not animate; some browsers
 * ignore the option) is repeated as an instant jump. Without `scrollTo` (older engines) the position is set directly.
 * Returns whether there was anything to scroll.
 */
export function scrollToPage(
  scroller: HTMLElement | null,
  target: Element | null,
): boolean {
  if (!scroller || !target) return false;
  const top = Math.max(
    0,
    Math.round(
      scroller.scrollTop +
        target.getBoundingClientRect().top -
        scroller.getBoundingClientRect().top,
    ),
  );
  const jump = () => {
    if (typeof scroller.scrollTo === "function")
      scroller.scrollTo({ top, behavior: "auto" });
    else scroller.scrollTop = top;
  };
  if (reducedMotion() || typeof scroller.scrollTo !== "function") {
    jump();
    return true;
  }
  const from = scroller.scrollTop;
  try {
    scroller.scrollTo({ top, behavior: "smooth" });
  } catch {
    jump();
    return true;
  }
  if (Math.abs(top - from) > 1)
    window.setTimeout(() => {
      if (Math.abs(scroller.scrollTop - from) < 1) jump();
    }, SMOOTH_SCROLL_GRACE_MS);
  return true;
}
