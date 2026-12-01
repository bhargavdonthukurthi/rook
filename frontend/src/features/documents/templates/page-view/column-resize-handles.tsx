import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  KEY_STEP_PCT,
  KEY_STEP_SHIFT_PCT,
  boundariesOf,
  boundaryLeftPx,
  handleValues,
  pctOfPixels,
  printedColumns,
  resizeBoundary,
  type ColumnWidth,
  type ResizableTable,
} from "./column-resize-geometry";
import "./column-resize-handles.css";

/** Where the table sits on this page, in points from the page's top left. */
export interface TableSpan {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ColumnResizeHandlesProps {
  block: ResizableTable;
  span: TableSpan;
  /** CSS pixels per PDF point. */
  zoom: number;
  /**
   * Applies new widths for the printed columns. `source` merges the edits of one gesture into one undo step: a pointer drag
   * has a source of its own (starting `drag:`), the keyboard one shared by presses close together.
   */
  onResize: (widths: ColumnWidth[], source: string) => void;
  announce?: (text: string) => void;
}

/** The column's name for a person: its heading, else "Column 3". */
const nameOf = (block: ResizableTable, id: string, index: number): string => {
  const column = block.columns.find((c) => c.id === id);
  const text =
    block.type === "dynamic_table"
      ? ((column as { header?: string } | undefined)?.header?.trim() || column?.label.trim())
      : column?.label.trim();
  return text || `Column ${index + 1}`;
};

/** A source of its own for each drag, so one drag is one undo step and the next is another. */
const nextDragSource = (() => {
  let serial = 0;
  return (blockId: string) => `drag:col-resize:${blockId}:${++serial}`;
})();

/**
 * Drag handles on the column boundaries of the selected table, drawn over the page. Moving one changes the two columns
 * beside it (their sum stays, neither goes under 5% of the table) and edits the design live, so the page redraws through its
 * usual route; a whole drag is one undo step. Each handle is a focusable vertical separator whose value is the left
 * column's width as a percent of the table: the arrow keys move it by 1% (Shift: 5%). Escape during a drag puts the widths
 * back. The handles' places come from the stored percentages, which are the shares the engine prints (a column the engine
 * has to widen to fit its longest word can end up a little off the line).
 */
export function ColumnResizeHandles({ block, span, zoom, onResize, announce }: ColumnResizeHandlesProps) {
  const columns = printedColumns(block);
  const boundaries = boundariesOf(columns);
  const [dragging, setDragging] = useState<number | null>(null);
  const latest = useRef({ columns, span, zoom, onResize, announce, block });
  useEffect(() => {
    latest.current = { columns, span, zoom, onResize, announce, block };
  });
  const stop = useRef<(() => void) | null>(null);
  // A drag in progress ends with the handles (the table was deselected, or the page left).
  useEffect(() => () => stop.current?.(), []);

  const say = (index: number, next: ColumnWidth[]) => {
    const now = handleValues(next, index).now;
    const { block: current } = latest.current;
    latest.current.announce?.(
      `${nameOf(current, next[index]!.id, index)} is now ${now} percent of the table.`,
    );
  };

  const begin = (event: ReactPointerEvent<HTMLElement>, index: number) => {
    if (event.button !== 0 || event.isPrimary === false) return;
    // The handle is not part of the block below it: pressing it selects and moves nothing else.
    event.preventDefault();
    event.stopPropagation();
    stop.current?.();
    const source = nextDragSource(latest.current.block.id);
    const base = latest.current.columns;
    const startX = event.clientX;
    let pending: ColumnWidth[] | null = null;
    let applied: ColumnWidth[] = base;
    let frame = 0;
    const flush = () => {
      if (!pending) return;
      const next = pending;
      pending = null;
      applied = next;
      latest.current.onResize(next, source);
    };
    const finish = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key);
      if (frame) window.cancelAnimationFrame(frame);
      frame = 0;
      stop.current = null;
      setDragging(null);
    };
    const move = (moved: PointerEvent) => {
      const { span: where, zoom: scale } = latest.current;
      const next = resizeBoundary(base, index, pctOfPixels(moved.clientX - startX, where, scale));
      if (next === applied && !pending) return;
      pending = next;
      // Leading edge now, then at most once a frame: the drag follows the pointer without redrawing faster than it can.
      if (!frame) {
        flush();
        frame = window.requestAnimationFrame(() => {
          frame = 0;
          flush();
        });
      }
    };
    const up = () => {
      flush();
      if (applied !== base) say(index, applied);
      finish();
    };
    // Cancelling puts the columns back (the merged edit then reads as no change).
    const cancel = () => {
      pending = null;
      if (applied !== base) latest.current.onResize(base, source);
      finish();
    };
    const key = (pressed: globalThis.KeyboardEvent) => {
      if (pressed.key !== "Escape") return;
      pressed.preventDefault();
      cancel();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key);
    stop.current = finish;
    setDragging(index);
  };

  const keyDown = (event: KeyboardEvent<HTMLElement>, index: number) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    // The row and canvas shortcuts must not also see an arrow key meant for this handle.
    event.stopPropagation();
    const step = event.shiftKey ? KEY_STEP_SHIFT_PCT : KEY_STEP_PCT;
    const current = latest.current;
    const next = resizeBoundary(current.columns, index, event.key === "ArrowLeft" ? -step : step);
    if (next === current.columns) return;
    current.onResize(next, `col-resize:${current.block.id}`);
    say(index, next);
  };

  return (
    <>
      {boundaries.map((pct, index) => {
        const { now, min, max } = handleValues(columns, index);
        const left = nameOf(block, columns[index]!.id, index);
        const right = nameOf(block, columns[index + 1]!.id, index + 1);
        return (
          // A focusable separator is the WAI-ARIA window splitter pattern: it takes pointer and key input.
          // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
          <div
            key={`${columns[index]!.id}|${columns[index + 1]!.id}`}
            role="separator"
            aria-orientation="vertical"
            aria-label={`Width of ${left}, between ${left} and ${right}`}
            aria-valuenow={now}
            aria-valuemin={min}
            aria-valuemax={max}
            aria-valuetext={`${now} percent`}
            // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
            tabIndex={0}
            className="page-column-handle"
            data-testid="column-resize-handle"
            data-column-index={index}
            data-dragging={dragging === index || undefined}
            style={
              {
                left: boundaryLeftPx(span, pct, zoom),
                top: span.y * zoom,
                height: span.h * zoom,
              } as CSSProperties
            }
            onPointerDown={(event) => begin(event, index)}
            onKeyDown={(event) => keyDown(event, index)}
            // A click on the handle is not a click on the table beneath it.
            onClick={(event) => event.stopPropagation()}
          />
        );
      })}
    </>
  );
}
