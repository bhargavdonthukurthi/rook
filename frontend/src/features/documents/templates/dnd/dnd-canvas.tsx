import { useState, type FC } from "react";
import type { Organization } from "../../../../api/contracts";
import {
  DndContext,
  closestCenter,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  verticalListSortingStrategy,
  useSortable,
  arrayMove,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  GripVertical,
  Eye,
  EyeOff,
  Trash2,
  Plus,
  Columns,
  Scissors,
} from "lucide-react";
import type {
  LayoutGridRow,
  TemplateBlock,
  TemplateLayoutSchema,
} from "../types/template-schema";
import { AtomicBlockRenderer } from "../canvas/atomic-blocks";
import { AddBlockDrawer, type AddableBlockType } from "./add-block-drawer";
import { Button } from "../../../../design-system";
import "../studio/studio.css";
import "../canvas/templates-v2-print.css";

export interface DndCanvasContainerProps {
  schema: TemplateLayoutSchema;
  onChange: (schema: TemplateLayoutSchema) => void;
  selectedBlockId?: string | null;
  onSelectBlock: (blockId: string) => void;
  sampleMode?: boolean;
  scale?: number;
  organization?: Organization;
}

const SortableRow: FC<{
  row: LayoutGridRow;
  selectedBlockId?: string | null;
  onSelectBlock: (blockId: string) => void;
  onToggleVisibility: (rowId: string) => void;
  onDeleteRow: (rowId: string) => void;
  onSplitRow: (rowId: string) => void;
  schema: TemplateLayoutSchema;
  organization?: Organization;
}> = ({
  row,
  selectedBlockId,
  onSelectBlock,
  onToggleVisibility,
  onDeleteRow,
  onSplitRow,
  schema,
  organization,
}) => {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: row.id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.4 : row.visible ? 1 : 0.5,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`dnd-row-item ${row.visible ? "" : "is-hidden"}`}
    >
      {row.pageBreakBefore && (
        <div className="dnd-row-pagebreak">
          <Scissors size={12} />
          <span>--- Page Break Before This Section ---</span>
        </div>
      )}

      {/* Row Toolbar */}
      <div className="dnd-row-toolbar">
        <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
          <Button
            type="button"
            {...attributes}
            {...listeners}
            className="row-drag-handle dnd-row-tool-btn"
            title="Drag to reorder section"
            aria-label="Drag to reorder section"
          >
            <GripVertical size={16} />
          </Button>
          <span className="dnd-row-tag">
            {row.columns.map((c) => c.block.type).join(" + ")}
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
          {row.columns.length === 1 && (
            <Button
              type="button"
              onClick={() => onSplitRow(row.id)}
              className="dnd-row-tool-btn"
              title="Split into 2 columns (55% / 45%)"
              aria-label="Split row"
            >
              <Columns size={14} />
            </Button>
          )}

          <Button
            type="button"
            aria-label="toggle-visibility"
            onClick={() => onToggleVisibility(row.id)}
            className={`dnd-row-tool-btn ${row.visible ? "is-active" : ""}`}
            title={row.visible ? "Hide section" : "Show section"}
          >
            {row.visible ? <Eye size={15} /> : <EyeOff size={15} />}
          </Button>

          <Button
            type="button"
            aria-label="delete-row"
            onClick={() => onDeleteRow(row.id)}
            className="dnd-row-tool-btn is-danger"
            title="Delete section"
          >
            <Trash2 size={15} />
          </Button>
        </div>
      </div>

      {/* Row Columns */}
      <div style={{ display: "flex", padding: "10px", gap: "10px" }}>
        {row.columns.map((col) => {
          const isSelected = selectedBlockId === col.block.id;
          return (
            <div
              key={col.id}
              role="button"
              tabIndex={0}
              style={{ width: `${col.widthPct}%`, position: "relative" }}
              onClick={() => onSelectBlock(col.block.id)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSelectBlock(col.block.id);
                }
              }}
              className={`doc-block-wrapper ${isSelected ? "is-selected" : ""}`}
            >
              <AtomicBlockRenderer
                block={col.block}
                context={{ brand: schema.brandConfig, sampleMode: true, organization }}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
};

export const DndCanvasContainer: FC<DndCanvasContainerProps> = ({
  schema,
  onChange,
  selectedBlockId,
  onSelectBlock,
  scale = 1,
  organization,
}) => {
  const [addDrawerOpen, setAddDrawerOpen] = useState(false);

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 5,
      },
    }),
  );

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (over && active.id !== over.id) {
      const oldIndex = schema.rows.findIndex((r) => r.id === active.id);
      const newIndex = schema.rows.findIndex((r) => r.id === over.id);
      if (oldIndex !== -1 && newIndex !== -1) {
        const nextRows = arrayMove(schema.rows, oldIndex, newIndex);
        onChange({ ...schema, rows: nextRows });
      }
    }
  };

  const handleToggleVisibility = (rowId: string) => {
    const updated = schema.rows.map((r) =>
      r.id === rowId ? { ...r, visible: !r.visible } : r,
    );
    onChange({ ...schema, rows: updated });
  };

  const handleDeleteRow = (rowId: string) => {
    const updated = schema.rows.filter((r) => r.id !== rowId);
    onChange({ ...schema, rows: updated });
  };

  const handleSplitRow = (rowId: string) => {
    const updated = schema.rows.map((r) => {
      if (r.id === rowId && r.columns.length === 1 && r.columns[0]) {
        const firstCol = r.columns[0];
        return {
          ...r,
          columns: [
            { id: firstCol.id, widthPct: 55, block: firstCol.block },
            {
              id: `col_split_${Date.now()}`,
              widthPct: 45,
              block: {
                type: "key_value_grid" as const,
                id: `kv_split_${Date.now()}`,
                pairs: [
                  { label: "Ref", value: "{{doc.reference}}" },
                  { label: "Date", value: "{{doc.issue_date}}" },
                ],
              },
            },
          ],
        };
      }
      return r;
    });
    onChange({ ...schema, rows: updated });
  };

  const handleAddBlock = (blockType: AddableBlockType) => {
    if (blockType === "page_break") {
      // If page break, add to last row or create an empty spacer row with pageBreakBefore
      if (schema.rows.length > 0) {
        const lastIndex = schema.rows.length - 1;
        const updated = schema.rows.map((row, idx) =>
          idx === lastIndex ? { ...row, pageBreakBefore: true } : row,
        );
        onChange({ ...schema, rows: updated });
      }
      return;
    }

    // Create atomic block
    let newBlock: TemplateBlock;
    const blockId = `${blockType}_${Date.now()}`;

    switch (blockType) {
      case "company_header":
        newBlock = { type: "company_header", id: blockId };
        break;
      case "document_title":
        newBlock = { type: "document_title", id: blockId, title: "DOCUMENT TITLE" };
        break;
      case "party_card":
        newBlock = { type: "party_card", id: blockId, title: "Client Details", partyType: "client" };
        break;
      case "key_value_grid":
        newBlock = {
          type: "key_value_grid",
          id: blockId,
          pairs: [{ label: "Date", value: "{{doc.issue_date}}" }],
        };
        break;
      case "rich_text_section":
        newBlock = {
          type: "rich_text_section",
          id: blockId,
          title: "Terms & Conditions",
          contentHtml: "<p>Standard business terms apply.</p>",
        };
        break;
      case "dynamic_table":
        newBlock = {
          type: "dynamic_table",
          id: blockId,
          columns: [
            { id: "c1", label: "#", key: "item_number", widthPct: 10, align: "center", visible: true },
            { id: "c2", label: "Description", key: "description", widthPct: 60, align: "left", visible: true },
            { id: "c3", label: "Rate", key: "rate", widthPct: 30, align: "right", visible: true },
          ],
          density: "standard",
          gridStyle: "bordered",
          headerStyle: "solid",
        };
        break;
      case "waterfall_totals":
        newBlock = {
          type: "waterfall_totals",
          id: blockId,
          currency: "AED",
          items: [
            { id: "subtotal", label: "Subtotal", kind: "subtotal", visible: true },
            { id: "vat", label: "5% VAT", kind: "vat", visible: true, percent: 5 },
            { id: "grand_total", label: "Grand Total", kind: "grand_total", visible: true },
          ],
        };
        break;
      case "signature_matrix":
        newBlock = {
          type: "signature_matrix",
          id: blockId,
          columns: [
            { label: "Prepared By", name: "Project Engineer", date: true },
            { label: "Authorized Signatory", name: "Managing Director", stamp: true },
          ],
        };
        break;
    }

    const newRow: LayoutGridRow = {
      id: `row_${Date.now()}`,
      visible: true,
      columns: [{ id: `col_${Date.now()}`, widthPct: 100, block: newBlock }],
    };

    onChange({ ...schema, rows: [...schema.rows, newRow] });
  };

  const watermarkUrl =
    schema.pageConfig.watermark?.url || schema.pageConfig.backgroundWatermarkUrl;
  const watermarkText = schema.pageConfig.watermark?.text;
  const isWatermarkActive =
    (schema.pageConfig.watermark?.enabled ?? (!!watermarkUrl || !!watermarkText)) &&
    (!!watermarkUrl || !!watermarkText);
  const watermarkOpacity = (schema.pageConfig.watermark?.opacityPct ?? 6) / 100;

  return (
    <div
      style={{
        maxWidth: "800px",
        margin: "0 auto",
        padding: "16px",
        position: "relative",
        transform: scale !== 1 ? `scale(${scale})` : undefined,
        transformOrigin: "top center",
      }}
    >
      {isWatermarkActive && (
        <div
          className="doc-watermark-overlay"
          style={{ opacity: watermarkOpacity }}
          aria-hidden="true"
        >
          {watermarkUrl ? (
            <img src={watermarkUrl} alt="" />
          ) : (
            <div className="doc-watermark-text">{watermarkText}</div>
          )}
        </div>
      )}
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={handleDragEnd}
      >
        <SortableContext
          items={schema.rows.map((r) => r.id)}
          strategy={verticalListSortingStrategy}
        >
          {schema.rows.map((row) => (
            <SortableRow
              key={row.id}
              row={row}
              selectedBlockId={selectedBlockId}
              onSelectBlock={onSelectBlock}
              onToggleVisibility={handleToggleVisibility}
              onDeleteRow={handleDeleteRow}
              onSplitRow={handleSplitRow}
              schema={schema}
              organization={organization}
            />
          ))}
        </SortableContext>
      </DndContext>

      <div style={{ marginTop: "16px", textAlign: "center" }}>
        <Button
          type="button"
          onClick={() => setAddDrawerOpen(true)}
          className="dnd-add-section-btn"
        >
          <Plus size={16} />
          <span>+ Add Section / Block</span>
        </Button>
      </div>

      <AddBlockDrawer
        open={addDrawerOpen}
        onClose={() => setAddDrawerOpen(false)}
        onAddBlock={handleAddBlock}
      />
    </div>
  );
};
