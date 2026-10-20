import { useId, useRef, useState, useEffect } from "react";
import {
  Button,
  MoneyText,
  InlineAlert,
  Dialog,
} from "../../design-system";
import {
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronDown,
  Trash2,
  Plus,
  Heading,
  Copy,
  ArrowUp,
  MoreVertical,
  Settings2,
  FileSpreadsheet,
  LayoutGrid,
  SplitSquareVertical,
} from "lucide-react";
import {
  type CustomTable,
  hasAutoAmount,
  isHeaderRow,
  isEditable,
  pasteGrid,
  computedAmountForRow,
  subtotalMinor,
  convertToHeaderRow,
  splitHeaderRow,
  addHeaderRow,
  horizontalMergeSpan,
  verticalMergeSpan,
} from "../../domain/custom-table";
import { exponentForCurrency, toMinor } from "../../domain/money";
import { TableImportDialog } from "./table-import-dialog";

/** Resolves smart default column widths based on header name, column role, and count. */
export function getColumnWidth(table: CustomTable, index: number): number {
  if (
    table.columnWidths &&
    table.columnWidths[index] !== undefined &&
    table.columnWidths[index] !== null
  ) {
    return Math.max(45, table.columnWidths[index]!);
  }
  const h = (table.headers[index] ?? "").trim().toUpperCase();
  // 1. Serial / Row number
  if (
    index === 0 &&
    (h === "#" ||
      h === "SN" ||
      h === "S.N." ||
      h === "S/N" ||
      h === "NO" ||
      h === "NO." ||
      h === "SL" ||
      h === "SL NO" ||
      h === "SL. NO." ||
      h === "SR" ||
      h === "SR NO" ||
      h === "SR. NO.")
  ) {
    return 55;
  }
  if (h === "#" || h === "SN" || h === "S.N." || h === "NO" || h === "SL NO") {
    return 55;
  }
  // 2. Quantity / Units
  if (
    h === "QTY" ||
    h === "QUANTITY" ||
    h === "QTY." ||
    h === "NOS" ||
    h === "UNIT" ||
    h === "UNITS" ||
    h === "UOM"
  ) {
    return 75;
  }
  // 3. Percentage columns (e.g. CURRENT %, PREVIOUS %, CUMULATIVE %, %)
  if (h === "%" || h.endsWith("%") || h.includes("PERCENT")) {
    return 95;
  }
  // 4. Rate / Price
  if (
    h === "RATE" ||
    h === "UNIT PRICE" ||
    h === "PRICE" ||
    h === "UNIT RATE"
  ) {
    return 100;
  }
  // 5. Amount / Total
  if (
    h === "AMOUNT" ||
    h === "TOTAL" ||
    h === "NET AMOUNT" ||
    h === "TOTAL AMOUNT" ||
    h === "LINE TOTAL"
  ) {
    return 125;
  }
  // 6. Short codes / classifications (e.g. PHASE, ZONE, TYPE, DATE, STATUS)
  if (
    h === "PHASE" ||
    h === "ZONE" ||
    h === "TYPE" ||
    h === "DATE" ||
    h === "STATUS"
  ) {
    return 90;
  }
  if (
    h === "PLEX NUMBER" ||
    h === "PLEX TYPE" ||
    h === "VILLA TYPE" ||
    h === "ITEM CODE" ||
    h === "CODE"
  ) {
    return 110;
  }
  if (h === "PLEX NAME") {
    return 130;
  }
  // 7. Long text descriptions (e.g. DESCRIPTION, SCOPE, GROUND FLOOR SOG PIPING)
  if (
    h.includes("DESCRIPTION") ||
    h.includes("PARTICULARS") ||
    h.includes("SCOPE") ||
    h.includes("PIPING") ||
    h.includes("WORK") ||
    h.includes("ITEM")
  ) {
    return 220;
  }
  // Fallback: If table has many columns (> 7), keep default compact (120px)
  return table.headers.length > 7 ? 120 : 160;
}

/** Resolves semantic text alignment for headers and cell content. */
export function getColumnAlignment(
  table: CustomTable,
  index: number,
  isHeading: boolean,
): {
  thAlign: "text-left" | "text-center" | "text-right";
  tdAlign: "text-left" | "text-center" | "text-right";
} {
  if (isHeading) return { thAlign: "text-left", tdAlign: "text-left" };
  const h = (table.headers[index] ?? "").trim().toUpperCase();
  if (
    index === 0 &&
    (h === "#" ||
      h === "SN" ||
      h === "S.N." ||
      h === "S/N" ||
      h === "NO" ||
      h === "SL NO" ||
      h === "SR NO")
  ) {
    return { thAlign: "text-center", tdAlign: "text-center" };
  }
  if (h === "#" || h === "SN" || h === "S.N." || h === "NO") {
    return { thAlign: "text-center", tdAlign: "text-center" };
  }
  if (
    index === table.amountColumnIndex ||
    h === "AMOUNT" ||
    h === "TOTAL" ||
    h === "RATE" ||
    h === "PRICE"
  ) {
    return { thAlign: "text-right", tdAlign: "text-right" };
  }
  if (
    h === "QTY" ||
    h === "QUANTITY" ||
    h === "%" ||
    h.endsWith("%") ||
    h.includes("PERCENT")
  ) {
    return { thAlign: "text-center", tdAlign: "text-center" };
  }
  return { thAlign: "text-left", tdAlign: "text-left" };
}

/** Domain grid: dimensions are user document data; entity tables use DataTable. */
export function DocumentTableEditor({
  table,
  currency,
  onChange,
  isLast = true,
  disabled = false,
}: {
  table: CustomTable;
  currency: string;
  onChange: (table: CustomTable) => void;
  isLast?: boolean;
  disabled?: boolean;
}) {
  const [selected, setSelected] = useState<[number, number]>([0, 0]);
  const [importing, setImporting] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [openMenuRow, setOpenMenuRow] = useState<number | null>(null);
  const [error, setError] = useState("");
  const grid = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target?.closest("[data-row-menu]")) {
        setOpenMenuRow(null);
      }
    };
    if (openMenuRow !== null) {
      document.addEventListener("mousedown", handleOutsideClick);
    }
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, [openMenuRow]);

  function change(action: (next: CustomTable) => void) {
    if (disabled) return;
    try {
      const next = structuredClone(table);
      action(next);
      onChange(next);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Table could not be changed.");
    }
  }

  function addColumn(atIndex?: number) {
    change((t) => {
      // Default: insert before Amount column if Amount is last, or at the end
      const insertIdx =
        atIndex !== undefined
          ? Math.max(0, Math.min(atIndex, t.headers.length))
          : t.amountColumnIndex !== null &&
              t.amountColumnIndex === t.headers.length - 1
            ? t.headers.length - 1
            : t.headers.length;

      const newHeaderName = `Column ${t.headers.length + 1}`;
      t.headers.splice(insertIdx, 0, newHeaderName);

      t.rows.forEach((row) => {
        const isHeading =
          row.length > 1 && row.slice(1).every((c) => c === "<<");
        row.splice(insertIdx, 0, isHeading ? "<<" : "");
      });

      if (t.columnWidths) {
        t.columnWidths.splice(insertIdx, 0, 120);
      }

      // Update role column indices if shifted
      for (const key of [
        "amountColumnIndex",
        "quantityColumnIndex",
        "rateColumnIndex",
      ] as const) {
        const v = t[key];
        if (v !== null && v >= insertIdx) {
          t[key] = v + 1;
        }
      }
    });
  }

  function moveColumn(from: number, to: number) {
    if (to < 0 || to >= table.headers.length) return;
    change((t) => {
      const [h] = t.headers.splice(from, 1);
      t.headers.splice(to, 0, h!);
      t.rows.forEach((row) => {
        const [cell] = row.splice(from, 1);
        row.splice(to, 0, cell ?? "");
      });
      if (t.columnWidths) {
        const [w] = t.columnWidths.splice(from, 1);
        t.columnWidths.splice(to, 0, w ?? 150);
      }
      for (const key of [
        "amountColumnIndex",
        "quantityColumnIndex",
        "rateColumnIndex",
      ] as const) {
        const v = t[key];
        if (v === from) t[key] = to;
        else if (v !== null && from < to && v > from && v <= to) t[key] = v - 1;
        else if (v !== null && from > to && v >= to && v < from) t[key] = v + 1;
      }
    });
  }

  function removeColumn(index: number) {
    change((t) => {
      if (t.headers.length <= 1)
        throw Error("Table must have at least one column");
      t.headers.splice(index, 1);
      t.rows.forEach((row) => row.splice(index, 1));
      if (t.columnWidths) t.columnWidths.splice(index, 1);
      for (const key of [
        "amountColumnIndex",
        "quantityColumnIndex",
        "rateColumnIndex",
      ] as const) {
        const v = t[key];
        if (v === index) {
          t[key] =
            key === "amountColumnIndex"
              ? Math.max(0, t.headers.length - 1)
              : null;
        } else if (v !== null && v > index) {
          t[key] = v - 1;
        }
      }
    });
  }

  function resize(axis: "column" | "row", index: number, delta: number) {
    change((t) => {
      if (axis === "column") {
        t.columnWidths = Array.from(
          { length: t.headers.length },
          (_, i) => getColumnWidth(t, i),
        );
        t.columnWidths[index] = Math.min(
          2000,
          Math.max(45, t.columnWidths[index]! + delta),
        );
      } else {
        t.rowHeights = Array.from(
          { length: t.rows.length },
          (_, i) => t.rowHeights?.[i] ?? 40,
        );
        t.rowHeights[index] = Math.min(
          2000,
          Math.max(28, t.rowHeights[index]! + delta),
        );
      }
    });
  }

  function focus(row: number, col: number) {
    const next = grid.current?.querySelector<HTMLTextAreaElement>(
      `[data-cell="${row}:${col}"]`,
    );
    next?.focus();
    next?.select();
  }

  function navigate(row: number, col: number, key: string, shift: boolean) {
    let rr = row,
      cc = col;
    for (let n = 0; n <= table.headers.length * (table.rows.length + 1); n++) {
      if (key === "Enter" || key === "ArrowDown") rr += shift ? -1 : 1;
      else if (key === "ArrowUp") rr--;
      else {
        cc += shift ? -1 : 1;
        if (cc >= table.headers.length) {
          cc = 0;
          rr++;
        }
        if (cc < 0) {
          cc = table.headers.length - 1;
          rr--;
        }
      }
      if (rr < 0) return;
      if (rr >= table.rows.length) {
        change((t) => t.rows.push(t.headers.map(() => "")));
        requestAnimationFrame(() => focus(rr, cc));
        return;
      }
      if (isEditable(table, rr, cc)) {
        focus(rr, cc);
        return;
      }
    }
  }

  function separator(axis: "column" | "row", index: number) {
    return (
      <span
        role="slider"
        aria-label={`Resize ${axis} ${index + 1}`}
        aria-disabled={disabled}
        aria-orientation={axis === "column" ? "vertical" : "horizontal"}
        aria-valuenow={
          axis === "column"
            ? getColumnWidth(table, index)
            : (table.rowHeights?.[index] ?? 40)
        }
        aria-valuemin={axis === "column" ? 45 : 28}
        aria-valuemax={2000}
        tabIndex={disabled ? -1 : 0}
        className={`document-resize document-resize-${axis}`}
        onKeyDown={(e) => {
          if (
            ["ArrowLeft", "ArrowUp", "ArrowDown", "ArrowRight"].includes(e.key)
          ) {
            e.preventDefault();
            resize(
              axis,
              index,
              ["ArrowLeft", "ArrowUp"].includes(e.key) ? -10 : 10,
            );
          }
        }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId) && e.buttons === 1)
            resize(axis, index, axis === "column" ? e.movementX : e.movementY);
        }}
      />
    );
  }

  const actionColWidth = 96;
  const totalTableWidth =
    table.headers.reduce(
      (sum, _, i) => sum + getColumnWidth(table, i),
      0,
    ) + actionColWidth;

  return (
    <section className="space-y-4 min-w-0 max-w-full" aria-label="Document table editor">
      {/* 1. Sleek Toolbar Row: Label, Import, Settings, Add Column */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 min-w-0 max-w-full">
        {/* Table Section Label Input */}
        <div className="relative flex-1">
          <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-muted-foreground">
            <LayoutGrid className="h-4 w-4" />
          </div>
          <input
            type="text"
            disabled={disabled}
            aria-label="Table label"
            value={table.label ?? ""}
            placeholder="Line if required (e.g. Scope of Work, Deliverables, Phase #1)"
            onChange={(e) =>
              change((t) => {
                t.label = e.target.value || null;
              })
            }
            className="w-full pl-9 pr-3 py-1.5 text-xs rounded-lg border border-border/80 bg-surface text-foreground placeholder:text-muted-foreground focus:ring-1 focus:ring-brand focus:border-brand transition-colors h-9 font-medium"
          />
        </div>

        {/* Action Buttons */}
        <div className="flex items-center gap-2 flex-wrap">
          <Button
            type="button"
            disabled={disabled}
            variant="secondary"
            size="sm"
            onClick={() => setImporting(true)}
            className="gap-1.5 h-9 text-xs font-medium cursor-pointer"
          >
            <FileSpreadsheet className="h-3.5 w-3.5 text-brand" />
            <span>Import Excel</span>
          </Button>

          <Button
            type="button"
            disabled={disabled}
            variant="secondary"
            size="sm"
            onClick={() => setSettingsOpen(true)}
            className="gap-1.5 h-9 text-xs font-medium cursor-pointer"
          >
            <Settings2 className="h-3.5 w-3.5 text-muted-foreground" />
            <span>Columns & Settings</span>
          </Button>

          <Button
            type="button"
            disabled={disabled}
            variant="secondary"
            size="sm"
            onClick={() => addColumn()}
            className="gap-1.5 h-9 text-xs font-medium cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Add column</span>
          </Button>
        </div>
      </div>

      {/* 2. High-Density Spreadsheet Table Grid */}
      <div
        ref={grid}
        className="w-full max-w-full overflow-x-auto rounded-xl border border-border/80 shadow-2xs bg-surface"
        tabIndex={0}
        role="region"
        aria-label="Editable document table"
      >
        <table
          role="grid"
          aria-label="Editable document cells"
          style={{ minWidth: "100%", width: `${totalTableWidth}px` }}
          className="border-collapse border border-border/80 text-xs table-fixed"
        >
          <thead>
            <tr className="bg-surface-subtle/80 text-muted-foreground uppercase tracking-wider text-[11px] font-semibold">
              {/* Dynamic Column Headers directly from table.headers (No duplicate fake # column) */}
              {table.headers.map((h, i) => {
                const colWidth = getColumnWidth(table, i);
                const { thAlign } = getColumnAlignment(table, i, false);
                const isFirstColHash =
                  i === 0 &&
                  (h === "#" ||
                    h.toUpperCase() === "SN" ||
                    h.toUpperCase() === "NO");
                return (
                  <th
                    key={i}
                    scope="col"
                    style={{
                      width: colWidth,
                      minWidth: isFirstColHash ? 45 : 60,
                    }}
                    className={`relative py-2 px-2 border border-border/80 group bg-surface-subtle/70 ${thAlign}`}
                  >
                    <div className="flex items-center gap-1">
                      {/* Header Title Input: clean, editable on click */}
                      <input
                        disabled={disabled}
                        aria-label={`Column ${i + 1} header`}
                        value={h}
                        placeholder={`Column ${i + 1}`}
                        onChange={(e) =>
                          change((t) => {
                            t.headers[i] = e.target.value;
                          })
                        }
                        className={`flex-1 min-w-0 bg-transparent hover:bg-surface focus:bg-surface border border-transparent hover:border-border/60 focus:border-brand focus:ring-1 focus:ring-brand rounded px-1.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-foreground placeholder:text-muted-foreground outline-none transition-colors ${thAlign}`}
                      />

                      {/* Header Actions: Insert Right, Move Left/Right, Delete Column */}
                      <div className="flex items-center gap-0.5 shrink-0 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                        <button
                          type="button"
                          aria-label={`Insert column after ${h || `Column ${i + 1}`}`}
                          title="Insert column to the right"
                          className="h-5 w-5 inline-flex items-center justify-center rounded text-muted-foreground hover:text-foreground hover:bg-surface transition-colors cursor-pointer"
                          disabled={disabled}
                          onClick={() => addColumn(i + 1)}
                        >
                          <Plus className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          aria-label={`Move ${h || `Column ${i + 1}`} left`}
                          title="Move column left"
                          className="h-5 w-5 inline-flex items-center justify-center rounded text-muted-foreground hover:text-foreground hover:bg-surface disabled:opacity-20 transition-colors cursor-pointer"
                          disabled={disabled || i === 0}
                          onClick={() => moveColumn(i, i - 1)}
                        >
                          <ChevronLeft className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          aria-label={`Move ${h || `Column ${i + 1}`} right`}
                          title="Move column right"
                          className="h-5 w-5 inline-flex items-center justify-center rounded text-muted-foreground hover:text-foreground hover:bg-surface disabled:opacity-20 transition-colors cursor-pointer"
                          disabled={disabled || i === table.headers.length - 1}
                          onClick={() => moveColumn(i, i + 1)}
                        >
                          <ChevronRight className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          aria-label={`Remove ${h || `Column ${i + 1}`} column`}
                          title="Remove column"
                          className="h-5 w-5 inline-flex items-center justify-center rounded text-muted-foreground hover:text-destructive hover:bg-destructive/10 disabled:opacity-20 transition-colors cursor-pointer"
                          disabled={disabled || table.headers.length <= 1}
                          onClick={() => removeColumn(i)}
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                    {separator("column", i)}
                  </th>
                );
              })}

              {/* Action Column Header */}
              <th
                scope="col"
                className="w-24 text-center py-2.5 px-2 border border-border/80 uppercase tracking-wider text-[11px] font-semibold"
              >
                ACTION
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/80">
            {table.rows.map((row, ri) => {
              const heading = isHeaderRow(table, ri);
              return (
                <tr
                  key={ri}
                  style={{ height: table.rowHeights?.[ri] ?? 40 }}
                  className={`group hover:bg-surface-subtle/20 transition-colors ${
                    heading ? "bg-surface-subtle/70 font-semibold" : ""
                  }`}
                >
                  {/* Row Data Cells */}
                  {row.map((value, ci) => {
                    if (value === "<<" || value === "^^") return null;
                    const [, end] = horizontalMergeSpan(table, ri, ci);
                    const [, bottom] = verticalMergeSpan(table, ri, ci);
                    const isVerticalMerged = bottom > ri;
                    const computed =
                      hasAutoAmount(table) &&
                      ci === table.amountColumnIndex &&
                      !heading;
                    const { tdAlign } = getColumnAlignment(table, ci, heading);
                    return (
                      <td
                        key={ci}
                        colSpan={end - ci + 1}
                        rowSpan={bottom - ri + 1}
                        onFocus={() => setSelected([ri, ci])}
                        style={{
                          verticalAlign:
                            isVerticalMerged && table.centerMergedCells
                              ? "middle"
                              : "top",
                        }}
                        className={`border border-border/80 p-0 relative ${
                          heading ? "bg-surface-subtle/70" : ""
                        }`}
                      >
                        {computed ? (
                          <div className="px-3 py-2 text-right font-mono tabular-nums font-semibold text-foreground">
                            <MoneyText
                              minor={toMinor(
                                computedAmountForRow(table, ri),
                                exponentForCurrency(currency),
                              )}
                              currency={currency}
                            />
                          </div>
                        ) : (
                          <textarea
                            disabled={disabled}
                            id={`${id}-${ri}-${ci}`}
                            data-cell={`${ri}:${ci}`}
                            aria-label={`Row ${ri + 1} ${heading ? "Heading" : table.headers[ci]}`}
                            value={value}
                            rows={1}
                            onChange={(e) =>
                              change((t) => {
                                t.rows[ri]![ci] = e.target.value;
                              })
                            }
                            onKeyDown={(e) => {
                              if (
                                e.nativeEvent.isComposing ||
                                (e.shiftKey && e.key === "Enter")
                              )
                                return;
                              if (e.key === "Escape") {
                                e.currentTarget.blur();
                                return;
                              }
                              if (
                                e.key === "Tab" ||
                                e.key === "Enter" ||
                                (e.key === "ArrowUp" &&
                                  e.currentTarget.selectionStart === 0) ||
                                (e.key === "ArrowDown" &&
                                  e.currentTarget.selectionEnd === value.length)
                              ) {
                                e.preventDefault();
                                navigate(ri, ci, e.key, e.shiftKey);
                              }
                            }}
                            onPaste={(e) => {
                              const text = e.clipboardData.getData("text/plain");
                              if (/[\t\n\r]/.test(text)) {
                                e.preventDefault();
                                change((t) => pasteGrid(t, text, ri, ci));
                              }
                            }}
                            className={`w-full h-full min-h-[38px] p-2 bg-transparent border-0 focus:ring-1 focus:ring-brand focus:bg-surface text-foreground text-xs resize-none outline-none block ${tdAlign}`}
                          />
                        )}
                      </td>
                    );
                  })}

                  {/* Row Actions Matching Image 1: [ ⊟  ⋮  🗑 ] */}
                  <td className="w-24 border border-border/80 py-1.5 px-2 text-center align-middle relative">
                    <div className="flex items-center justify-center gap-1">
                      {/* 1. Quick Merge / Split Button ⊟ */}
                      <button
                        type="button"
                        disabled={disabled}
                        aria-label={`Merge or split row ${ri + 1}`}
                        title={
                          row.some((c) => c === "<<")
                            ? "Split merged cells in row"
                            : "Merge cells right"
                        }
                        onClick={() => {
                          change((t) => {
                            const hasMerge = t.rows[ri]?.some((c) => c === "<<");
                            if (hasMerge) {
                              // Split all merges in this row
                              t.rows[ri] = t.rows[ri]!.map((c) =>
                                c === "<<" ? "" : c,
                              );
                            } else {
                              const col = selected[0] === ri ? selected[1] : 1;
                              if (col < t.headers.length - 1) {
                                t.rows[ri]![col + 1] = "<<";
                              }
                            }
                          });
                        }}
                        className="h-6 w-6 inline-flex items-center justify-center rounded text-muted-foreground hover:text-foreground hover:bg-surface-subtle transition-colors cursor-pointer"
                      >
                        <SplitSquareVertical className="h-3.5 w-3.5" />
                      </button>

                      {/* 2. More Options Dropdown Trigger ⋮ */}
                      <div className="relative" data-row-menu>
                        <button
                          type="button"
                          aria-label={`Row ${ri + 1} options`}
                          title="Row options"
                          onClick={() =>
                            setOpenMenuRow(openMenuRow === ri ? null : ri)
                          }
                          className="h-6 w-6 inline-flex items-center justify-center rounded text-muted-foreground hover:text-foreground hover:bg-surface-subtle transition-colors cursor-pointer"
                        >
                          <MoreVertical className="h-3.5 w-3.5" />
                        </button>

                        {/* Popover Menu */}
                        {openMenuRow === ri && (
                          <div
                            className="absolute right-0 top-full mt-1 z-50 w-52 rounded-xl border border-border bg-surface p-1 shadow-lg text-left divide-y divide-border/60"
                            onMouseLeave={() => setOpenMenuRow(null)}
                          >
                            <div className="py-1">
                              <button
                                type="button"
                                className="w-full text-left px-2.5 py-1.5 text-xs text-foreground hover:bg-surface-subtle rounded-md transition-colors flex items-center gap-2 cursor-pointer"
                                onClick={() => {
                                  change((t) => {
                                    t.rows.splice(
                                      ri,
                                      0,
                                      t.headers.map(() => ""),
                                    );
                                    t.rowHeights?.splice(ri, 0, 40);
                                  });
                                  setOpenMenuRow(null);
                                }}
                              >
                                <ArrowUp className="h-3 w-3 text-muted-foreground" />
                                <span>Insert above row {ri + 1}</span>
                              </button>
                              <button
                                type="button"
                                className="w-full text-left px-2.5 py-1.5 text-xs text-foreground hover:bg-surface-subtle rounded-md transition-colors flex items-center gap-2 cursor-pointer"
                                onClick={() => {
                                  change((t) => {
                                    t.rows.splice(
                                      ri + 1,
                                      0,
                                      row.map((v) => (v === "^^" ? "" : v)),
                                    );
                                    t.rowHeights?.splice(
                                      ri + 1,
                                      0,
                                      t.rowHeights?.[ri] ?? 40,
                                    );
                                  });
                                  setOpenMenuRow(null);
                                }}
                              >
                                <Copy className="h-3 w-3 text-muted-foreground" />
                                <span>Duplicate row {ri + 1}</span>
                              </button>
                            </div>

                            <div className="py-1">
                              <button
                                type="button"
                                disabled={ri === 0}
                                className="w-full text-left px-2.5 py-1.5 text-xs text-foreground hover:bg-surface-subtle rounded-md transition-colors flex items-center gap-2 disabled:opacity-30 cursor-pointer"
                                onClick={() => {
                                  change((t) => {
                                    t.rows.splice(
                                      ri - 1,
                                      0,
                                      t.rows.splice(ri, 1)[0]!,
                                    );
                                    if (t.rowHeights)
                                      t.rowHeights.splice(
                                        ri - 1,
                                        0,
                                        t.rowHeights.splice(ri, 1)[0]!,
                                      );
                                  });
                                  setOpenMenuRow(null);
                                }}
                              >
                                <ChevronUp className="h-3 w-3 text-muted-foreground" />
                                <span>Move row up</span>
                              </button>
                              <button
                                type="button"
                                disabled={ri >= table.rows.length - 1}
                                className="w-full text-left px-2.5 py-1.5 text-xs text-foreground hover:bg-surface-subtle rounded-md transition-colors flex items-center gap-2 disabled:opacity-30 cursor-pointer"
                                onClick={() => {
                                  change((t) => {
                                    t.rows.splice(
                                      ri + 1,
                                      0,
                                      t.rows.splice(ri, 1)[0]!,
                                    );
                                    if (t.rowHeights)
                                      t.rowHeights.splice(
                                        ri + 1,
                                        0,
                                        t.rowHeights.splice(ri, 1)[0]!,
                                      );
                                  });
                                  setOpenMenuRow(null);
                                }}
                              >
                                <ChevronDown className="h-3 w-3 text-muted-foreground" />
                                <span>Move row down</span>
                              </button>
                            </div>

                            <div className="py-1">
                              {/* Merge Selected Cell Down */}
                              {ri < table.rows.length - 1 && (
                                <button
                                  type="button"
                                  className="w-full text-left px-2.5 py-1.5 text-xs text-foreground hover:bg-surface-subtle rounded-md transition-colors flex items-center gap-2 cursor-pointer"
                                  onClick={() => {
                                    change((t) => {
                                      const col = selected[0] === ri ? selected[1] : 0;
                                      if (ri + 1 < t.rows.length) {
                                        t.rows[ri + 1]![col] = "^^";
                                      }
                                    });
                                    setOpenMenuRow(null);
                                  }}
                                >
                                  <SplitSquareVertical className="h-3 w-3 text-muted-foreground" />
                                  <span>Merge cell down (^^)</span>
                                </button>
                              )}
                              {(row.some((c) => c === "^^") ||
                                (ri + 1 < table.rows.length &&
                                  table.rows[ri + 1]?.some((c) => c === "^^"))) && (
                                <button
                                  type="button"
                                  className="w-full text-left px-2.5 py-1.5 text-xs text-foreground hover:bg-surface-subtle rounded-md transition-colors flex items-center gap-2 cursor-pointer"
                                  onClick={() => {
                                    change((t) => {
                                      t.rows[ri] = t.rows[ri]!.map((c) =>
                                        c === "^^" ? "" : c,
                                      );
                                      if (ri + 1 < t.rows.length) {
                                        t.rows[ri + 1] = t.rows[ri + 1]!.map((c) =>
                                          c === "^^" ? "" : c,
                                        );
                                      }
                                    });
                                    setOpenMenuRow(null);
                                  }}
                                >
                                  <SplitSquareVertical className="h-3 w-3 text-muted-foreground" />
                                  <span>Split vertical merges</span>
                                </button>
                              )}
                              <button
                                type="button"
                                className="w-full text-left px-2.5 py-1.5 text-xs text-foreground hover:bg-surface-subtle rounded-md transition-colors flex items-center gap-2 cursor-pointer"
                                onClick={() => {
                                  change((t) => {
                                    if (heading) splitHeaderRow(t, ri);
                                    else convertToHeaderRow(t, ri);
                                  });
                                  setOpenMenuRow(null);
                                }}
                              >
                                <Heading className="h-3 w-3 text-muted-foreground" />
                                <span>
                                  {heading
                                    ? "Split heading row"
                                    : "Convert to heading"}
                                </span>
                              </button>
                            </div>
                          </div>
                        )}
                      </div>

                      {/* 3. Delete Row Button 🗑 */}
                      <button
                        type="button"
                        disabled={disabled}
                        aria-label={`Delete row ${ri + 1}`}
                        title="Delete row"
                        onClick={() =>
                          change((t) => {
                            t.rows.splice(ri, 1);
                            t.rowHeights?.splice(ri, 1);
                          })
                        }
                        className="h-6 w-6 inline-flex items-center justify-center rounded text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors disabled:opacity-20 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    {separator("row", ri)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* 3. Bottom Row Actions & Subtotal */}
      <div className="flex items-center justify-between flex-wrap gap-3 pt-1">
        <div className="flex items-center gap-2">
          <Button
            type="button"
            disabled={disabled}
            variant="secondary"
            size="sm"
            className="gap-1.5 text-xs h-8 cursor-pointer"
            onClick={() => change((t) => t.rows.push(t.headers.map(() => "")))}
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Add row</span>
          </Button>
          <Button
            type="button"
            disabled={disabled}
            variant="ghost"
            size="sm"
            className="gap-1.5 text-xs h-8 cursor-pointer text-muted-foreground hover:text-foreground"
            onClick={() => change((t) => addHeaderRow(t))}
          >
            <Heading className="h-3.5 w-3.5" />
            <span>Add heading row</span>
          </Button>
        </div>

        {table.showSubtotal && (
          <div className="text-right text-xs text-muted-foreground">
            Table Subtotal:{" "}
            <span className="font-mono text-sm font-bold text-foreground ml-1">
              <MoneyText
                minor={subtotalMinor(table, exponentForCurrency(currency))}
                currency={currency}
              />
            </span>
          </div>
        )}
      </div>

      {error && <InlineAlert tone="error">{error}</InlineAlert>}

      {/* 4. Modal Dialogs: Import Spreadsheet & Settings */}
      {importing && (
        <TableImportDialog
          existing={table}
          onImport={onChange}
          close={() => setImporting(false)}
        />
      )}

      <Dialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        title="Columns & Table Settings"
        description="Configure column templates, automated calculations, and PDF styling."
        footer={
          <Button
            variant="primary"
            size="sm"
            onClick={() => setSettingsOpen(false)}
          >
            Done
          </Button>
        }
      >
        <div className="space-y-4 py-2 text-xs">
          {/* Quick Column Templates */}
          <div>
            <label className="block font-semibold text-foreground mb-1.5">
              Column Template
            </label>
            <select
              disabled={disabled}
              defaultValue=""
              onChange={(e) =>
                change((t) => {
                  const detailed = e.target.value === "detailed";
                  const simple = e.target.value === "simple";
                  t.headers = simple
                    ? ["#", "Item description", "Amount"]
                    : detailed
                      ? [
                          "#",
                          "Item description",
                          "Unit",
                          "Quantity",
                          "Rate",
                          "Amount",
                        ]
                      : ["#", "Item description", "Quantity", "Rate", "Amount"];
                  t.rows = t.rows.map((row) =>
                    t.headers.map((_, i) => row[i] ?? ""),
                  );
                  t.amountColumnIndex = t.headers.length - 1;
                  t.quantityColumnIndex = simple ? null : detailed ? 3 : 2;
                  t.rateColumnIndex = simple ? null : detailed ? 4 : 3;
                  t.columnWidths = null;
                })
              }
              className="w-full h-8 px-2.5 rounded-lg border border-border bg-surface text-foreground"
            >
              <option value="">Choose preset template...</option>
              <option value="standard">Standard (Qty × Rate = Amount)</option>
              <option value="detailed">Detailed (Unit, Qty, Rate, Amount)</option>
              <option value="simple">Simple (Description & Amount)</option>
            </select>
          </div>

          {/* Manage Columns Section in Settings Modal */}
          <div className="pt-2 border-t border-border/60 space-y-2">
            <div className="flex items-center justify-between">
              <span className="block font-semibold text-foreground">
                Current Columns ({table.headers.length})
              </span>
              <button
                type="button"
                onClick={() => addColumn()}
                className="text-xs text-brand hover:underline inline-flex items-center gap-1 font-medium cursor-pointer"
              >
                <Plus className="h-3 w-3" />
                <span>Add new column</span>
              </button>
            </div>
            <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
              {table.headers.map((h, i) => (
                <div
                  key={i}
                  className="flex items-center gap-2 bg-surface-subtle/50 p-1.5 rounded-lg border border-border/60"
                >
                  <span className="text-muted-foreground font-mono text-[11px] w-5 text-center">
                    {i + 1}
                  </span>
                  <input
                    type="text"
                    value={h}
                    onChange={(e) =>
                      change((t) => {
                        t.headers[i] = e.target.value;
                      })
                    }
                    className="flex-1 h-7 px-2 text-xs rounded border border-border bg-surface text-foreground font-medium"
                  />
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={i === 0}
                      onClick={() => moveColumn(i, i - 1)}
                      title="Move up"
                      className="h-6 w-6 inline-flex items-center justify-center rounded text-muted-foreground hover:text-foreground disabled:opacity-20 cursor-pointer"
                    >
                      <ChevronUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={i === table.headers.length - 1}
                      onClick={() => moveColumn(i, i + 1)}
                      title="Move down"
                      className="h-6 w-6 inline-flex items-center justify-center rounded text-muted-foreground hover:text-foreground disabled:opacity-20 cursor-pointer"
                    >
                      <ChevronDown className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={table.headers.length <= 1}
                      onClick={() => removeColumn(i)}
                      title="Delete column"
                      className="h-6 w-6 inline-flex items-center justify-center rounded text-muted-foreground hover:text-destructive disabled:opacity-20 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Column Roles */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-border/60">
            {(
              [
                ["amountColumnIndex", "Amount column"],
                ["quantityColumnIndex", "Quantity column"],
                ["rateColumnIndex", "Rate column"],
              ] as const
            ).map(([key, label]) => (
              <div key={key}>
                <label className="block font-medium text-muted-foreground mb-1">
                  {label}
                </label>
                <select
                  disabled={disabled}
                  value={table[key] ?? ""}
                  onChange={(e) =>
                    change((t) => {
                      t[key] =
                        e.target.value === "" ? null : Number(e.target.value);
                    })
                  }
                  className="w-full h-8 px-2 rounded-lg border border-border bg-surface text-foreground"
                >
                  <option value="">None</option>
                  {table.headers.map((h, i) => (
                    <option key={i} value={i}>
                      {h || `Column ${i + 1}`}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>

          {/* Display Toggles */}
          <div className="pt-2 border-t border-border/60 space-y-2">
            <span className="block font-semibold text-foreground mb-1">
              Display & PDF Options
            </span>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  ["showSubtotal", "Show table subtotal"],
                  ["showTotal", "Show document total"],
                  ["boxedTotal", "Box total in PDF"],
                  ["centerMergedCells", "Center merged cells"],
                ] as const
              )
                .filter(([k]) => isLast || k !== "showTotal")
                .map(([key, label]) => (
                  <label
                    key={key}
                    className="flex items-center gap-2 cursor-pointer select-none"
                  >
                    <input
                      disabled={disabled}
                      type="checkbox"
                      checked={Boolean(table[key])}
                      onChange={(e) =>
                        change((t) => {
                          t[key] = e.target.checked;
                        })
                      }
                      className="rounded border-border text-brand focus:ring-brand"
                    />
                    <span className="text-foreground">{label}</span>
                  </label>
                ))}
            </div>
          </div>

          {/* PDF Sizing & Orientation */}
          <div className="grid grid-cols-3 gap-3 pt-2 border-t border-border/60">
            <div>
              <label className="block font-medium text-muted-foreground mb-1">
                PDF Font Size
              </label>
              <input
                disabled={disabled}
                type="number"
                min={6}
                max={32}
                value={table.fontSize ?? ""}
                placeholder="Default"
                onChange={(e) =>
                  change((t) => {
                    t.fontSize =
                      e.target.value === "" ? null : Number(e.target.value);
                  })
                }
                className="w-full h-8 px-2 rounded-lg border border-border bg-surface text-foreground font-mono"
              />
            </div>
            <div>
              <label className="block font-medium text-muted-foreground mb-1">
                PDF Cell Padding
              </label>
              <input
                disabled={disabled}
                type="number"
                min={0}
                max={30}
                value={table.cellPadding ?? ""}
                placeholder="Default"
                onChange={(e) =>
                  change((t) => {
                    t.cellPadding =
                      e.target.value === "" ? null : Number(e.target.value);
                  })
                }
                className="w-full h-8 px-2 rounded-lg border border-border bg-surface text-foreground font-mono"
              />
            </div>
            <div>
              <label className="block font-medium text-muted-foreground mb-1">
                PDF Orientation
              </label>
              <select
                disabled={disabled}
                value={table.orientation ?? ""}
                onChange={(e) =>
                  change((t) => {
                    t.orientation =
                      e.target.value === ""
                        ? null
                        : (e.target.value as "portrait" | "landscape");
                  })
                }
                className="w-full h-8 px-2 rounded-lg border border-border bg-surface text-foreground"
              >
                <option value="">Automatic</option>
                <option value="portrait">Portrait</option>
                <option value="landscape">Landscape</option>
              </select>
            </div>
          </div>
        </div>
      </Dialog>
    </section>
  );
}
