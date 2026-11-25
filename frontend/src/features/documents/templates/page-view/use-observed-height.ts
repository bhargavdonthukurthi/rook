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
