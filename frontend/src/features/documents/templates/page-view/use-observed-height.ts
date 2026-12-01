import { useEffect, useState } from "react";

/**
 * The height (CSS pixels, rounded up) of an element, following its size. 0 until the first observation, and always where
 * there is no ResizeObserver. Only the observer's callback sets it, so an element that is not there yet reads 0.
 */
export function useObservedHeight(element: HTMLElement | null): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    if (!element || typeof ResizeObserver === "undefined") return;
    const read = () => {
      const next = Math.ceil(element.getBoundingClientRect().height);
      setHeight((previous) => (previous === next ? previous : next));
    };
    const observer = new ResizeObserver(read);
    observer.observe(element);
    return () => {
      observer.disconnect();
      setHeight(0);
    };
  }, [element]);
  return height;
}

/** The editor's sticky save bar (the form's `.form-actions`) that the page view sits in, or null where there is none. */
export function findSaveBar(root: HTMLElement | null): HTMLElement | null {
  return root?.closest("form")?.querySelector<HTMLElement>(".form-actions") ?? null;
}

/**
 * How far (CSS pixels, rounded up) the bottom edge of an element sits above the bottom of the viewport: 0 while the
 * sticky save bar is stuck to the bottom of the screen, more once the page is scrolled to its very end and the bar rests
 * at its natural place above whatever the form has under it. The touch bar's dock adds this to the save bar's height so it
 * always sits on the bar's actual top edge and never over it. Follows scrolling (any scroller, captured on the window),
 * resizing and the element's own size; 0 until measured and where there is no element.
 */
export function useRestGapAboveViewport(element: HTMLElement | null): number {
  const [gap, setGap] = useState(0);
  useEffect(() => {
    if (!element) return;
    const read = () => {
      const viewport = document.documentElement.clientHeight;
      const next =
        viewport > 0
          ? Math.max(0, Math.ceil(viewport - element.getBoundingClientRect().bottom))
          : 0;
      setGap((previous) => (previous === next ? previous : next));
    };
    read();
    window.addEventListener("scroll", read, { capture: true, passive: true });
    window.addEventListener("resize", read);
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(read);
    observer?.observe(element);
    return () => {
      window.removeEventListener("scroll", read, { capture: true });
      window.removeEventListener("resize", read);
      observer?.disconnect();
      setGap(0);
    };
  }, [element]);
  return gap;
}
