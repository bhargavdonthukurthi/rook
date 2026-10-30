import { useLayoutEffect, useState, type CSSProperties, type RefObject } from "react";

/** The parts of a rectangle the placement needs (a `DOMRect` fits). */
export type AnchorBox = Pick<DOMRect, "top" | "bottom" | "left" | "right" | "width">;
export type ViewportSize = { width: number; height: number };

const GAP = 4;
const EDGE = 8;
const MIN_HEIGHT = 120;
const MAX_HEIGHT = 320;
/** Below this much room underneath, the list opens upwards when there is more room above. */
const FLIP_BELOW = 200;
/** A list wider than its anchor opens towards the left when it would run off the right edge. */
const WIDE_LIST = 280;

/**
 * Fixed-position style for a dropdown list under (or, when there is no room, above) its anchor. Pure so it can be
 * tested without a layout engine.
 */
export function placePopup(box: AnchorBox, viewport: ViewportSize): CSSProperties {
  const below = viewport.height - box.bottom - GAP * 2;
  const above = box.top - GAP * 2;
  const flip = below < FLIP_BELOW && above > below;
  const alignRight =
    box.left + Math.max(box.width, WIDE_LIST) > viewport.width - EDGE;
  return {
    position: "fixed",
    minWidth: box.width,
    maxHeight: Math.max(MIN_HEIGHT, Math.min(flip ? above : below, MAX_HEIGHT)),
    ...(flip
      ? { bottom: viewport.height - box.top + GAP }
      : { top: box.bottom + GAP }),
    ...(alignRight
      ? { right: Math.max(EDGE, viewport.width - box.right) }
      : { left: box.left }),
  };
}

/**
 * Inline style that keeps an open dropdown list next to its anchor. The list is positioned against the viewport, so a
 * scrolling parent (a table grid, a dialog body) never clips it; the position follows window resizes and any scroll.
 * Spread the result on the popup element (`style={placement}`); it is `undefined` until the first placement.
 */
export function usePopupPlacement(
  anchorRef: RefObject<HTMLElement | null>,
  open: boolean,
): CSSProperties | undefined {
  const [placement, setPlacement] = useState<CSSProperties>();
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const box = anchorRef.current?.getBoundingClientRect();
      if (!box) return;
      setPlacement(
        placePopup(box, { width: window.innerWidth, height: window.innerHeight }),
      );
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [anchorRef, open]);
  return placement;
}
