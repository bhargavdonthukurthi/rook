import {
  ArrowDown,
  ArrowUp,
  Copy,
  Eye,
  EyeOff,
  FilePlus2,
  Plus,
  Scissors,
  Trash2,
} from "lucide-react";
import { Badge, Button, IconButton } from "../../../../design-system";
import type { TemplateLayoutSchema } from "../types/template-schema";
import { blockIcon, blockLabel, rowLabel } from "./block-catalog";
import { pageOfRow, type StudioSelection } from "./studio-actions";

export interface OutlineActions {
  onSelect: (selection: StudioSelection) => void;
  onMoveRow: (fromIndex: number, toIndex: number) => void;
  onToggleVisible: (rowId: string) => void;
  onDuplicate: (rowId: string) => void;
  onDelete: (rowId: string) => void;
  onTogglePageBreak: (rowId: string) => void;
  onAddPage: () => void;
  onInsertAt: (index: number) => void;
}

/**
 * The Outline tab: every row and block of the page in order. Selecting an entry selects it on the sheet; each row can be
 * moved up or down (the keyboard way to reorder), hidden, duplicated, deleted or given a page break.
 */
export function OutlinePanel({
  schema,
  selection,
  readOnly,
  actions,
}: {
  schema: TemplateLayoutSchema;
  selection: StudioSelection;
  readOnly: boolean;
  actions: OutlineActions;
}) {
  const last = schema.rows.length - 1;
  return (
    <div className="studio-panel" data-testid="outline-panel">
      {schema.rows.length === 0 ? (
        <p className="field-hint">
          This page is empty. Add a block from the Add tab.
        </p>
      ) : (
        <ol className="studio-outline" aria-label="Page outline">
          {schema.rows.map((row, index) => {
            const number = index + 1;
            const selected = selection.rowId === row.id;
            const rowSelected = selected && selection.blockId === null;
            const hidden = row.visible === false;
            return (
              <li
                key={row.id}
                className="studio-outline-item"
                data-selected={selected || undefined}
                data-hidden={hidden || undefined}
              >
                <div className="studio-outline-row">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="studio-outline-name"
                    aria-pressed={rowSelected}
                    onClick={() =>
                      actions.onSelect({ rowId: row.id, blockId: null })
                    }
                  >
                    <span className="studio-outline-number">{number}</span>
                    <span className="studio-outline-text">{rowLabel(row)}</span>
                  </Button>
                  {hidden && <Badge tone="neutral">Hidden</Badge>}
                  {row.pageBreakBefore && (
                    <Badge tone="info">{`Page ${pageOfRow(schema, row.id)}`}</Badge>
                  )}
                </div>
                <div
                  className="studio-outline-actions"
                  role="group"
                  aria-label={`Row ${number} actions`}
                >
                  <IconButton
                    label={`Move row ${number} up`}
                    variant="ghost"
                    size="icon-sm"
                    disabled={readOnly || index === 0}
                    onClick={() => actions.onMoveRow(index, index - 1)}
                  >
                    <ArrowUp aria-hidden="true" />
                  </IconButton>
                  <IconButton
                    label={`Move row ${number} down`}
                    variant="ghost"
                    size="icon-sm"
                    disabled={readOnly || index === last}
                    onClick={() => actions.onMoveRow(index, index + 1)}
                  >
                    <ArrowDown aria-hidden="true" />
                  </IconButton>
                  <IconButton
                    label={hidden ? `Show row ${number}` : `Hide row ${number}`}
                    variant="ghost"
                    size="icon-sm"
                    disabled={readOnly}
                    onClick={() => actions.onToggleVisible(row.id)}
                  >
                    {hidden ? (
                      <EyeOff aria-hidden="true" />
                    ) : (
                      <Eye aria-hidden="true" />
                    )}
                  </IconButton>
                  <IconButton
                    label={`Duplicate row ${number}`}
                    variant="ghost"
                    size="icon-sm"
                    disabled={readOnly}
                    onClick={() => actions.onDuplicate(row.id)}
                  >
                    <Copy aria-hidden="true" />
                  </IconButton>
                  <IconButton
                    label={
                      row.pageBreakBefore
                        ? `Remove page break before row ${number}`
                        : `Add page break before row ${number}`
                    }
                    variant="ghost"
                    size="icon-sm"
                    aria-pressed={!!row.pageBreakBefore}
                    disabled={readOnly}
                    onClick={() => actions.onTogglePageBreak(row.id)}
                  >
                    <Scissors aria-hidden="true" />
                  </IconButton>
                  <IconButton
                    label={`Add block before row ${number}`}
                    variant="ghost"
                    size="icon-sm"
                    disabled={readOnly}
                    onClick={() => actions.onInsertAt(index)}
                  >
                    <Plus aria-hidden="true" />
                  </IconButton>
                  <IconButton
                    label={`Delete row ${number}`}
                    variant="ghost"
                    size="icon-sm"
                    disabled={readOnly}
                    onClick={() => actions.onDelete(row.id)}
                  >
                    <Trash2 aria-hidden="true" />
                  </IconButton>
                </div>
                <ul className="studio-outline-blocks">
                  {row.columns.map((column) => {
                    const Icon = blockIcon(column.block.type);
                    const active = selection.blockId === column.block.id;
                    return (
                      <li key={column.id}>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="studio-outline-block"
                          aria-pressed={active}
                          aria-label={`Select ${blockLabel(column.block.type)} in row ${number}`}
                          onClick={() =>
                            actions.onSelect({
                              rowId: row.id,
                              blockId: column.block.id,
                            })
                          }
                        >
                          <Icon aria-hidden="true" />
                          <span>{blockLabel(column.block.type)}</span>
                          {row.columns.length > 1 && (
                            <span className="studio-outline-width">
                              {`${column.widthPct}%`}
                            </span>
                          )}
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              </li>
            );
          })}
        </ol>
      )}
      <Button
        variant="secondary"
        disabled={readOnly}
        onClick={actions.onAddPage}
      >
        <FilePlus2 aria-hidden="true" />
        Add page
      </Button>
    </div>
  );
}
