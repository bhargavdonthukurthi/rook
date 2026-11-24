import { useState, type ReactNode } from "react";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useDndContext,
  useDroppable,
  useSensor,
  useSensors,
  type Active,
  type Announcements,
  type DragEndEvent,
  type DragStartEvent,
  type Over,
} from "@dnd-kit/core";
import { sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import type { TemplateLayoutSchema } from "../types/template-schema";
import { blockLabel, rowLabel } from "./block-catalog";
import { dropLineIndex, type DropOver, type DropSource } from "./studio-actions";

/** What a palette item adds: one block type, or a ready-made two-column row. */
export type PaletteItem =
  { kind: "block"; type: string } | { kind: "two_columns" };

export const TWO_COLUMN_ITEM: PaletteItem = { kind: "two_columns" };

export const END_DROP_ID = "studio-drop-end";
export const PALETTE_PREFIX = "palette:";

export function paletteId(item: PaletteItem): string {
  return `${PALETTE_PREFIX}${item.kind === "block" ? item.type : "two_columns"}`;
}

export function paletteLabel(item: PaletteItem): string {
  return item.kind === "block" ? blockLabel(item.type) : "2-column row";
}

/** The empty strip below the last row: dropping a palette item here adds it at the end. */
export function EndDropZone({ children }: { children?: ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: END_DROP_ID });
  return (
    <div
      ref={setNodeRef}
      className="studio-end-drop"
      data-over={isOver || undefined}
    >
      {children}
    </div>
  );
}

type DragData = { kind?: string; item?: PaletteItem } | undefined;

/** Where a drag would land if released now, and what it is. `null` while it is over nothing useful. */
export interface DropPlan {
  /** Row position: 0 above the first row, `rows.length` below the last. */
  index: number;
  source: DropSource;
}

/** The centre of the dragged thing on screen, which decides "above or below the row it is over". */
function pointerOf(active: Active): number | null {
  const moved = active.rect.current.translated;
  return moved ? moved.top + moved.height / 2 : null;
}

/**
 * What releasing `active` over `over` would do, from the rows' ids. Pure apart from reading the rects dnd-kit hands out,
 * so the insertion line, the announcement and the drop all use this one answer.
 */
export function planDrop(
  rowIds: readonly string[],
  active: Active,
  over: Over | null,
): DropPlan | null {
  if (!over) return null;
  const data = active.data.current as DragData;
  const palette = data?.kind === "palette" && !!data.item;
  const sourceIndex = rowIds.indexOf(String(active.id));
  if (!palette && sourceIndex < 0) return null;
  const source: DropSource = palette
    ? { kind: "palette" }
    : { kind: "row", index: sourceIndex };
  const target: DropOver | null =
    over.id === END_DROP_ID
      ? { kind: "end" }
      : rowIds.includes(String(over.id))
        ? {
            kind: "row",
            index: rowIds.indexOf(String(over.id)),
            top: over.rect.top,
            height: over.rect.height,
          }
        : null;
  if (!target) return null;
  const index = dropLineIndex(rowIds.length, source, target, pointerOf(active));
  return index === null ? null : { index, source };
}

/**
 * The row position (0..rows) the current drag would drop at, for drawing an insertion line, or `null` when nothing is
 * dragged or dropping would change nothing. Rows re-render while the pointer moves, so the line follows it.
 */
export function useDropLine(rowIds: readonly string[]): number | null {
  const { active, over } = useDndContext();
  return active ? (planDrop(rowIds, active, over)?.index ?? null) : null;
}

export interface StudioDndProviderProps {
  schema: TemplateLayoutSchema | undefined;
  readOnly?: boolean;
  onMoveRow: (fromIndex: number, toIndex: number) => void;
  onPaletteDrop: (item: PaletteItem, index: number) => void;
  children: ReactNode;
}

/**
 * One drag-and-drop context for the whole studio, so a block dragged from the Add tab can land on the sheet and a row
 * can be reordered by pointer or keyboard (Space to lift, arrow keys to move, Space to drop). Every measurement stays in
 * screen pixels; the canvas rows divide what they apply by the zoom of the sheet (see `SortableRow`).
 */
export function StudioDndProvider({
  schema,
  readOnly = false,
  onMoveRow,
  onPaletteDrop,
  children,
}: StudioDndProviderProps) {
  // What the floating label shows while something is dragged: a palette block, or the row being moved.
  const [carrying, setCarrying] = useState<string | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );
  const rows = schema?.rows ?? [];
  const rowIds = rows.map((row) => row.id);

  const describe = (id: string | number | undefined): string => {
    if (id === undefined) return "";
    const text = String(id);
    if (text.startsWith(PALETTE_PREFIX)) {
      const type = text.slice(PALETTE_PREFIX.length);
      return type === "two_columns" ? "2-column row" : blockLabel(type);
    }
    if (text === END_DROP_ID) return "the end of the page";
    const at = rows.findIndex((row) => row.id === text);
    return at >= 0 ? `row ${at + 1}, ${rowLabel(rows[at]!)}` : "";
  };

  /** "between row 2, Document title and row 3, Item table" in words. */
  const spot = (index: number): string => {
    const before = rows[index - 1];
    const after = rows[index];
    if (!before && !after) return "on the empty page";
    if (!before) return `at the top, above row 1, ${rowLabel(after!)}`;
    if (!after) return `at the end, below row ${index}, ${rowLabel(before)}`;
    return `between row ${index}, ${rowLabel(before)} and row ${index + 1}, ${rowLabel(after)}`;
  };

  const place = (active: Active, over: Over | null): string => {
    const plan = planDrop(rowIds, active, over);
    if (!plan) return "";
    if (plan.source.kind === "palette")
      return `Drop position: row ${plan.index + 1} of ${rows.length + 1}, ${spot(plan.index)}.`;
    // Moving a row down lands it one place above the line; moving it up, on it.
    const to = plan.index > plan.source.index ? plan.index : plan.index + 1;
    return `Drop position: row ${to} of ${rows.length}.`;
  };

  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${describe(active.id)}.`,
    onDragOver: ({ active, over }) => {
      const where = place(active, over);
      return where
        ? `${describe(active.id)}. ${where}`
        : over
          ? `${describe(active.id)} is over ${describe(over.id)}.`
          : undefined;
    },
    onDragEnd: ({ active, over }) => {
      const where = place(active, over);
      return where
        ? `Dropped ${describe(active.id)}. ${where.replace("Drop position", "Placed")}`
        : `Dropped ${describe(active.id)}; nothing changed.`;
    },
    onDragCancel: ({ active }) => `Cancelled moving ${describe(active.id)}.`,
  };

  const start = (event: DragStartEvent) => {
    const data = event.active.data.current as DragData;
    if (data?.kind === "palette" && data.item) {
      setCarrying(paletteLabel(data.item));
      return;
    }
    // A row is moved in the sheet's own (zoomed) space and only jumps from slot to slot; the label follows the pointer.
    const at = rows.findIndex((row) => row.id === event.active.id);
    setCarrying(at >= 0 ? `Row ${at + 1}: ${rowLabel(rows[at]!)}` : null);
  };

  const end = (event: DragEndEvent) => {
    setCarrying(null);
    if (readOnly) return;
    const { active, over } = event;
    const plan = planDrop(rowIds, active, over);
    if (!plan) return;
    if (plan.source.kind === "palette") {
      const data = active.data.current as DragData;
      if (data?.item) onPaletteDrop(data.item, plan.index);
      return;
    }
    const from = plan.source.index;
    onMoveRow(from, plan.index > from ? plan.index - 1 : plan.index);
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      accessibility={{ announcements }}
      onDragStart={start}
      onDragEnd={end}
      onDragCancel={() => setCarrying(null)}
    >
      {children}
      <DragOverlay dropAnimation={null}>
        {carrying ? <div className="studio-drag-ghost">{carrying}</div> : null}
      </DragOverlay>
    </DndContext>
  );
}
