import { useCallback, useState } from "react";

/** One choice per person, kept in this browser only (the preview pane beside the sheet on or off). */
export const livePreviewKey = (userId: number | null): string =>
  `solohq-template-live-preview:${userId ?? "none"}`;

function read(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function write(key: string, on: boolean): void {
  try {
    if (on) window.localStorage.setItem(key, "1");
    else window.localStorage.removeItem(key);
  } catch {
    // Storage can be blocked (private window, site data off); the choice still holds for this visit.
  }
}

/** Whether the live PDF preview pane is on, remembered per user in localStorage (never throwing when it is blocked). */
export function useLivePreviewPreference(
  userId: number | null,
): [boolean, (on: boolean) => void] {
  const key = livePreviewKey(userId);
  const [on, setOn] = useState(() => read(key));
  const change = useCallback(
    (next: boolean) => {
      setOn(next);
      write(key, next);
    },
    [key],
  );
  return [on, change];
}
