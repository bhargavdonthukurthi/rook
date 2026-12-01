import { useState } from "react";
import { ArrowLeft, ArrowRight, Plus, Trash2 } from "lucide-react";
import {
  Button,
  FormField,
  IconButton,
  Select,
} from "../../../../design-system";
import {
  MAX_COLUMNS,
  addColumn,
  moveBlock,
  newBlock,
  removeColumn,
  resizeColumns,
  setKeepTogether,
  setPageBreak,
  setRowVisible,
} from "../layout-ops";
import { COLUMN_PRINT_NOTE } from "../schema-to-pdf";
import { Toggle } from "../template-controls";
import type {
  LayoutGridRow,
  TemplateBlock,
  TemplateLayoutSchema,
} from "../types/template-schema";
import { availableCatalogEntries, blockLabel, rowLabel } from "./block-catalog";
import { ColumnSplitter } from "./column-splitter";
import { setColumnWidth } from "./column-widths";
import { NumberField } from "./number-field";

export type EditSchema = (
  change: (schema: TemplateLayoutSchema) => TemplateLayoutSchema,
  options?: { source?: string; announce?: string },
) => void;

/** Block types that print side by side in a multi-column row (the rest make the row print one column under the other). */
const SIDE_BY_SIDE = new Set<string>([
  "party_card",
  "key_value_grid",
  "rich_text_section",
  "text",
  "image",
  "custom_table",
  "payment_terms",
  "bank_details",
  "signature_matrix",
  "waterfall_totals",
]);

const END_OF_PAGE = "new-row-end";

/** "Party card", "Party card and Totals", "Party card, Totals and Bank details": a row's blocks in plain words. */
function plainNames(row: LayoutGridRow): string {
  const names = row.columns.map((column) => blockLabel(column.block.type));
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * Right pane, Row view: everything about the row that holds the selected block: whether it prints, where a page starts,
 * how many columns it has and how wide each is, and where each block sits.
 */
export function RowInspector({
  schema,
  row,
  rowNumber,
  readOnly,
  onEdit,
  onSelectBlock,
}: {
  schema: TemplateLayoutSchema;
  row: LayoutGridRow;
  rowNumber: number;
  readOnly: boolean;
  onEdit: EditSchema;
  onSelectBlock: (blockId: string) => void;
}) {
  const [newType, setNewType] =
    useState<TemplateBlock["type"]>("rich_text_section");
  const widths = row.columns.map((column) => column.widthPct);
  const labels = row.columns.map((column) => blockLabel(column.block.type));
  const otherRows = schema.rows.filter((candidate) => candidate.id !== row.id);
  const hasCustomTable = row.columns.some(
    (column) => column.block.type === "custom_table",
  );
  const maxColsForRow = hasCustomTable ? 2 : MAX_COLUMNS;
  const full = row.columns.length >= maxColsForRow;
  const flattens =
    row.columns.length > 1 &&
    !row.columns.every((column) => SIDE_BY_SIDE.has(column.block.type));

  const resize = (next: number[]) =>
    onEdit((current) => resizeColumns(current, row.id, next), {
      source: `row-widths:${row.id}`,
    });

  return (
    <div className="studio-panel" data-testid="row-inspector">
      <h3 className="studio-section-title">{`Row ${rowNumber}: ${rowLabel(row)}`}</h3>
      <fieldset className="studio-fields studio-fieldset" disabled={readOnly}>
        <legend className="sr-only">Row settings</legend>
        <Toggle
          label="Show this row in the document"
          checked={row.visible !== false}
          onChange={(checked) =>
            onEdit((current) => setRowVisible(current, row.id, checked), {
              announce: `Row ${rowNumber} ${checked ? "shown" : "hidden"}.`,
            })
          }
        />
        <Toggle
          label="Start a new page at this row"
          checked={!!row.pageBreakBefore}
          onChange={(checked) =>
            onEdit((current) => setPageBreak(current, row.id, checked), {
              announce: checked
                ? `Page break added before row ${rowNumber}.`
                : `Page break removed from row ${rowNumber}.`,
            })
          }
        />
        <Toggle
          label="Keep this row on one page"
          checked={!!row.keepTogether}
          hint="When the row would be split between two pages it moves to the next page instead, if it fits on one page."
          onChange={(checked) =>
            onEdit((current) => setKeepTogether(current, row.id, checked), {
              announce: checked
                ? `Row ${rowNumber} is kept on one page.`
                : `Row ${rowNumber} may split between pages.`,
            })
          }
        />

        <section className="studio-section" aria-label="Columns">
          <h3 className="studio-section-title">{`Columns (${row.columns.length})`}</h3>
          {row.columns.length > 1 && (
            <>
              <ColumnSplitter
                widths={widths}
                labels={labels}
                disabled={readOnly}
                onChange={resize}
              />
              {flattens && <p className="field-hint">{COLUMN_PRINT_NOTE}</p>}
            </>
          )}
          <ul className="studio-column-list">
            {row.columns.map((column, index) => {
              const number = index + 1;
              return (
                <li key={column.id} className="studio-column-item">
                  <div className="studio-column-head">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="studio-column-name"
                      onClick={() => onSelectBlock(column.block.id)}
                      aria-label={`Select column ${number}: ${blockLabel(column.block.type)}`}
                    >
                      {`Column ${number}: ${blockLabel(column.block.type)}`}
                    </Button>
                    <span className="studio-column-actions">
                      <IconButton
                        label={`Move column ${number} left`}
                        variant="ghost"
                        size="icon-sm"
                        disabled={readOnly || index === 0}
                        onClick={() =>
                          onEdit(
                            (current) =>
                              moveBlock(
                                current,
                                { rowId: row.id, columnId: column.id },
                                { rowId: row.id, index: index - 1 },
                              ),
                            { announce: `Column ${number} moved left.` },
                          )
                        }
                      >
                        <ArrowLeft aria-hidden="true" />
                      </IconButton>
                      <IconButton
                        label={`Move column ${number} right`}
                        variant="ghost"
                        size="icon-sm"
                        disabled={readOnly || index === row.columns.length - 1}
                        onClick={() =>
                          onEdit(
                            (current) =>
                              moveBlock(
                                current,
                                { rowId: row.id, columnId: column.id },
                                { rowId: row.id, index: index + 1 },
                              ),
                            { announce: `Column ${number} moved right.` },
                          )
                        }
                      >
                        <ArrowRight aria-hidden="true" />
                      </IconButton>
                      <IconButton
                        label={`Remove column ${number}`}
                        variant="ghost"
                        size="icon-sm"
                        disabled={readOnly || row.columns.length <= 1}
                        onClick={() =>
                          onEdit(
                            (current) =>
                              removeColumn(current, row.id, column.id),
                            { announce: `Column ${number} removed.` },
                          )
                        }
                      >
                        <Trash2 aria-hidden="true" />
                      </IconButton>
                    </span>
                  </div>
                  {row.columns.length > 1 && (
                    <NumberField
                      label={`Column ${number} width`}
                      unit="%"
                      min={5}
                      max={100 - 5 * (row.columns.length - 1)}
                      value={column.widthPct}
                      disabled={readOnly}
                      onChange={(next) =>
                        resize(setColumnWidth(widths, index, next))
                      }
                    />
                  )}
                  <FormField label={`Move column ${number} to`}>
                    <Select
                      value=""
                      disabled={readOnly}
                      onChange={(event) => {
                        const target = event.target.value;
                        if (!target) return;
                        onEdit(
                          (current) =>
                            target === END_OF_PAGE
                              ? moveBlock(
                                  current,
                                  { rowId: row.id, columnId: column.id },
                                  { rowId: row.id, newRow: true },
                                )
                              : moveBlock(
                                  current,
                                  { rowId: row.id, columnId: column.id },
                                  { rowId: target },
                                ),
                          { announce: `Column ${number} moved.` },
                        );
                      }}
                    >
                      <option value="">Choose where to move it</option>
                      {row.columns.length > 1 && (
                        <option value={END_OF_PAGE}>
                          Its own row at the end of the page
                        </option>
                      )}
                      {otherRows.map((other) => (
                        <option
                          key={other.id}
                          value={other.id}
                          disabled={other.columns.length >= MAX_COLUMNS}
                        >
                          {`Next to ${plainNames(other)}, row ${schema.rows.indexOf(other) + 1}${other.columns.length >= MAX_COLUMNS ? " (full)" : ""}`}
                        </option>
                      ))}
                    </Select>
                  </FormField>
                </li>
              );
            })}
          </ul>
          <div className="studio-add-column">
            <FormField label="New column block">
              <Select
                value={newType}
                disabled={readOnly || full}
                onChange={(event) =>
                  setNewType(event.target.value as TemplateBlock["type"])
                }
              >
                {availableCatalogEntries(schema.kind)
                  .filter(
                    (entry) =>
                      !(entry.type === "custom_table" && row.columns.length >= 2),
                  )
                  .map((entry) => (
                    <option key={entry.type} value={entry.type}>
                      {entry.label}
                    </option>
                  ))}
              </Select>
            </FormField>
            <Button
              variant="secondary"
              disabled={readOnly || full}
              onClick={() =>
                onEdit(
                  (current) => addColumn(current, row.id, newBlock(newType)),
                  { announce: `Column added to row ${rowNumber}.` },
                )
              }
            >
              <Plus aria-hidden="true" />
              Add column
            </Button>
          </div>
          {full && (
            <p className="field-hint">
              {hasCustomTable
                ? "Rows with a custom table hold at most 2 columns."
                : `A row holds at most ${MAX_COLUMNS} columns.`}
            </p>
          )}
        </section>
      </fieldset>
    </div>
  );
}
