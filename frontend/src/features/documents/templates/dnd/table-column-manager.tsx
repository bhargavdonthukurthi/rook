import type { ChangeEvent, FC } from "react";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type Modifier,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Eye, EyeOff, GripVertical, ArrowUp, ArrowDown } from "lucide-react";
import { Button, Input } from "../../../../design-system";
import { NumberInput } from "../studio/number-field";
import "../studio/studio.css";
import type { DynamicTableBlock, TableColumnDef } from "../types/template-schema";

export interface TableColumnManagerProps {
  block: DynamicTableBlock;
  onChange: (patch: Partial<DynamicTableBlock>) => void;
}

/** A column's name for buttons and announcements: its heading, or its position when the heading is empty. */
const columnName = (col: TableColumnDef, index: number): string =>
  col.label.trim() || `column ${index + 1}`;

/** The list only moves up and down. */
const lockToVertical: Modifier = ({ transform }) => ({ ...transform, x: 0 });

const ColumnItem: FC<{
  col: TableColumnDef;
  index: number;
  count: number;
  onMove: (from: number, to: number) => void;
  onUpdate: (colId: string, patch: Partial<TableColumnDef>) => void;
}> = ({ col, index, count, onMove, onUpdate }) => {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: col.id });
  const name = columnName(col, index);
  const number = index + 1;
  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.6 : undefined,
      }}
      className={`table-col-item ${col.visible ? "" : "is-hidden"}`}
    >
      <Button
        {...attributes}
        {...listeners}
        ref={setActivatorNodeRef}
        type="button"
        className="table-col-drag"
        aria-label={`Drag ${name} to reorder`}
        title="Drag to reorder (Space to lift, arrow keys to move)"
      >
        <GripVertical size={16} aria-hidden="true" />
      </Button>

      <div className="table-col-arrows">
        <Button
          type="button"
          aria-label={`Move ${name} up`}
          disabled={index === 0}
          onClick={() => onMove(index, index - 1)}
          className="table-col-arrow-btn"
          title={`Move ${name} up`}
        >
          <ArrowUp size={14} aria-hidden="true" />
        </Button>
        <Button
          type="button"
          aria-label={`Move ${name} down`}
          disabled={index === count - 1}
          onClick={() => onMove(index, index + 1)}
          className="table-col-arrow-btn"
          title={`Move ${name} down`}
        >
          <ArrowDown size={14} aria-hidden="true" />
        </Button>
      </div>

      <Input
        type="text"
        value={col.label}
        aria-label={`Column ${number} heading`}
        onChange={(e: ChangeEvent<HTMLInputElement>) =>
          onUpdate(col.id, { label: e.target.value })
        }
        className="table-col-label-input"
      />

      <div className="table-col-pct-wrap">
        <NumberInput
          label={`Column ${number} width`}
          unit="%"
          min={2}
          max={100}
          step={1}
          value={col.widthPct}
          onChange={(widthPct) => onUpdate(col.id, { widthPct })}
          className="table-col-pct-input"
        />
        <span className="table-col-pct-unit" aria-hidden="true">
          %
        </span>
      </div>

      <Button
        type="button"
        aria-label={col.visible ? `Hide ${name}` : `Show ${name}`}
        aria-pressed={!col.visible}
        onClick={() => onUpdate(col.id, { visible: !col.visible })}
        className={`table-col-vis-btn ${col.visible ? "" : "is-hidden"}`}
        title={col.visible ? `Hide ${name}` : `Show ${name}`}
      >
        {col.visible ? (
          <Eye size={16} aria-hidden="true" />
        ) : (
          <EyeOff size={16} aria-hidden="true" />
        )}
      </Button>
    </div>
  );
};

export const TableColumnManager: FC<TableColumnManagerProps> = ({
  block,
  onChange,
}) => {
  const columns = block.columns;
  // Its own drag context: the studio's context moves page rows, this one only reorders these columns.
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const updateColumn = (colId: string, patch: Partial<TableColumnDef>) => {
    const updated = columns.map((col) =>
      col.id === colId ? { ...col, ...patch } : col,
    );
    onChange({ columns: updated });
  };

  const moveColumn = (fromIndex: number, toIndex: number) => {
    if (toIndex < 0 || toIndex >= columns.length || fromIndex === toIndex)
      return;
    const next = [...columns];
    const [moved] = next.splice(fromIndex, 1);
    if (moved) {
      next.splice(toIndex, 0, moved);
      onChange({ columns: next });
    }
  };

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    moveColumn(
      columns.findIndex((col) => col.id === active.id),
      columns.findIndex((col) => col.id === over.id),
    );
  };

  const describe = (id: string | number): string => {
    const at = columns.findIndex((col) => col.id === id);
    const col = columns[at];
    return col ? `${columnName(col, at)}, column ${at + 1} of ${columns.length}` : "";
  };

  return (
    <div className="table-col-mgr">
      <div className="table-col-mgr-title">
        Table Columns ({columns.length})
      </div>
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        modifiers={[lockToVertical]}
        onDragEnd={onDragEnd}
        accessibility={{
          announcements: {
            onDragStart: ({ active }) => `Picked up ${describe(active.id)}.`,
            onDragOver: ({ active, over }) =>
              over ? `${describe(active.id)} is over ${describe(over.id)}.` : undefined,
            onDragEnd: ({ active, over }) =>
              over
                ? `Dropped ${describe(active.id)} at ${describe(over.id)}.`
                : `Dropped ${describe(active.id)}.`,
            onDragCancel: ({ active }) => `Cancelled moving ${describe(active.id)}.`,
          },
        }}
      >
        <SortableContext
          items={columns.map((col) => col.id)}
          strategy={verticalListSortingStrategy}
        >
          <div className="table-col-mgr-list">
            {columns.map((col, idx) => (
              <ColumnItem
                key={col.id}
                col={col}
                index={idx}
                count={columns.length}
                onMove={moveColumn}
                onUpdate={updateColumn}
              />
            ))}
          </div>
        </SortableContext>
      </DndContext>
    </div>
  );
};
