import { useCallback, useSyncExternalStore } from "react";

/** Breakpoints of the design standard (tokens: md 840, lg 1100). */
export const WIDE_QUERY = "(min-width: 1100px)";
export const MEDIUM_QUERY = "(min-width: 840px)";

/** Whether a media query matches now, following changes. False where there is no `matchMedia`. */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const media = window.matchMedia(query);
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => false,
  );
}
