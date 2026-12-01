import { useEffect, useRef, useState, type MutableRefObject, type RefObject } from "react";
import type { PdfLayoutReport } from "../../../../document-engine/layout-report";
import type { TemplateLayoutSchema } from "../types/template-schema";
import { dropBoundaryAt, type BoundaryLine } from "./geometry";

export interface UsePaletteDropOptions {
  /** A block from the Add tab is being dragged right now. */
  active: boolean;
  schema: TemplateLayoutSchema;
  layout: PdfLayoutReport;
  /** CSS pixels per PDF point. */
  zoom: number;
  /** The page frames on screen, by page. */
  frames: RefObject<Map<number, HTMLElement>>;
  /** The page view's own element: a pointer outside it (over the palette, say) is not dropping on the pages. */
  root: RefObject<HTMLElement | null>;
  /** Receives the row position under the LAST pointer position (`null` when it is not over the pages). */
  targetRef?: MutableRefObject<number | null>;
}

/**
 * Where a block dragged from the palette lands, from the pointer itself. dnd-kit's collision lags the pointer by a
 * render, so after a fast jump (palette straight to the gap between two rows) its answer can be the row last passed.
 * This reads the pointer position of every move AND of the release (capture phase, so before dnd-kit ends the drag) and
 * takes the nearest row boundary of the page under it. Returns the line to draw; the position is in `targetRef`, which
 * the drop handler reads.
 */
export function usePaletteDrop({
  active,
  schema,
  layout,
  zoom,
  frames,
  root,
  targetRef,
}: UsePaletteDropOptions): BoundaryLine | null {
  const [line, setLine] = useState<BoundaryLine | null>(null);
  const latest = useRef({ schema, layout, zoom });
  useEffect(() => {
    latest.current = { schema, layout, zoom };
  });

  useEffect(() => {
    if (!active) return;
    const read = (event: PointerEvent) => {
      const bounds = root.current?.getBoundingClientRect();
      const inside =
        !!bounds &&
        event.clientX >= bounds.left &&
        event.clientX <= bounds.right &&
        event.clientY >= bounds.top &&
        event.clientY <= bounds.bottom;
      const current = latest.current;
      const found = inside
        ? dropBoundaryAt(
            frames.current,
            current.layout,
            current.schema,
            event.clientY,
            current.zoom,
          )
        : null;
      if (targetRef) targetRef.current = found?.index ?? null;
      setLine(found);
    };
    window.addEventListener("pointermove", read, true);
    window.addEventListener("pointerup", read, true);
    return () => {
      window.removeEventListener("pointermove", read, true);
      window.removeEventListener("pointerup", read, true);
      if (targetRef) targetRef.current = null;
      setLine(null);
    };
  }, [active, frames, root, targetRef]);

  return active ? line : null;
}
