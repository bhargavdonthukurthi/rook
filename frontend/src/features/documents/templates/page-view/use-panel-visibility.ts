import { useCallback, useState } from "react";

/** Which of the editor's side panels (Tools on the left, Inspector on the right) are shown; both are by default. */
export interface PanelVisibility {
  tools: boolean;
  inspector: boolean;
}

export const PANELS_DEFAULT: PanelVisibility = { tools: true, inspector: true };

/** One choice per person, kept in this browser only. */
export const panelsKey = (userId: number | null): string =>
  `solohq-template-panels:${userId ?? "none"}`;

function read(key: string): PanelVisibility {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(key) ?? "null");
    if (stored && typeof stored === "object") {
      const { tools, inspector } = stored as Partial<PanelVisibility>;
      return {
        tools: typeof tools === "boolean" ? tools : PANELS_DEFAULT.tools,
        inspector:
          typeof inspector === "boolean" ? inspector : PANELS_DEFAULT.inspector,
      };
    }
  } catch {
    // Storage can be blocked (private window, site data off) or hold something else: both panels show.
  }
  return PANELS_DEFAULT;
}

function write(key: string, value: PanelVisibility): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // The choice still holds for this visit.
  }
}

/** The side panels' visibility, remembered per user in localStorage (never throwing when it is blocked). */
export function usePanelVisibility(userId: number | null): {
  panels: PanelVisibility;
  setTools: (shown: boolean) => void;
  setInspector: (shown: boolean) => void;
  /** Focus hides both panels; leaving it shows both. */
  setFocus: (focus: boolean) => void;
} {
  const key = panelsKey(userId);
  const [panels, setPanels] = useState(() => read(key));
  const change = useCallback(
    (patch: Partial<PanelVisibility>) => {
      const next = { ...panels, ...patch };
      setPanels(next);
      write(key, next);
    },
    [key, panels],
  );
  return {
    panels,
    setTools: useCallback((tools: boolean) => change({ tools }), [change]),
    setInspector: useCallback(
      (inspector: boolean) => change({ inspector }),
      [change],
    ),
    setFocus: useCallback(
      (focus: boolean) => change({ tools: !focus, inspector: !focus }),
      [change],
    ),
  };
}
