import { useState } from "react";
import { Plus } from "lucide-react";
import {
  Button,
  ColorField,
  Dialog,
  DialogClose,
  FormField,
  IconButton,
  Select,
} from "../../../../../design-system";
import { ArrowDown, ArrowUp, Trash2 } from "lucide-react";
import { TableColumnManager } from "../../dnd/table-column-manager";
import {
  DENSITY_OPTIONS,
  GRID_STYLE_OPTIONS,
  HEADER_STYLE_OPTIONS,
} from "../../template-labels";
import { NumberField } from "../number-field";
import { DEFAULT_CLASSIC_GRID_COLOR } from "../../page-settings";
import { Revealed, Toggle } from "../../template-controls";
import type { TemplateVariable } from "../../variables";
import { VariableField } from "../../variable-field";
import {
  CUSTOM_TABLE_FILL_MODES,
  ROSTER_ROW_NUMBER_FORMATS,
  ROSTER_WORKER_COLUMN_KEYS,
  type CustomTableBlock,
  type CustomTableColumn,
  type CustomTableFillMode,
  type CustomTableRow,
  type DynamicTableBlock,
  type RosterRowNumberFormat,
  type RosterTableBlock,
  type RosterTableColumn,
  type RosterWorkerColumnKey,
} from "../../types/template-schema";
import {
  ALIGNMENTS,
  AdvancedSection,
  ChoiceSelect,
  Group,
  RowTools,
  TextField,
  move,
  type Patch,
} from "./shared";

const BANNER_SHADE_OPTIONS: { value: NonNullable<DynamicTableBlock["bannerFill"]>; label: string }[] = [
  { value: "grey100", label: "Light" },
  { value: "grey200", label: "Medium" },
];

const CUSTOM_TABLE_FILL_LABELS: Record<CustomTableFillMode, string> = {
  static: "Fixed rows in template",
  per_document: "Fill rows per document",
};

const ROSTER_COLUMN_KEY_LABELS: Record<RosterWorkerColumnKey, string> = {
  row_number: "Row number (S/N)",
  name: "Worker name",
  designation: "Designation / role",
  department: "Department",
  document_id: "Passport / Emirates ID",
  eid_expiry: "ID / EID expiry",
  joining_date: "Joining date",
  nationality: "Nationality",
  company_code: "Company code / name",
  notes: "Notes",
};

const ROSTER_NUMBER_FORMAT_LABELS: Record<RosterRowNumberFormat, string> = {
  plain: "1, 2, 3",
  dot: "1., 2., 3.",
  padded: "01, 02, 03",
};

export function TableInspector({ block, set }: { block: DynamicTableBlock; set: Patch<DynamicTableBlock> }) {
  return (
    <>
      <TableColumnManager block={block} onChange={set} />
      <Toggle label="Show subtotal" checked={block.showSubtotal === true} onChange={(showSubtotal) => set({ showSubtotal })} />
      <Toggle
        label="Hide subtotal & total from table"
        checked={
          block.showSubtotal !== true &&
          block.showSubtotals !== true &&
          !block.columns.some(
            (c) =>
              c.visible &&
              (/^(amount|total|certified_current_amount)$/i.test(c.key) ||
                Boolean(c.formula)),
          )
        }
        onChange={(hide) =>
          set({
            showSubtotal: !hide,
            ...(hide ? { showSubtotals: false } : {}),
            columns: block.columns.map((c) =>
              /^(amount|total|certified_current_amount)$/i.test(c.key) ||
              Boolean(c.formula)
                ? { ...c, visible: !hide }
                : c,
            ),
          })
        }
        hint="Hides the subtotal row(s) and total column on this table so you can show them in a custom table."
      />
      <AdvancedSection title="Table appearance & banners">
        <FormField label="Row density">
          <Select value={block.density} onChange={(e) => set({ density: e.target.value as DynamicTableBlock["density"] })}>
            {DENSITY_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </Select>
        </FormField>
        <FormField label="Grid style">
          <Select value={block.gridStyle} onChange={(e) => set({ gridStyle: e.target.value as DynamicTableBlock["gridStyle"] })}>
            {GRID_STYLE_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </Select>
        </FormField>
        <FormField
          label="Header style"
          hint={HEADER_STYLE_OPTIONS.find((o) => o.value === block.headerStyle)?.hint}
        >
          <Select value={block.headerStyle} onChange={(e) => set({ headerStyle: e.target.value as DynamicTableBlock["headerStyle"] })}>
            {HEADER_STYLE_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </Select>
        </FormField>
        <Toggle
          label="Bold banner rows"
          checked={block.bannerRows === true}
          onChange={(bannerRows) => set({ bannerRows })}
          hint="A row whose first cell spans the whole table prints bold on a grey band."
        />
        {block.bannerRows === true && (
          <Revealed>
            <ChoiceSelect
              label="Banner shade"
              value={block.bannerFill ?? "grey100"}
              options={BANNER_SHADE_OPTIONS}
              onChange={(bannerFill) => set({ bannerFill })}
            />
          </Revealed>
        )}
        <Toggle
          label="Subtotal after each table"
          checked={block.showSubtotals === true}
          onChange={(showSubtotals) => set({ showSubtotals })}
          hint="With several tables, every table but the last ends with a Subtotal row."
        />
      </AdvancedSection>
    </>
  );
}

export function RosterTableInspector({
  block,
  set,
  variables,
}: {
  block: RosterTableBlock;
  set: Patch<RosterTableBlock>;
  variables: readonly TemplateVariable[];
}) {
  const cols = block.columns;
  const updateCol = (i: number, patch: Partial<RosterTableColumn>) =>
    set({ columns: cols.map((c, idx) => (idx === i ? { ...c, ...patch } : c)) });
  const addCol = () => {
    const nextId = `w${Date.now().toString(36)}_${cols.length + 1}`;
    const newCol: RosterTableColumn = {
      id: nextId,
      key: "notes",
      label: "Notes",
      widthPct: 15,
      align: "left",
      visible: true,
    };
    set({ columns: [...cols, newCol] });
  };
  const removeCol = (i: number) => {
    if (cols.length <= 1) return;
    set({ columns: cols.filter((_, idx) => idx !== i) });
  };

  return (
    <>
      <VariableField
        label="Table title"
        value={block.title ?? ""}
        variables={variables}
        onChange={(title) => set({ title: title || undefined })}
      />
      <Group title="Worker columns">
        {cols.map((col, i) => (
          <div key={col.id} className="tpl-col-row">
            <FormField label={`Column ${i + 1} field`}>
              <Select
                value={col.key}
                onChange={(e) =>
                  updateCol(i, {
                    key: e.target.value as RosterWorkerColumnKey,
                  })
                }
              >
                {ROSTER_WORKER_COLUMN_KEYS.map((k) => (
                  <option key={k} value={k}>
                    {ROSTER_COLUMN_KEY_LABELS[k]}
                  </option>
                ))}
              </Select>
            </FormField>
            <VariableField
              label={`Column ${i + 1} label`}
              value={col.label}
              variables={variables}
              onChange={(label) => updateCol(i, { label })}
            />
            <Toggle
              label={`Show column ${i + 1}`}
              checked={col.visible !== false}
              onChange={(visible) => updateCol(i, { visible })}
            />
            <FormField label={`Column ${i + 1} align`}>
              <Select
                value={col.align}
                onChange={(e) =>
                  updateCol(i, {
                    align: e.target.value as RosterTableColumn["align"],
                  })
                }
              >
                {ALIGNMENTS.map((a) => (
                  <option key={a.value} value={a.value}>
                    {a.label}
                  </option>
                ))}
              </Select>
            </FormField>
            <NumberField
              label={`Column ${i + 1} width`}
              unit="%"
              min={5}
              max={100}
              value={col.widthPct}
              onChange={(widthPct) => updateCol(i, { widthPct })}
            />
            {col.key === "row_number" && (
              <FormField label={`Column ${i + 1} numbering`}>
                <Select
                  value={col.numberFormat ?? "plain"}
                  onChange={(e) =>
                    updateCol(i, {
                      numberFormat: e.target.value as RosterRowNumberFormat,
                    })
                  }
                >
                  {ROSTER_ROW_NUMBER_FORMATS.map((fmt) => (
                    <option key={fmt} value={fmt}>
                      {ROSTER_NUMBER_FORMAT_LABELS[fmt]}
                    </option>
                  ))}
                </Select>
              </FormField>
            )}
            <Toggle
              label={`Uppercase column ${i + 1}`}
              checked={col.uppercase === true}
              onChange={(uppercase) => updateCol(i, { uppercase })}
            />
            <RowTools
              noun={`column ${i + 1}`}
              index={i}
              count={cols.length}
              canRemove={cols.length > 1}
              onMove={(to) => set({ columns: move(cols, i, to) })}
              onRemove={() => removeCol(i)}
            />
          </div>
        ))}
        <Button variant="outline" size="sm" onClick={addCol}>
          <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Add column
        </Button>
      </Group>
      <AdvancedSection title="Table appearance & empty state">
        <FormField label="Row density">
          <Select
            value={block.density ?? "compact"}
            onChange={(e) =>
              set({ density: e.target.value as RosterTableBlock["density"] })
            }
          >
            {DENSITY_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField label="Grid style">
          <Select
            value={block.gridStyle ?? "bordered"}
            onChange={(e) =>
              set({ gridStyle: e.target.value as RosterTableBlock["gridStyle"] })
            }
          >
            {GRID_STYLE_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </FormField>
        {block.gridStyle === "classic" && (
          <ColorField
            label="Grid line colour"
            value={block.gridColor ?? DEFAULT_CLASSIC_GRID_COLOR}
            onChange={(gridColor) => set({ gridColor })}
          />
        )}
        <FormField
          label="Header style"
          hint={
            HEADER_STYLE_OPTIONS.find((o) => o.value === block.headerStyle)?.hint
          }
        >
          <Select
            value={block.headerStyle ?? "subtle"}
            onChange={(e) =>
              set({
                headerStyle: e.target.value as RosterTableBlock["headerStyle"],
              })
            }
          >
            {HEADER_STYLE_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </FormField>
        <TextField
          label="Empty roster message"
          value={block.emptyMessage ?? ""}
          onChange={(emptyMessage) => set({ emptyMessage: emptyMessage || undefined })}
        />
      </AdvancedSection>
    </>
  );
}

export function CustomTableInspector({
  block,
  set,
}: {
  block: CustomTableBlock;
  set: Patch<CustomTableBlock>;
}) {
  const [rowsOpen, setRowsOpen] = useState(false);
  const cols = block.columns;
  const rows = block.rows;

  const updateCol = (i: number, patch: Partial<CustomTableColumn>) =>
    set({ columns: cols.map((c, idx) => (idx === i ? { ...c, ...patch } : c)) });

  const addCol = () => {
    const nextId = `c${Date.now().toString(36)}_${cols.length + 1}`;
    const newCol: CustomTableColumn = {
      id: nextId,
      label: `Column ${cols.length + 1}`,
      widthPct: 20,
      align: "left",
    };
    set({
      columns: [...cols, newCol],
      rows: rows.map((r) => ({ ...r, cells: { ...r.cells, [nextId]: "" } })),
    });
  };

  const removeCol = (colId: string) => {
    if (cols.length <= 1) return;
    const prunedRows = rows.map((r) => {
      const nextCells = { ...r.cells };
      delete nextCells[colId];
      return { ...r, cells: nextCells };
    });
    set({
      columns: cols.filter((c) => c.id !== colId),
      rows: prunedRows,
      amountColumnId:
        block.amountColumnId === colId ? undefined : block.amountColumnId,
    });
  };

  const updateRowCell = (rowIndex: number, colId: string, value: string) => {
    set({
      rows: rows.map((r, idx) =>
        idx === rowIndex ? { ...r, cells: { ...r.cells, [colId]: value } } : r,
      ),
    });
  };

  const addRow = () => {
    const emptyCells: Record<string, string> = {};
    for (const col of cols) emptyCells[col.id] = "";
    const nextRow: CustomTableRow = {
      id: `r${Date.now().toString(36)}_${rows.length + 1}`,
      cells: emptyCells,
    };
    set({ rows: [...rows, nextRow] });
  };

  return (
    <>
      <TextField
        label="Table title"
        value={block.title ?? ""}
        onChange={(title) => set({ title })}
      />
      <FormField
        label="Row source"
        hint="Per-document tables prompt the composer to fill rows when issuing a document."
      >
        <Select
          value={block.fillMode ?? "static"}
          onChange={(e) =>
            set({ fillMode: e.target.value as CustomTableFillMode })
          }
        >
          {CUSTOM_TABLE_FILL_MODES.map((mode) => (
            <option key={mode} value={mode}>
              {CUSTOM_TABLE_FILL_LABELS[mode]}
            </option>
          ))}
        </Select>
      </FormField>
      <Button
        variant="outline"
        size="sm"
        onClick={() => setRowsOpen(true)}
        data-testid="edit-custom-table-rows"
      >
        Edit rows &amp; cells ({rows.length})
      </Button>

      <Group title="Columns">
        {cols.map((col, i) => (
          <div key={col.id} className="tpl-col-row">
            <TextField
              label={`Column ${i + 1} label`}
              value={col.label}
              onChange={(label) => updateCol(i, { label })}
            />
            <FormField label={`Column ${i + 1} align`}>
              <Select
                value={col.align}
                onChange={(e) =>
                  updateCol(i, {
                    align: e.target.value as CustomTableColumn["align"],
                  })
                }
              >
                {ALIGNMENTS.map((a) => (
                  <option key={a.value} value={a.value}>
                    {a.label}
                  </option>
                ))}
              </Select>
            </FormField>
            <NumberField
              label={`Column ${i + 1} width`}
              unit="%"
              min={5}
              max={100}
              value={col.widthPct}
              onChange={(widthPct) => updateCol(i, { widthPct })}
            />
            <RowTools
              noun={`column ${i + 1}`}
              index={i}
              count={cols.length}
              canRemove={cols.length > 1}
              onMove={(to) => set({ columns: move(cols, i, to) })}
              onRemove={() => removeCol(col.id)}
            />
          </div>
        ))}
        <Button variant="outline" size="sm" onClick={addCol}>
          <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Add column
        </Button>
      </Group>

      <AdvancedSection title="Subtotal & appearance">
        <FormField label="Density">
          <Select
            value={block.density ?? "standard"}
            onChange={(e) =>
              set({ density: e.target.value as CustomTableBlock["density"] })
            }
          >
            {DENSITY_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField label="Grid style">
          <Select
            value={block.gridStyle ?? "bordered"}
            onChange={(e) =>
              set({ gridStyle: e.target.value as CustomTableBlock["gridStyle"] })
            }
          >
            {GRID_STYLE_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField label="Header style">
          <Select
            value={block.headerStyle ?? "solid"}
            onChange={(e) =>
              set({
                headerStyle: e.target.value as CustomTableBlock["headerStyle"],
              })
            }
          >
            {HEADER_STYLE_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </FormField>
        <Toggle
          label="Show table subtotal"
          checked={block.showSubtotal === true}
          onChange={(showSubtotal) => set({ showSubtotal })}
        />
        {block.showSubtotal && (
          <>
            <FormField label="Amount column">
              <Select
                value={block.amountColumnId ?? ""}
                onChange={(e) =>
                  set({ amountColumnId: e.target.value || undefined })
                }
              >
                <option value="">Select column…</option>
                {cols.map((col) => (
                  <option key={col.id} value={col.id}>
                    {col.label}
                  </option>
                ))}
              </Select>
            </FormField>
            <TextField
              label="Subtotal label"
              value={block.subtotalLabel ?? "Subtotal"}
              onChange={(subtotalLabel) => set({ subtotalLabel })}
            />
            <TextField
              label="Currency"
              value={block.currency ?? "AED"}
              onChange={(currency) => set({ currency })}
            />
          </>
        )}
      </AdvancedSection>

      <Dialog
        open={rowsOpen}
        onOpenChange={setRowsOpen}
        size="lg"
        title={block.title?.trim() ? `Edit "${block.title}"` : "Edit table rows"}
        description="Edit cell values or insert {{variables}}. Numeric values in the chosen amount column are summed into the subtotal."
        footer={
          <DialogClose>
            <Button variant="primary" size="sm">
              Done
            </Button>
          </DialogClose>
        }
      >
        <div className="space-y-3 overflow-x-auto">
          <div
            className="grid gap-2 border-b border-border pb-2 text-xs font-medium text-muted-foreground"
            style={{
              gridTemplateColumns: `repeat(${cols.length}, minmax(140px, 1fr)) 96px`,
            }}
          >
            {cols.map((col) => (
              <div key={col.id} className="px-1">
                {col.label}
              </div>
            ))}
            <div className="px-1 text-right">Actions</div>
          </div>
          {rows.map((row, rIdx) => (
            <div
              key={row.id}
              className="grid items-start gap-2 border-b border-border pb-2"
              style={{
                gridTemplateColumns: `repeat(${cols.length}, minmax(140px, 1fr)) 96px`,
              }}
            >
              {cols.map((col) => (
                <div key={col.id}>
                  <VariableField
                    label={`${col.label} row ${rIdx + 1}`}
                    value={row.cells[col.id] ?? ""}
                    onChange={(val) => updateRowCell(rIdx, col.id, val)}
                  />
                </div>
              ))}
              <div className="flex items-center justify-end gap-1 pt-5">
                <IconButton
                  label={`Move row ${rIdx + 1} up`}
                  size="sm"
                  disabled={rIdx === 0}
                  onClick={() => set({ rows: move(rows, rIdx, rIdx - 1) })}
                >
                  <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                </IconButton>
                <IconButton
                  label={`Move row ${rIdx + 1} down`}
                  size="sm"
                  disabled={rIdx === rows.length - 1}
                  onClick={() => set({ rows: move(rows, rIdx, rIdx + 1) })}
                >
                  <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                </IconButton>
                <IconButton
                  label={`Remove row ${rIdx + 1}`}
                  size="sm"
                  onClick={() =>
                    set({ rows: rows.filter((_, idx) => idx !== rIdx) })
                  }
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </IconButton>
              </div>
            </div>
          ))}
          <Button variant="outline" size="sm" onClick={addRow}>
            <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Add row
          </Button>
        </div>
      </Dialog>
    </>
  );
}
