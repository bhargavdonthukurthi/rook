import type { ChangeEvent, FC } from "react";
import { Eye, EyeOff, GripVertical, ArrowUp, ArrowDown } from "lucide-react";
import { Button, Input } from "../../../../design-system";
import "../studio/studio.css";
import type { DynamicTableBlock, TableColumnDef } from "../types/template-schema";

export interface TableColumnManagerProps {
  block: DynamicTableBlock;
  onChange: (patch: Partial<DynamicTableBlock>) => void;
}

export const TableColumnManager: FC<TableColumnManagerProps> = ({
  block,
  onChange,
}) => {
  const columns = block.columns;

  const toggleVisibility = (colId: string) => {
    const updated = columns.map((col) =>
      col.id === colId ? { ...col, visible: !col.visible } : col,
    );
    onChange({ columns: updated });
  };

  const updateColumn = (colId: string, patch: Partial<TableColumnDef>) => {
    const updated = columns.map((col) =>
      col.id === colId ? { ...col, ...patch } : col,
    );
    onChange({ columns: updated });
  };

  const moveColumn = (fromIndex: number, toIndex: number) => {
    if (toIndex < 0 || toIndex >= columns.length) return;
    const next = [...columns];
    const [moved] = next.splice(fromIndex, 1);
    if (moved) {
      next.splice(toIndex, 0, moved);
      onChange({ columns: next });
    }
  };

  return (
    <div className="table-col-mgr">
      <div className="table-col-mgr-title">
        Table Columns ({columns.length})
      </div>
      <div className="table-col-mgr-list">
        {columns.map((col, idx) => (
          <div
            key={col.id}
            className={`table-col-item ${col.visible ? "" : "is-hidden"}`}
          >
            <div
              className="table-col-drag"
              title="Drag to reorder"
            >
              <GripVertical size={16} />
            </div>

            <div className="table-col-arrows">
              <Button
                type="button"
                aria-label="Move column up"
                disabled={idx === 0}
                onClick={() => moveColumn(idx, idx - 1)}
                className="table-col-arrow-btn"
                title="Move column up"
              >
                <ArrowUp size={14} />
              </Button>
              <Button
                type="button"
                aria-label="Move column down"
                disabled={idx === columns.length - 1}
                onClick={() => moveColumn(idx, idx + 1)}
                className="table-col-arrow-btn"
                title="Move column down"
              >
                <ArrowDown size={14} />
              </Button>
            </div>

            <Input
              type="text"
              value={col.label}
              onChange={(e: ChangeEvent<HTMLInputElement>) =>
                updateColumn(col.id, { label: e.target.value })
              }
              className="table-col-label-input"
            />

            <div className="table-col-pct-wrap">
              <Input
                type="number"
                value={col.widthPct}
                min={2}
                max={100}
                onChange={(e: ChangeEvent<HTMLInputElement>) =>
                  updateColumn(col.id, { widthPct: Number(e.target.value) })
                }
                className="table-col-pct-input"
              />
              <span className="table-col-pct-unit">%</span>
            </div>

            <Button
              type="button"
              aria-label={col.visible ? "Hide column" : "Show column"}
              onClick={() => toggleVisibility(col.id)}
              className={`table-col-vis-btn ${col.visible ? "" : "is-hidden"}`}
              title={col.visible ? "Hide column" : "Show column"}
            >
              {col.visible ? <Eye size={16} /> : <EyeOff size={16} />}
            </Button>
          </div>
        ))}
      </div>
    </div>
  );
};
