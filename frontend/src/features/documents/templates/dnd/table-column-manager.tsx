import type { FC } from "react";
import { Eye, EyeOff, GripVertical, ArrowUp, ArrowDown } from "lucide-react";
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
    <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
      <div style={{ fontWeight: 700, fontSize: "13px", color: "#0F172A" }}>
        Table Columns ({columns.length})
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
        {columns.map((col, idx) => (
          <div
            key={col.id}
            style={{
              display: "flex",
              alignItems: "center",
              gap: "8px",
              padding: "6px 8px",
              borderRadius: "4px",
              border: "1px solid #E2E8F0",
              backgroundColor: col.visible ? "#FFFFFF" : "#F8FAFC",
              opacity: col.visible ? 1 : 0.6,
            }}
          >
            <div
              style={{ cursor: "grab", color: "#94A3B8" }}
              title="Drag to reorder"
            >
              <GripVertical size={16} />
            </div>

            <div style={{ display: "flex", gap: "2px" }}>
              <button
                type="button"
                aria-label="move-col-up"
                disabled={idx === 0}
                onClick={() => moveColumn(idx, idx - 1)}
                style={{
                  border: "none",
                  background: "none",
                  cursor: idx === 0 ? "default" : "pointer",
                  padding: "2px",
                  color: idx === 0 ? "#CBD5E1" : "#64748B",
                }}
                title="Move column up"
              >
                <ArrowUp size={14} />
              </button>
              <button
                type="button"
                aria-label="move-col-down"
                disabled={idx === columns.length - 1}
                onClick={() => moveColumn(idx, idx + 1)}
                style={{
                  border: "none",
                  background: "none",
                  cursor: idx === columns.length - 1 ? "default" : "pointer",
                  padding: "2px",
                  color: idx === columns.length - 1 ? "#CBD5E1" : "#64748B",
                }}
                title="Move column down"
              >
                <ArrowDown size={14} />
              </button>
            </div>

            <input
              type="text"
              value={col.label}
              onChange={(e) => updateColumn(col.id, { label: e.target.value })}
              style={{
                flex: 1,
                fontSize: "12px",
                border: "1px solid #CBD5E1",
                borderRadius: "3px",
                padding: "2px 6px",
              }}
            />

            <div style={{ display: "flex", alignItems: "center", gap: "2px" }}>
              <input
                type="number"
                value={col.widthPct}
                min={2}
                max={100}
                onChange={(e) =>
                  updateColumn(col.id, { widthPct: Number(e.target.value) })
                }
                style={{
                  width: "45px",
                  fontSize: "11px",
                  border: "1px solid #CBD5E1",
                  borderRadius: "3px",
                  padding: "2px 4px",
                  textAlign: "right",
                }}
              />
              <span style={{ fontSize: "10px", color: "#64748B" }}>%</span>
            </div>

            <button
              type="button"
              aria-label="toggle-col-vis"
              onClick={() => toggleVisibility(col.id)}
              style={{
                border: "none",
                background: "none",
                cursor: "pointer",
                padding: "4px",
                color: col.visible ? "#2563EB" : "#94A3B8",
              }}
              title={col.visible ? "Hide column" : "Show column"}
            >
              {col.visible ? <Eye size={16} /> : <EyeOff size={16} />}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
};
