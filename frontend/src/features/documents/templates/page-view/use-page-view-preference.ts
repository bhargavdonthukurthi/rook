import { useCallback, useState } from "react";

/**
 * Whether the page view (the real PDF as the editing surface) is on when a person has not chosen yet. It is the default
 * since the browser checks (rounds 1 to 3); the classic canvas stays one click away in the Editing view toggle.
 */
export const PAGE_VIEW_DEFAULT = false;

/** One choice per person, kept in this browser only. Stored as "page" or "classic"; absent means the default. */
export const pageViewKey = (userId: number | null): string =>
  `solohq-template-page-view:${userId ?? "none"}`;

function read(key: string): boolean {
  try {
    const stored = window.localStorage.getItem(key);
    if (stored === "page") return true;
    if (stored === "classic") return false;
  } catch {
    // Storage can be blocked (private window, site data off): the default applies.
  }
  return PAGE_VIEW_DEFAULT;
}

function write(key: string, on: boolean): void {
  try {
    window.localStorage.setItem(key, on ? "page" : "classic");
  } catch {
    // The choice still holds for this visit.
  }
}

/** The editing view, remembered per user in localStorage (never throwing when it is blocked). */
export function usePageViewPreference(
  userId: number | null,
): [boolean, (on: boolean) => void] {
  const key = pageViewKey(userId);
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
