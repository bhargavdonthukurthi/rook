import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import type { PdfLayoutReport } from "../../../../document-engine/layout-report";
import { rowLabel } from "../studio/block-catalog";
import type { TemplateLayoutSchema } from "../types/template-schema";
import { moveTarget, nearestBoundary, type BoundaryLine } from "./geometry";

/** The pointer must travel this far (CSS pixels) before a press on a region becomes a drag (a click stays a click). */
export const DRAG_THRESHOLD_PX = 5;

export interface UseRowDragOptions {
  /** False for a read-only template, or one with a single row (nothing to reorder). */
  enabled: boolean;
  schema: TemplateLayoutSchema;
  layout: PdfLayoutReport;
  /** CSS pixels per PDF point. */
  zoom: number;
  /** The page frames on screen, by page: where the pointer is on which page. */
  frames: RefObject<Map<number, HTMLElement>>;
  /** Applies the move (the editor's own move-row command, one undo step). */
  onMoveRow: (from: number, to: number) => void;
  announce?: (text: string) => void;
}

export interface RowDrag {
  /** The row being dragged (after the pointer has moved past the threshold). */
  rowId: string | null;
  /** Where the dragged row would land; `null` when dropping it would change nothing. */
  line: BoundaryLine | null;
  /** Press on a region of this row: becomes a drag when the pointer moves. */
  begin: (event: ReactPointerEvent<HTMLElement>, rowId: string) => void;
  /** True once, right after a drag ended: the click the browser sends after the release must not select anything. */
  consumeClick: () => boolean;
}

/** Which page frame a screen point is on (the nearest one above or below when it is between pages) and the point's y in points. */
function pageAt(
  frames: Map<number, HTMLElement>,
  clientY: number,
  zoom: number,
): { page: number; y: number } | null {
  let best: { page: number; y: number; distance: number } | null = null;
  for (const [page, element] of frames) {
    const rect = element.getBoundingClientRect();
    const distance =
      clientY < rect.top
        ? rect.top - clientY
        : clientY > rect.bottom
          ? clientY - rect.bottom
          : 0;
    if (!best || distance < best.distance)
      best = { page, y: (clientY - rect.top) / zoom, distance };
  }
  return best ? { page: best.page, y: best.y } : null;
}

/**
 * Reordering by dragging a region of the page with the pointer. A press on any region of a row, moved past
 * `DRAG_THRESHOLD_PX`, shows an insertion line at the row boundary nearest the pointer (from the row regions of the layout
 * report) and, on release, applies the move. Escape cancels. Keyboard users reorder with Alt+Up and Alt+Down instead.
 */
export function useRowDrag({
  enabled,
  schema,
  layout,
  zoom,
  frames,
  onMoveRow,
  announce,
}: UseRowDragOptions): RowDrag {
  const [rowId, setRowId] = useState<string | null>(null);
  const [line, setLine] = useState<BoundaryLine | null>(null);
  const suppress = useRef(false);
  const stop = useRef<(() => void) | null>(null);
  // The latest of everything a drag in progress reads, so a design that changes under the pointer is not read stale.
  const latest = useRef({ schema, layout, zoom, onMoveRow, announce });
  useEffect(() => {
    latest.current = { schema, layout, zoom, onMoveRow, announce };
  });
  // A drag in progress ends with the view.
  useEffect(() => () => stop.current?.(), []);

  const begin = useCallback(
    (event: ReactPointerEvent<HTMLElement>, id: string) => {
      if (!enabled || event.button !== 0 || event.isPrimary === false) return;
      stop.current?.();
      suppress.current = false;
      const from = latest.current.schema.rows.findIndex((row) => row.id === id);
      if (from < 0 || latest.current.schema.rows.length < 2) return;
      const origin = { x: event.clientX, y: event.clientY };
      let active = false;
      let target: BoundaryLine | null = null;

      const finish = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", cancel);
        window.removeEventListener("keydown", key);
        stop.current = null;
        setRowId(null);
        setLine(null);
      };
      const move = (moved: PointerEvent) => {
        if (!active) {
          if (
            Math.hypot(moved.clientX - origin.x, moved.clientY - origin.y) <
            DRAG_THRESHOLD_PX
          )
            return;
          active = true;
          setRowId(id);
        }
        const current = latest.current;
        const at = pageAt(frames.current, moved.clientY, current.zoom);
        const nearest = at
          ? nearestBoundary(current.layout, current.schema, at.page, at.y)
          : null;
        // Only a boundary that would change something draws a line; the last one stays while the pointer is between pages.
        if (nearest) target = nearest;
        const would = target ? moveTarget(from, target.index) : null;
        setLine(target && would !== null ? target : null);
      };
      const up = () => {
        const wasActive = active;
        const current = latest.current;
        const to = target ? moveTarget(from, target.index) : null;
        finish();
        if (!wasActive) return;
        // The browser still sends a click for this press; it must not select the row under the release.
        suppress.current = true;
        window.setTimeout(() => {
          suppress.current = false;
        }, 0);
        if (to !== null) {
          const row = current.schema.rows[from];
          current.onMoveRow(from, to);
          if (row)
            current.announce?.(
              `${rowLabel(row)} moved from position ${from + 1} to ${to + 1}.`,
            );
        }
      };
      const cancel = () => finish();
      const key = (pressed: KeyboardEvent) => {
        if (pressed.key === "Escape") finish();
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", cancel);
      window.addEventListener("keydown", key);
      stop.current = finish;
    },
    [enabled, frames],
  );

  const consumeClick = useCallback(() => {
    const was = suppress.current;
    suppress.current = false;
    return was;
  }, []);

  return { rowId, line, begin, consumeClick };
}
