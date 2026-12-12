import { useRef, type FC } from "react";
import type { Organization } from "../../../../api/contracts";
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  Columns2,
  Copy,
  Eye,
  EyeOff,
  GripVertical,
  Plus,
  Scissors,
  Trash2,
} from "lucide-react";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  IconButton,
} from "../../../../design-system";
import {
  MAX_COLUMNS,
  addColumn,
  deleteRow,
  duplicateRow,
  newBlock,
  setPageBreak,
  setRowVisible,
} from "../layout-ops";
import type {
  LayoutGridRow,
  TemplateLayoutSchema,
} from "../types/template-schema";
import {
  designRenderContext,
  type BlockRenderContext,
} from "../canvas/atomic-blocks";
import { CanvasBlock } from "../canvas/canvas-block";
import { headerLeftOutOnCanvas } from "../canvas/letterhead-in-effect";
import { PageSheet } from "../canvas/page-sheet";
import { rowLabel } from "../studio/block-catalog";
import { pageOfRow, type StudioSelection } from "../studio/studio-actions";
import type { RowCommands } from "../studio/row-commands";
import { EndDropZone, useDropLine } from "../studio/studio-dnd";
import type { EditSchema } from "../studio/row-inspector";
import { useRovingFocus } from "../studio/use-roving-focus";
import "../studio/studio.css";
import "../canvas/templates-v2-print.css";

export interface DndCanvasContainerProps {
  schema: TemplateLayoutSchema;
  selection: StudioSelection;
  onSelect: (selection: StudioSelection) => void;
  /** Applies a layout edit as one undo step. */
  onEdit: EditSchema;
  /** Opens the Add tab at row position `index` (a "+" handle on the sheet). */
  onInsertAt: (index: number) => void;
  /** Row commands shared with the inspector and the shortcuts; without them the toolbar edits the schema itself. */
  rowCommands?: RowCommands;
  scale?: number;
  organization?: Organization;
  /** The document's PDF page layout; with the design's letterhead flag it decides whether the letterhead shows. */
  pdfLayout?: string | null;
}

/** A "+" between two rows: adds a block at that position. Hidden until the pointer or keyboard focus is near it. */
const InsertHandle: FC<{
  index: number;
  label: string;
  onInsertAt: (index: number) => void;
}> = ({ index, label, onInsertAt }) => (
  <div className="studio-insert">
    <IconButton
      label={label}
      variant="secondary"
      size="icon-sm"
      className="studio-insert-button"
      onClick={() => onInsertAt(index)}
    >
      <Plus aria-hidden="true" />
    </IconButton>
  </div>
);

const SortableRow: FC<{
  row: LayoutGridRow;
  index: number;
  schema: TemplateLayoutSchema;
  selection: StudioSelection;
  context: BlockRenderContext;
  onSelect: (selection: StudioSelection) => void;
  onEdit: EditSchema;
  onInsertAt: (index: number) => void;
  rowCommands?: RowCommands;
  scale: number;
  /** An insertion line is drawn above this row, or below it, while a drag would land there. */
  dropLine: "before" | "after" | null;
}> = ({
  row,
  index,
  schema,
  selection,
  context,
  onSelect,
  onEdit,
  onInsertAt,
  rowCommands,
  scale,
  dropLine,
}) => {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
    isSorting,
  } = useSortable({
    id: row.id,
    // The layout-change animation measures in screen pixels, which are not the sheet's pixels when it is zoomed.
    animateLayoutChanges: () => false,
  });
  const toolbar = useRef<HTMLDivElement>(null);
  const roving = useRovingFocus(toolbar, ".studio-row-tag", isSorting);
  const number = index + 1;
  const hidden = row.visible === false;
  const selected = selection.rowId === row.id;

  return (
    // Clicking empty space in a row selects it; the row tag button in its toolbar is the keyboard way.
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
    <div
      ref={setNodeRef}
      style={{
        // dnd-kit measures and moves in screen pixels, but the row sits inside the zoomed sheet: its own movement and
        // the displacement of the rows it passes are divided by the zoom, so everything follows the pointer 1:1.
        transform: CSS.Transform.toString(
          transform && {
            ...transform,
            x: transform.x / scale,
            y: transform.y / scale,
          },
        ),
        transition,
        opacity: isDragging ? 0.4 : undefined,
      }}
      className={`dnd-row-item studio-row ${hidden ? "is-hidden" : ""} ${selected ? "is-row-selected" : ""}`}
      data-row-id={row.id}
      data-selected={selected || undefined}
      data-hidden={hidden || undefined}
      data-drop-line={dropLine ?? undefined}
      data-first={index === 0 || undefined}
      onClick={(event) => {
        const target = event.target as HTMLElement;
        if (target.closest("[data-block-id], .studio-row-toolbar")) return;
        onSelect({ rowId: row.id, blockId: null });
      }}
    >
      <InsertHandle
        index={index}
        label={`Insert block above row ${number}`}
        onInsertAt={onInsertAt}
      />
      {row.pageBreakBefore && !hidden && (
        <div
          className="studio-page-break dnd-row-pagebreak"
          data-testid="page-boundary"
        >
          <Scissors aria-hidden="true" />
          <span>{`Page ${pageOfRow(schema, row.id)} starts here`}</span>
        </div>
      )}
      <div
        ref={toolbar}
        className="studio-row-toolbar dnd-row-toolbar"
        role="toolbar"
        aria-label={`Row ${number} tools`}
        onFocus={roving.onFocus}
        onKeyDown={roving.onKeyDown}
      >
        <Button
          {...attributes}
          {...listeners}
          type="button"
          variant="secondary"
          size="xs"
          className="row-drag-handle studio-row-handle"
          title="Drag to reorder (Space to lift, arrow keys to move)"
          aria-label="Drag to reorder"
        >
          <GripVertical aria-hidden="true" />
        </Button>
        <Button
          variant="secondary"
          size="xs"
          className="studio-row-tag dnd-row-tag"
          aria-pressed={selected && selection.blockId === null}
          onClick={() => onSelect({ rowId: row.id, blockId: null })}
        >
          {`Row ${number}: ${rowLabel(row)}${hidden ? " (hidden)" : ""}`}
        </Button>
        <span className="studio-row-tools">
          {row.columns.length === 1 && (
            <IconButton
              label="Split row into 2 columns"
              variant="secondary"
              size="xs"
              onClick={() =>
                onEdit(
                  (current) =>
                    addColumn(current, row.id, newBlock("rich_text_section")),
                  { announce: `Row ${number} split into two columns.` },
                )
              }
            >
              <Columns2 aria-hidden="true" />
            </IconButton>
          )}
          {(() => {
            const hasCustomTable = row.columns.some(
              (c) => c.block.type === "custom_table",
            );
            const maxColsForRow = hasCustomTable ? 2 : MAX_COLUMNS;
            if (row.columns.length >= maxColsForRow) return null;
            const addColType = (
              type: "text" | "rich_text_section" | "custom_table" | "image",
              label: string,
            ) =>
              onEdit(
                (current) => addColumn(current, row.id, newBlock(type)),
                { announce: `${label} added to row ${number}.` },
              );
            return (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="secondary"
                    size="xs"
                    aria-label={`Add column to row ${number}`}
                    data-testid={`add-col-row-${row.id}`}
                  >
                    Add column
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={() => addColType("text", "Text box")}>
                    Text box
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() => addColType("rich_text_section", "Rich text")}
                  >
                    Rich text
                  </DropdownMenuItem>
                  {row.columns.length < 2 && !hasCustomTable && (
                    <DropdownMenuItem
                      onSelect={() => addColType("custom_table", "Custom table")}
                    >
                      Custom table
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem onSelect={() => addColType("image", "Image")}>
                    Image
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            );
          })()}
          <IconButton
            label={row.pageBreakBefore ? "Remove page break" : "Add page break"}
            variant="secondary"
            size="xs"
            aria-pressed={!!row.pageBreakBefore}
            onClick={() =>
              onEdit(
                (current) =>
                  setPageBreak(current, row.id, !row.pageBreakBefore),
                {
                  announce: row.pageBreakBefore
                    ? `Page break removed from row ${number}.`
                    : `Page break added before row ${number}.`,
                },
              )
            }
          >
            <Scissors aria-hidden="true" />
          </IconButton>
          <IconButton
            label={hidden ? "Show row" : "Hide row"}
            variant="secondary"
            size="xs"
            onClick={() =>
              onEdit((current) => setRowVisible(current, row.id, hidden), {
                announce: `Row ${number} ${hidden ? "shown" : "hidden"}.`,
              })
            }
          >
            {hidden ? (
              <EyeOff aria-hidden="true" />
            ) : (
              <Eye aria-hidden="true" />
            )}
          </IconButton>
          <IconButton
            label="Duplicate row"
            variant="secondary"
            size="xs"
            onClick={() =>
              rowCommands
                ? rowCommands.duplicateRow(row.id)
                : onEdit((current) => duplicateRow(current, row.id), {
                    announce: `Row ${number} duplicated.`,
                  })
            }
          >
            <Copy aria-hidden="true" />
          </IconButton>
          <IconButton
            label="Delete row"
            variant="secondary"
            size="xs"
            onClick={() =>
              rowCommands
                ? rowCommands.removeRow(row.id)
                : onEdit((current) => deleteRow(current, row.id), {
                    announce: `Row ${number} deleted.`,
                  })
            }
          >
            <Trash2 aria-hidden="true" />
          </IconButton>
        </span>
      </div>
      <div className={`doc-row ${row.pageBreakBefore ? "has-page-break" : ""}`}>
        {row.columns.map((col) => (
          <div
            key={col.id}
            className="doc-col"
            data-col-id={col.id}
            style={{ width: `${col.widthPct}%` }}
          >
            <CanvasBlock
              block={col.block}
              context={context}
              selected={selection.blockId === col.block.id}
              rowNumber={number}
              onSelect={(blockId) => onSelect({ rowId: row.id, blockId })}
            />
          </div>
        ))}
      </div>
    </div>
  );
};

/**
 * The editing sheet: the page at its real size with margin guides, every row (hidden ones dimmed), "+" handles between
 * rows, a toolbar on the hovered or selected row, and drag handles to reorder. It must sit inside a `StudioDndProvider`.
 */
export const DndCanvasContainer: FC<DndCanvasContainerProps> = ({
  schema,
  selection,
  onSelect,
  onEdit,
  onInsertAt,
  rowCommands,
  scale = 1,
  organization,
  pdfLayout,
}) => {
  const rowIds = schema.rows.map((row) => row.id);
  const dropLine = useDropLine(rowIds);
  const lineFor = (index: number): "before" | "after" | null =>
    dropLine === index
      ? "before"
      : dropLine === rowIds.length && index === rowIds.length - 1
        ? "after"
        : null;
  const safeScale = scale > 0 ? scale : 1;
  const context: BlockRenderContext = {
    brand: schema.brandConfig,
    sampleMode: true,
    organization,
    headerNotPrinted: headerLeftOutOnCanvas(
      schema.pageConfig,
      organization,
      pdfLayout,
    ),
    kind: schema.kind,
    ...designRenderContext(schema),
  };
  return (
    <PageSheet
      schema={schema}
      scale={scale}
      mode="edit"
      organization={organization}
      pdfLayout={pdfLayout}
    >
      <SortableContext
        items={rowIds}
        strategy={verticalListSortingStrategy}
      >
        {schema.rows.map((row, index) => (
          <SortableRow
            key={row.id}
            row={row}
            index={index}
            schema={schema}
            selection={selection}
            context={context}
            onSelect={onSelect}
            onEdit={onEdit}
            onInsertAt={onInsertAt}
            rowCommands={rowCommands}
            scale={safeScale}
            dropLine={lineFor(index)}
          />
        ))}
      </SortableContext>
      <EndDropZone>
        {schema.rows.length === 0 && (
          <p className="studio-empty-sheet">
            This page is empty. Drag a block here or choose one from the Add
            tab.
          </p>
        )}
        <Button
          variant="secondary"
          className="studio-add-end"
          onClick={() => onInsertAt(schema.rows.length)}
        >
          <Plus aria-hidden="true" />
          Add block at the end
        </Button>
      </EndDropZone>
    </PageSheet>
  );
};
