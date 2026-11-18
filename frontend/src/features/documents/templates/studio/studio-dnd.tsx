import { useState, type ReactNode } from "react";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type DragStartEvent,
  type Modifier,
} from "@dnd-kit/core";
import { sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import type { TemplateLayoutSchema } from "../types/template-schema";
import { blockLabel, rowLabel } from "./block-catalog";
import { dropIndex } from "./studio-actions";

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

export interface StudioDndProviderProps {
  schema: TemplateLayoutSchema | undefined;
  /** Zoom of the sheet: a dragged row follows the pointer on screen, so its movement is divided by this. */
  scale: number;
  readOnly?: boolean;
  onMoveRow: (fromIndex: number, toIndex: number) => void;
  onPaletteDrop: (item: PaletteItem, index: number) => void;
  children: ReactNode;
}

/**
 * One drag-and-drop context for the whole studio, so a block dragged from the Add tab can land on the sheet and a row
 * can be reordered by pointer or keyboard (Space to lift, arrow keys to move, Space to drop).
 */
export function StudioDndProvider({
  schema,
  scale,
  readOnly = false,
  onMoveRow,
  onPaletteDrop,
  children,
}: StudioDndProviderProps) {
  const [carrying, setCarrying] = useState<PaletteItem | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );
  const rows = schema?.rows ?? [];

  const followScale: Modifier = ({ transform, active }) => {
    if (active?.data.current?.kind === "palette" || scale === 1 || scale <= 0)
      return transform;
    return { ...transform, x: transform.x / scale, y: transform.y / scale };
  };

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

  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${describe(active.id)}.`,
    onDragOver: ({ active, over }) =>
      over ? `${describe(active.id)} is over ${describe(over.id)}.` : undefined,
    onDragEnd: ({ active, over }) =>
      over
        ? `Dropped ${describe(active.id)} at ${describe(over.id)}.`
        : `Dropped ${describe(active.id)}.`,
    onDragCancel: ({ active }) => `Cancelled moving ${describe(active.id)}.`,
  };

  const start = (event: DragStartEvent) => {
    const data = event.active.data.current as
      { kind?: string; item?: PaletteItem } | undefined;
    setCarrying(data?.kind === "palette" && data.item ? data.item : null);
  };

  const end = (event: DragEndEvent) => {
    setCarrying(null);
    if (readOnly) return;
    const { active, over } = event;
    if (!over) return;
    const data = active.data.current as
      { kind?: string; item?: PaletteItem } | undefined;
    if (data?.kind === "palette" && data.item) {
      if (over.id === END_DROP_ID) {
        onPaletteDrop(data.item, rows.length);
        return;
      }
      const overIndex = rows.findIndex((row) => row.id === over.id);
      if (overIndex < 0) return;
      const moved = active.rect.current.translated;
      onPaletteDrop(
        data.item,
        dropIndex(
          overIndex,
          moved ? moved.top + moved.height / 2 : null,
          over.rect,
        ),
      );
      return;
    }
    if (active.id === over.id) return;
    const from = rows.findIndex((row) => row.id === active.id);
    const to = rows.findIndex((row) => row.id === over.id);
    if (from >= 0 && to >= 0) onMoveRow(from, to);
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[followScale]}
      accessibility={{ announcements }}
      onDragStart={start}
      onDragEnd={end}
      onDragCancel={() => setCarrying(null)}
    >
      {children}
      <DragOverlay dropAnimation={null}>
        {carrying ? (
          <div className="studio-drag-ghost">{paletteLabel(carrying)}</div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}
