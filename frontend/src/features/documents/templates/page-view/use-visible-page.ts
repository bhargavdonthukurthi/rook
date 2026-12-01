import { useEffect, useRef, type RefObject } from "react";

/** The canvas pane scrolls the pages; its edges are the viewport the page most in view is measured against. */
const SCROLLER_SELECTOR = ".studio-canvas-scroll";
const THRESHOLDS = Array.from({ length: 21 }, (_, step) => step / 20);

/** How much of the page is on screen: the height of its visible part, else the visible share of its height. */
function visibleHeight(entry: IntersectionObserverEntry): number {
  const height = entry.intersectionRect?.height;
  if (typeof height === "number" && Number.isFinite(height)) return height;
  return entry.intersectionRatio * (entry.boundingClientRect?.height ?? 1);
}

/**
 * Tells which page is most in view while the pages scroll, so the toolbar's "Page N of M" follows the scroll position
 * (an IntersectionObserver on the page frames). Reports 1-based page numbers, only when the answer changes; on a tie
 * the earlier page wins. Where there is no IntersectionObserver nothing is reported.
 */
export function useVisiblePage({
  root,
  frames,
  pageCount,
  onChange,
}: {
  root: RefObject<HTMLElement | null>;
  frames: RefObject<Map<number, HTMLElement>>;
  pageCount: number;
  onChange?: (page: number) => void;
}) {
  const report = useRef(onChange);
  useEffect(() => {
    report.current = onChange;
  });

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined" || !report.current) return;
    const visible = new Map<number, number>();
    const pageOf = new Map<Element, number>();
    let last = 0;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const page = pageOf.get(entry.target);
          if (page === undefined) continue;
          visible.set(page, entry.isIntersecting ? visibleHeight(entry) : 0);
        }
        let best = -1;
        let most = 0;
        for (const [page, height] of visible)
          if (height > most || (height === most && height > 0 && page < best)) {
            best = page;
            most = height;
          }
        if (best >= 0 && best + 1 !== last) {
          last = best + 1;
          report.current?.(last);
        }
      },
      {
        root: root.current?.closest(SCROLLER_SELECTOR) ?? null,
        threshold: THRESHOLDS,
      },
    );
    for (const [page, element] of frames.current) {
      pageOf.set(element, page);
      observer.observe(element);
    }
    return () => observer.disconnect();
  }, [root, frames, pageCount]);
}
