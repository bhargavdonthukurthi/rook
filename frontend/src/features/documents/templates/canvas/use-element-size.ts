import { useEffect, useState, type RefObject } from "react";

/**
 * The layout size (offsetWidth/offsetHeight, so unaffected by CSS transforms) of an element, following changes.
 * `{0, 0}` until measured, and always where there is no ResizeObserver (tests).
 */
export function useElementSize(ref: RefObject<HTMLElement | null>): {
  width: number;
  height: number;
} {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const read = () =>
      setSize((previous) =>
        previous.width === element.offsetWidth &&
        previous.height === element.offsetHeight
          ? previous
          : { width: element.offsetWidth, height: element.offsetHeight },
      );
    read();
    const observer = new ResizeObserver(read);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}
