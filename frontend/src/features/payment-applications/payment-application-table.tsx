import { useState } from "react";
import { ArrowDown, ArrowUp, Columns3, Copy, Heading, Plus, Trash2, TriangleAlert } from "lucide-react";
import {
  Button,
  ButtonGroup,
  Checkbox,
  IconButton,
  Input,
  MoneyInput,
  Popover,
  RowActions,
} from "../../design-system";
import { exponentForCurrency, fromMinor } from "../../domain/money";
import { formatNumber } from "../../domain/number-format";
import {
  computeLineProgress,
  newPaymentApplicationLine,
  updateLinePreviousPercent,
  updateLineQuantityPrice,
  updateLineScheduledTotal,
  type PaymentApplicationColumnKey,
  type PaymentApplicationColumnLabels,
  type PaymentApplicationCustomColumn,
  type PaymentApplicationCustomColumnWidth,
  type PaymentApplicationLine,
} from "../../domain/payment-application";
import {
  CellNumberInput,
  CellTextInput,
  CellTextareaInput,
  ProgressCellInput,
} from "./cell-inputs";
import "./payment-applications.css";

export interface PaymentApplicationTableProps {
  lines: PaymentApplicationLine[];
  onChange?: (lines: PaymentApplicationLine[]) => void;
  customColumns?: PaymentApplicationCustomColumn[];
  onCustomColumnsChange?: (columns: PaymentApplicationCustomColumn[]) => void;
  hideTotalInPdf?: boolean;
  onHideTotalInPdfChange?: (hide: boolean) => void;
  columnLabels?: PaymentApplicationColumnLabels;
  onColumnLabelsChange?: (labels: PaymentApplicationColumnLabels) => void;
  autoMergeColumns?: string[];
  onAutoMergeColumnsChange?: (columns: string[]) => void;
  currency: string;
  readOnly?: boolean;
  onAddLine?: () => void;
}

/** 11 schedule-of-values columns plus the actions column in editable mode. */
const BASE_COLUMNS = 11;

function formatCellAmount(minor: number, currency: string): string {
  const exp = exponentForCurrency(currency);
  return formatNumber(fromMinor(minor, exp), {
    locale: "en-US",
    minimumFractionDigits: exp,
    maximumFractionDigits: exp,
  });
}

function lineKey(line: PaymentApplicationLine): string {
  return line.contract_item_id != null
    ? `contract-${line.contract_item_id}`
    : `item-${line.item_number}`;
}

function quantityAsNumber(line: PaymentApplicationLine): number {
  if (typeof line.quantity === "number") {
    return Number.isFinite(line.quantity) ? line.quantity : 0;
  }
  const raw = String(line.quantity ?? "").trim();
  if (!raw || raw === "-" || raw === "—" || raw === "<<" || raw === "^^") return 0;
  if (/\d/.test(raw)) {
    const qty = Number(raw);
    return Number.isFinite(qty) ? qty : 0;
  }
  return 1;
}

export function PaymentApplicationTable({
  lines,
  onChange,
  customColumns = [],
  onCustomColumnsChange,
  hideTotalInPdf = false,
  onHideTotalInPdfChange,
  columnLabels = {},
  onColumnLabelsChange,
  autoMergeColumns = [],
  onAutoMergeColumnsChange,
  currency,
  readOnly = false,
  onAddLine,
}: PaymentApplicationTableProps) {
  const editable = !readOnly && Boolean(onChange);
  const canAdd = !readOnly && Boolean(onChange || onAddLine);
  const canEditColumns = editable && Boolean(onCustomColumnsChange);
  const [defaultMode, setDefaultMode] = useState<"percent" | "qty">("percent");
  const [rowModes, setRowModes] = useState<Record<string, "percent" | "qty">>({});
  const [tableOptionsOpen, setTableOptionsOpen] = useState(false);
  const [editingHeader, setEditingHeader] = useState<PaymentApplicationColumnKey | null>(null);

  const toggleAutoMerge = (colKey: string, checked: boolean) => {
    if (!onAutoMergeColumnsChange) return;
    const next = checked
      ? Array.from(new Set([...autoMergeColumns, colKey]))
      : autoMergeColumns.filter((k) => k !== colKey);
    onAutoMergeColumnsChange(next);
  };

  const updateColumnLabel = (key: PaymentApplicationColumnKey, value: string) => {
    if (!onColumnLabelsChange) return;
    const next: PaymentApplicationColumnLabels = { ...columnLabels };
    if (value.trim()) {
      next[key] = value;
    } else {
      delete next[key];
    }
    onColumnLabelsChange(next);
  };

  const renderHeaderLabel = (key: PaymentApplicationColumnKey, fallback: string) => {
    const label = columnLabels[key]?.trim() || fallback;
    if (!editable || !onColumnLabelsChange) return label;
    if (editingHeader === key) {
      return (
        <Input
          autoFocus
          aria-label={`Rename ${fallback} column`}
          defaultValue={columnLabels[key] ?? ""}
          placeholder={fallback}
          onBlur={(e) => {
            updateColumnLabel(key, e.target.value);
            setEditingHeader(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              updateColumnLabel(key, e.currentTarget.value);
              setEditingHeader(null);
            } else if (e.key === "Escape") {
              setEditingHeader(null);
            }
          }}
        />
      );
    }
    return (
      <button
        type="button"
        className="w-full text-inherit font-inherit uppercase hover:underline cursor-pointer bg-transparent border-0 p-0"
        title="Click to rename column"
        onClick={() => setEditingHeader(key)}
      >
        {label}
      </button>
    );
  };

  const getCellMergeKey = (colKey: string, rowIdx: number): string => {
    const l = lines[rowIdx];
    if (!l || l.unit_of_measure === "HEADING") return "";
    if (colKey === "sn") return String(l.item_number || rowIdx + 1);
    if (colKey === "description") return l.description;
    if (colKey === "quantity") {
      return l.quantity !== undefined && l.quantity !== null
        ? String(l.quantity)
        : "";
    }
    if (colKey === "unit_price") return String(l.unit_price_minor ?? 0);
    if (colKey === "total") return String(l.total_amount_minor ?? 0);
    const col = customColumns.find((c) => c.id === colKey);
    return col ? (col.values[rowIdx] ?? "") : "";
  };

  const getMergeSpan = (
    colKey: string,
    rowIdx: number,
  ): { skip: boolean; rowSpan: number } => {
    if (!autoMergeColumns.includes(colKey)) return { skip: false, rowSpan: 1 };
    const val = getCellMergeKey(colKey, rowIdx);
    if (!val.trim()) return { skip: false, rowSpan: 1 };
    const snVal = getCellMergeKey("sn", rowIdx);
    const matchesRow = (otherIdx: number) =>
      getCellMergeKey(colKey, otherIdx) === val &&
      (colKey === "sn" || getCellMergeKey("sn", otherIdx) === snVal);

    if (rowIdx > 0 && matchesRow(rowIdx - 1)) {
      return { skip: true, rowSpan: 1 };
    }
    let span = 1;
    while (rowIdx + span < lines.length && matchesRow(rowIdx + span)) {
      span += 1;
    }
    return { skip: false, rowSpan: span };
  };

  const replaceSpan = (
    startIdx: number,
    span: number,
    updater: (l: PaymentApplicationLine) => PaymentApplicationLine,
  ) => {
    if (!onChange) return;
    const endIdx = startIdx + Math.max(1, span);
    onChange(
      lines.map((l, i) => (i >= startIdx && i < endIdx ? updater(l) : l)),
    );
  };

  const getRowMode = (line: PaymentApplicationLine): "percent" | "qty" => {
    if (quantityAsNumber(line) <= 0) return "percent";
    return rowModes[lineKey(line)] ?? defaultMode;
  };

  const setRowMode = (line: PaymentApplicationLine, mode: "percent" | "qty") => {
    if (quantityAsNumber(line) <= 0) return;
    setRowModes((prev) => ({ ...prev, [lineKey(line)]: mode }));
  };

  const toggleRowMode = (line: PaymentApplicationLine) => {
    const current = getRowMode(line);
    setRowMode(line, current === "qty" ? "percent" : "qty");
  };

  const setAllRowsMode = (mode: "percent" | "qty") => {
    setDefaultMode(mode);
    setRowModes({});
  };

  const activeModes = lines
    .filter((l) => quantityAsNumber(l) > 0)
    .map((l) => getRowMode(l));
  const tableModeSummary: "percent" | "qty" | "mixed" =
    activeModes.length === 0
      ? defaultMode
      : activeModes.every((m) => m === "percent")
        ? "percent"
        : activeModes.every((m) => m === "qty")
          ? "qty"
          : "mixed";

  const replaceLine = (index: number, next: PaymentApplicationLine) => {
    if (!editable) return;
    onChange?.(lines.map((l, i) => (i === index ? next : l)));
  };

  const handleRemoveLine = (index: number) => {
    if (!editable) return;
    onChange?.(lines.filter((_, i) => i !== index));
    if (onCustomColumnsChange && customColumns.length > 0) {
      onCustomColumnsChange(
        customColumns.map((col) => ({
          ...col,
          values: col.values.filter((_, i) => i !== index),
        })),
      );
    }
  };

  const nextItemNumber = (list: PaymentApplicationLine[]) =>
    String(
      list.reduce((max, line) => {
        const n = Number(line.item_number);
        return Number.isFinite(n) && n > max ? n : max;
      }, 0) + 1,
    );

  const handleAdd = () => {
    if (onAddLine) {
      onAddLine();
      return;
    }
    if (onChange) {
      onChange([...lines, newPaymentApplicationLine(nextItemNumber(lines))]);
      if (onCustomColumnsChange && customColumns.length > 0) {
        onCustomColumnsChange(
          customColumns.map((col) => ({
            ...col,
            values: [...col.values, ""],
          })),
        );
      }
    }
  };

  const handleAddHeading = () => {
    if (!editable) return;
    const heading: PaymentApplicationLine = {
      ...newPaymentApplicationLine(nextItemNumber(lines)),
      description: "Section Heading",
      quantity: 0,
      unit_of_measure: "HEADING",
      unit_price_minor: 0,
      total_amount_minor: 0,
      previous_progress_percent: 0,
      current_progress_percent: 0,
      overall_progress_percent: 0,
      previous_amount_minor: 0,
      current_amount_minor: 0,
      cumulative_amount_minor: 0,
    };
    onChange?.([...lines, heading]);
    if (onCustomColumnsChange && customColumns.length > 0) {
      onCustomColumnsChange(
        customColumns.map((col) => ({ ...col, values: [...col.values, ""] })),
      );
    }
  };

  const handleInsertAbove = (index: number) => {
    if (!editable) return;
    const inserted = newPaymentApplicationLine(nextItemNumber(lines));
    const next = [...lines];
    next.splice(index, 0, inserted);
    onChange?.(next);
    if (onCustomColumnsChange && customColumns.length > 0) {
      onCustomColumnsChange(
        customColumns.map((col) => {
          const vals = lines.map((_, i) => col.values[i] ?? "");
          vals.splice(index, 0, "");
          return { ...col, values: vals };
        }),
      );
    }
  };

  const handleDuplicateRow = (index: number) => {
    if (!editable) return;
    const src = lines[index];
    if (!src) return;
    const copy: PaymentApplicationLine = {
      ...src,
      contract_item_id: null,
      item_number: nextItemNumber(lines),
    };
    const next = [...lines];
    next.splice(index + 1, 0, copy);
    onChange?.(next);
    if (onCustomColumnsChange && customColumns.length > 0) {
      onCustomColumnsChange(
        customColumns.map((col) => {
          const vals = lines.map((_, i) => col.values[i] ?? "");
          vals.splice(index + 1, 0, vals[index] ?? "");
          return { ...col, values: vals };
        }),
      );
    }
  };

  const handleMoveRow = (from: number, to: number) => {
    if (!editable || to < 0 || to >= lines.length || from === to) return;
    const next = [...lines];
    const [moved] = next.splice(from, 1);
    if (!moved) return;
    next.splice(to, 0, moved);
    onChange?.(next);
    if (onCustomColumnsChange && customColumns.length > 0) {
      onCustomColumnsChange(
        customColumns.map((col) => {
          const vals = lines.map((_, i) => col.values[i] ?? "");
          const [movedVal] = vals.splice(from, 1);
          vals.splice(to, 0, movedVal ?? "");
          return { ...col, values: vals };
        }),
      );
    }
  };

  const handleToggleHeading = (index: number) => {
    if (!editable) return;
    const src = lines[index];
    if (!src) return;
    const isHeading = src.unit_of_measure === "HEADING";
    const next: PaymentApplicationLine = isHeading
      ? {
          ...src,
          unit_of_measure: "NOS",
          quantity: 1,
        }
      : {
          ...src,
          unit_of_measure: "HEADING",
          quantity: 0,
          unit_price_minor: 0,
          total_amount_minor: 0,
          previous_progress_percent: 0,
          current_progress_percent: 0,
          overall_progress_percent: 0,
          previous_amount_minor: 0,
          current_amount_minor: 0,
          cumulative_amount_minor: 0,
        };
    replaceLine(index, next);
  };

  const rowMenuItems = (idx: number, sn: string, isHeading: boolean) => [
    {
      label: `Insert above row ${sn}`,
      icon: <Plus aria-hidden="true" />,
      onSelect: () => handleInsertAbove(idx),
    },
    {
      label: `Duplicate row ${sn}`,
      icon: <Copy aria-hidden="true" />,
      onSelect: () => handleDuplicateRow(idx),
    },
    {
      label: "Move row up",
      icon: <ArrowUp aria-hidden="true" />,
      disabled: idx === 0,
      onSelect: () => handleMoveRow(idx, idx - 1),
    },
    {
      label: "Move row down",
      icon: <ArrowDown aria-hidden="true" />,
      disabled: idx === lines.length - 1,
      onSelect: () => handleMoveRow(idx, idx + 1),
    },
    {
      label: isHeading ? "Convert to line item" : "Convert to heading",
      icon: <Heading aria-hidden="true" />,
      onSelect: () => handleToggleHeading(idx),
    },
    {
      label: `Delete row ${sn}`,
      icon: <Trash2 aria-hidden="true" />,
      destructive: true,
      onSelect: () => handleRemoveLine(idx),
    },
  ];

  const handleAddColumn = () => {
    if (!canEditColumns) return;
    const nextNum = customColumns.length + 1;
    onCustomColumnsChange?.([
      ...customColumns,
      {
        id: `col-${Date.now()}-${nextNum}`,
        title: `Column ${nextNum}`,
        values: lines.map(() => ""),
      },
    ]);
  };

  const handleRenameColumn = (colIdx: number, title: string) => {
    if (!canEditColumns) return;
    onCustomColumnsChange?.(
      customColumns.map((col, i) => (i === colIdx ? { ...col, title } : col)),
    );
  };

  const handleColumnWidthChange = (
    colIdx: number,
    width: PaymentApplicationCustomColumnWidth,
  ) => {
    if (!canEditColumns) return;
    onCustomColumnsChange?.(
      customColumns.map((col, i) => (i === colIdx ? { ...col, width } : col)),
    );
  };

  const handleRemoveColumn = (colIdx: number) => {
    if (!canEditColumns) return;
    onCustomColumnsChange?.(customColumns.filter((_, i) => i !== colIdx));
  };

  const handleColumnCellChange = (
    colIdx: number,
    rowIdx: number,
    value: string,
    span = 1,
  ) => {
    if (!canEditColumns) return;
    const endIdx = rowIdx + Math.max(1, span);
    onCustomColumnsChange?.(
      customColumns.map((col, i) => {
        if (i !== colIdx) return col;
        const nextValues = lines.map((_, r) =>
          r >= rowIdx && r < endIdx ? value : (col.values[r] ?? ""),
        );
        return { ...col, values: nextValues };
      }),
    );
  };

  const totals = lines.reduce(
    (acc, line) => ({
      contract: acc.contract + (line.total_amount_minor || 0),
      prev: acc.prev + (line.previous_amount_minor || 0),
      curr: acc.curr + (line.current_amount_minor || 0),
      cum: acc.cum + (line.cumulative_amount_minor || 0),
    }),
    { contract: 0, prev: 0, curr: 0, cum: 0 },
  );

  const columnCount = (editable ? BASE_COLUMNS + 1 : BASE_COLUMNS) + customColumns.length;

  return (
    <div className="payment-apps-container">
      {editable && (
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2">
          <span className="text-xs text-muted-foreground">
            {tableModeSummary === "mixed"
              ? "Mixed mode: click % or No.s on any row to switch it individually."
              : tableModeSummary === "qty"
                ? "Entering work in No.s / Qty (click No.s on any row or type 93% for percentage)."
                : "Entering work in % (click % on any row to switch it to No.s / Qty)."}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <Popover
              open={tableOptionsOpen}
              onOpenChange={setTableOptionsOpen}
              label="Table options"
              trigger={
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  aria-expanded={tableOptionsOpen}
                  onClick={() => setTableOptionsOpen((v) => !v)}
                >
                  <Columns3 size={14} aria-hidden="true" />
                  <span>
                    Table options
                    {(() => {
                      const tags: string[] = [];
                      if (tableModeSummary === "qty") tags.push("No.s");
                      else if (tableModeSummary === "mixed") tags.push("Mixed");
                      if (customColumns.length > 0)
                        tags.push(`+${customColumns.length} col`);
                      if (autoMergeColumns.length > 0)
                        tags.push(`${autoMergeColumns.length} auto-merge`);
                      if (hideTotalInPdf) tags.push("Contract total hidden");
                      return tags.length > 0 ? ` (${tags.join(", ")})` : "";
                    })()}
                  </span>
                </Button>
              }
            >
              <div className="p-3 space-y-3 min-w-64 max-w-80 text-xs">
                <div className="space-y-1.5">
                  <p className="font-semibold text-foreground">Progress entry</p>
                  <ButtonGroup label="Work progress entry mode">
                    <Button
                      type="button"
                      size="sm"
                      variant={tableModeSummary === "percent" ? "primary" : "secondary"}
                      onClick={() => setAllRowsMode("percent")}
                    >
                      Work in %
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant={tableModeSummary === "qty" ? "primary" : "secondary"}
                      onClick={() => setAllRowsMode("qty")}
                    >
                      Work in No.s
                    </Button>
                  </ButtonGroup>
                </div>

                {canEditColumns && (
                  <div className="space-y-2 border-t border-border/60 pt-2">
                    <div className="flex items-center justify-between gap-2">
                      <p className="font-semibold text-foreground">Columns</p>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={handleAddColumn}
                      >
                        <Plus size={14} aria-hidden="true" />
                        <span>Add Column</span>
                      </Button>
                    </div>
                    {customColumns.length > 0 && (
                      <div className="space-y-1.5">
                        <p className="text-muted-foreground">PDF column widths</p>
                        {customColumns.map((col, idx) => {
                          const currentWidth = col.width ?? "auto";
                          return (
                            <div
                              key={col.id}
                              className="flex items-center justify-between gap-2"
                            >
                              <span className="truncate font-medium text-foreground">
                                {col.title.trim() || `Column ${idx + 1}`}
                              </span>
                              <ButtonGroup label={`PDF width for ${col.title || `Column ${idx + 1}`}`}>
                                {(
                                  [
                                    ["auto", "Auto"],
                                    ["narrow", "S"],
                                    ["medium", "M"],
                                    ["wide", "W"],
                                  ] as Array<[PaymentApplicationCustomColumnWidth, string]>
                                ).map(([w, lbl]) => (
                                  <Button
                                    key={w}
                                    type="button"
                                    size="sm"
                                    variant={currentWidth === w ? "primary" : "secondary"}
                                    onClick={() => handleColumnWidthChange(idx, w)}
                                  >
                                    {lbl}
                                  </Button>
                                ))}
                              </ButtonGroup>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {(onAutoMergeColumnsChange || onHideTotalInPdfChange) && (
                  <div className="space-y-2 border-t border-border/60 pt-2">
                    <p className="font-semibold text-foreground">Display &amp; PDF</p>
                    {onAutoMergeColumnsChange && (
                      <Checkbox
                        checked={
                          ["sn", "description", "quantity", "unit_price"].every((k) =>
                            autoMergeColumns.includes(k),
                          )
                        }
                        onCheckedChange={(checked) =>
                          onAutoMergeColumnsChange(
                            checked === true
                              ? Array.from(
                                  new Set([
                                    ...autoMergeColumns,
                                    "sn",
                                    "description",
                                    "quantity",
                                    "unit_price",
                                  ]),
                                )
                              : autoMergeColumns.filter(
                                  (k) =>
                                    !["sn", "description", "quantity", "unit_price"].includes(k),
                                ),
                          )
                        }
                        label="Merge repeated rows"
                      />
                    )}
                    {onHideTotalInPdfChange && (
                      <Checkbox
                        checked={hideTotalInPdf}
                        onCheckedChange={(checked) =>
                          onHideTotalInPdfChange(checked === true)
                        }
                        label="Hide contract total in PDF"
                      />
                    )}
                    {(onAutoMergeColumnsChange ||
                      (onColumnLabelsChange && Object.keys(columnLabels).length > 0)) && (
                      <details className="pt-1">
                        <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
                          Advanced
                        </summary>
                        <div className="space-y-2 pt-2">
                          {onAutoMergeColumnsChange && (
                            <div className="space-y-1.5">
                              <p className="text-muted-foreground">Merge per column</p>
                              <div className="grid grid-cols-2 gap-1.5">
                                {(
                                  [
                                    ["sn", columnLabels.sn?.trim() || "SN"],
                                    ["description", columnLabels.description?.trim() || "DESCRIPTION"],
                                    ["quantity", columnLabels.quantity?.trim() || "QTY"],
                                    ["unit_price", columnLabels.unit_price?.trim() || "UNIT PRICE"],
                                    ["total", columnLabels.total?.trim() || `TOTAL (${currency})`],
                                    ...customColumns.map((col, idx) => [
                                      col.id,
                                      col.title.trim() || `Col ${idx + 1}`,
                                    ]),
                                  ] as Array<[string, string]>
                                ).map(([key, label]) => (
                                  <Checkbox
                                    key={key}
                                    checked={autoMergeColumns.includes(key)}
                                    onCheckedChange={(checked) =>
                                      toggleAutoMerge(key, checked === true)
                                    }
                                    label={label}
                                  />
                                ))}
                              </div>
                            </div>
                          )}
                          {onColumnLabelsChange && Object.keys(columnLabels).length > 0 && (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              onClick={() => onColumnLabelsChange({})}
                            >
                              Reset column names
                            </Button>
                          )}
                        </div>
                      </details>
                    )}
                  </div>
                )}
              </div>
            </Popover>
          </div>
        </div>
      )}
      <div className="payment-apps-grid-wrapper">
        {/* design-standard §7 exemption: 11-column schedule-of-values spreadsheet grid */}
        {/* eslint-disable-next-line local/feature-policy */}
        <table className="payment-apps-spreadsheet" data-testid="payment-application-table">
          <thead>
            <tr>
              <th className="text-center payment-apps-col-sn" style={{ width: 45 }}>
                {renderHeaderLabel("sn", "SN")}
              </th>
              <th className="payment-apps-col-desc" style={{ minWidth: 200 }}>
                {renderHeaderLabel("description", "DESCRIPTION")}
              </th>
              {customColumns.map((col, cIdx) => (
                <th key={col.id} style={{ minWidth: 155 }}>
                  {canEditColumns ? (
                    <div className="flex items-center gap-1">
                      <CellTextInput
                        aria-label={`Column header ${cIdx + 1}`}
                        className="font-semibold"
                        value={col.title}
                        onCommit={(title) => handleRenameColumn(cIdx, title)}
                      />
                      <IconButton
                        label={`Remove column ${col.title || cIdx + 1}`}
                        variant="ghost"
                        size="sm"
                        onClick={() => handleRemoveColumn(cIdx)}
                      >
                        <Trash2 size={12} aria-hidden="true" />
                      </IconButton>
                    </div>
                  ) : (
                    col.title || `Column ${cIdx + 1}`
                  )}
                </th>
              ))}
              <th className="text-center" style={{ width: 96 }}>
                {renderHeaderLabel("quantity", "QTY")}
              </th>
              <th className="text-right" style={{ width: 130 }}>
                {renderHeaderLabel("unit_price", "UNIT PRICE")}
              </th>
              <th className="text-right" style={{ width: 130 }}>
                {renderHeaderLabel("total", `TOTAL (${currency})`)}
              </th>
              <th className="text-right col-prev" style={{ minWidth: 112 }}>
                {tableModeSummary === "qty"
                  ? "PREV WORK (QTY)"
                  : tableModeSummary === "percent"
                    ? "PREV WORK %"
                    : "PREV WORK"}
              </th>
              <th className="text-right col-curr" style={{ minWidth: 112 }}>
                {tableModeSummary === "qty"
                  ? "CURR WORK (QTY)"
                  : tableModeSummary === "percent"
                    ? "CURR WORK %"
                    : "CURR WORK"}
              </th>
              <th className="text-right" style={{ width: 95 }}>
                OVERALL %
              </th>
              <th className="text-right col-prev" style={{ width: 130 }}>
                PREV ({currency})
              </th>
              <th className="text-right col-curr" style={{ width: 130 }}>
                CURR ({currency})
              </th>
              <th className="text-right col-cum" style={{ width: 140 }}>
                CUMULATIVE
              </th>
              {editable && (
                <th className="text-center" style={{ width: 52 }} aria-label="Actions" />
              )}
            </tr>
          </thead>
          <tbody>
            {lines.length === 0 ? (
              <tr>
                <td colSpan={columnCount} className="payment-apps-empty-cell">
                  No line items in this payment application.
                </td>
              </tr>
            ) : (
              lines.map((line, idx) => {
                const isHeading = line.unit_of_measure === "HEADING";
                const isOver = !isHeading && line.overall_progress_percent > 100;
                const sn = line.item_number || String(idx + 1);
                const lineQty = quantityAsNumber(line);
                const rowMode = getRowMode(line);
                const qtyDisplay =
                  line.quantity !== undefined && line.quantity !== null && line.quantity !== ""
                    ? line.unit_of_measure && line.unit_of_measure !== "NOS"
                      ? `${line.quantity} ${line.unit_of_measure}`
                      : String(line.quantity)
                    : "-";

                if (isHeading) {
                  return (
                    <tr key={lineKey(line)} className="payment-apps-tfoot-row">
                      <td className="text-center payment-apps-col-sn" />
                      <td
                        colSpan={10 + customColumns.length}
                        className="payment-apps-col-desc"
                      >
                        {editable ? (
                          <CellTextareaInput
                            aria-label={`Heading for row ${sn}`}
                            className="font-semibold"
                            value={line.description}
                            onCommit={(description) =>
                              replaceLine(idx, { ...line, description })
                            }
                          />
                        ) : (
                          <span className="font-semibold whitespace-pre-wrap">
                            {line.description}
                          </span>
                        )}
                      </td>
                      {editable && (
                        <td className="text-center">
                          <RowActions
                            subject={`Row ${sn}`}
                            items={rowMenuItems(idx, sn, true)}
                          />
                        </td>
                      )}
                    </tr>
                  );
                }

                const snSpan = getMergeSpan("sn", idx);
                const descSpan = getMergeSpan("description", idx);
                const qtySpan = getMergeSpan("quantity", idx);
                const unitPriceSpan = getMergeSpan("unit_price", idx);
                const totalSpan = getMergeSpan("total", idx);

                return (
                  <tr key={lineKey(line)} className={isOver ? "payment-apps-row-over" : undefined}>
                    {!snSpan.skip && (
                      <td
                        rowSpan={snSpan.rowSpan > 1 ? snSpan.rowSpan : undefined}
                        className={`text-center payment-apps-col-sn${snSpan.rowSpan > 1 ? " align-middle" : ""}`}
                        style={{ fontWeight: 500 }}
                      >
                        {sn}
                      </td>
                    )}
                    {!descSpan.skip && (
                      <td
                        rowSpan={descSpan.rowSpan > 1 ? descSpan.rowSpan : undefined}
                        className={`payment-apps-col-desc${descSpan.rowSpan > 1 ? " align-middle" : ""}`}
                      >
                        {editable ? (
                          <CellTextareaInput
                            aria-label={`Description for line ${sn}`}
                            value={line.description}
                            onCommit={(description) =>
                              replaceSpan(idx, descSpan.rowSpan, (l) => ({
                                ...l,
                                description,
                              }))
                            }
                          />
                        ) : (
                          <span className="whitespace-pre-wrap" style={{ fontWeight: 500 }}>
                            {line.description}
                          </span>
                        )}
                      </td>
                    )}
                    {customColumns.map((col, cIdx) => {
                      const colSpanInfo = getMergeSpan(col.id, idx);
                      if (colSpanInfo.skip) return null;
                      return (
                        <td
                          key={col.id}
                          rowSpan={colSpanInfo.rowSpan > 1 ? colSpanInfo.rowSpan : undefined}
                          className={colSpanInfo.rowSpan > 1 ? "align-middle" : undefined}
                        >
                          {canEditColumns ? (
                            <CellTextareaInput
                              aria-label={`${col.title || `Column ${cIdx + 1}`} for line ${sn}`}
                              value={col.values[idx] ?? ""}
                              onCommit={(val) =>
                                handleColumnCellChange(cIdx, idx, val, colSpanInfo.rowSpan)
                              }
                            />
                          ) : (
                            <span className="whitespace-pre-wrap">
                              {col.values[idx] ?? ""}
                            </span>
                          )}
                        </td>
                      );
                    })}
                    {!qtySpan.skip && (
                      <td
                        rowSpan={qtySpan.rowSpan > 1 ? qtySpan.rowSpan : undefined}
                        className={`text-center${qtySpan.rowSpan > 1 ? " align-middle" : ""}`}
                      >
                        {editable ? (
                          <span className="payment-apps-qty-cell">
                            <CellNumberInput
                              aria-label={`Quantity for line ${sn}`}
                              className="payment-apps-qty-input"
                              value={quantityAsNumber(line)}
                              onCommit={(quantity) =>
                                replaceSpan(idx, qtySpan.rowSpan, (l) =>
                                  updateLineQuantityPrice(l, quantity, l.unit_price_minor),
                                )
                              }
                            />
                            <CellTextInput
                              aria-label={`Unit of measure for line ${sn}`}
                              className="payment-apps-uom-input"
                              value={line.unit_of_measure}
                              onCommit={(unit_of_measure) =>
                                replaceSpan(idx, qtySpan.rowSpan, (l) => ({
                                  ...l,
                                  unit_of_measure,
                                }))
                              }
                            />
                          </span>
                        ) : (
                          qtyDisplay
                        )}
                      </td>
                    )}
                    {!unitPriceSpan.skip && (
                      <td
                        rowSpan={unitPriceSpan.rowSpan > 1 ? unitPriceSpan.rowSpan : undefined}
                        className={`text-right${unitPriceSpan.rowSpan > 1 ? " align-middle" : ""}`}
                      >
                        {editable ? (
                          <MoneyInput
                            aria-label={`Unit price for line ${sn}`}
                            className="payment-apps-money-cell"
                            currency={currency}
                            currencyPosition="none"
                            value={line.unit_price_minor}
                            onChange={(unitPriceMinor) =>
                              replaceSpan(idx, unitPriceSpan.rowSpan, (l) =>
                                updateLineQuantityPrice(
                                  l,
                                  quantityAsNumber(l),
                                  unitPriceMinor ?? 0,
                                ),
                              )
                            }
                          />
                        ) : (
                          formatCellAmount(line.unit_price_minor, currency)
                        )}
                      </td>
                    )}
                    {!totalSpan.skip && (
                      <td
                        rowSpan={totalSpan.rowSpan > 1 ? totalSpan.rowSpan : undefined}
                        className={`text-right${totalSpan.rowSpan > 1 ? " align-middle" : ""}`}
                        style={{ fontWeight: 500 }}
                      >
                        {editable ? (
                          <MoneyInput
                            aria-label={`Total amount for line ${sn}`}
                            className="payment-apps-money-cell"
                            currency={currency}
                            currencyPosition="none"
                            value={line.total_amount_minor}
                            onChange={(totalMinor) =>
                              replaceSpan(idx, totalSpan.rowSpan, (l) =>
                                updateLineScheduledTotal(l, totalMinor ?? 0),
                              )
                            }
                          />
                        ) : (
                          formatCellAmount(line.total_amount_minor, currency)
                        )}
                      </td>
                    )}
                    <td className="text-right col-prev">
                      {editable ? (
                        <div className="payment-apps-progress-cell">
                          <ProgressCellInput
                            aria-label={`Previous work percent for line ${sn}`}
                            className="payment-apps-pct-input"
                            percent={line.previous_progress_percent}
                            lineQuantity={lineQty}
                            mode={rowMode}
                            onModeHint={(hint) => setRowMode(line, hint)}
                            onCommitPercent={(percent) =>
                              replaceLine(idx, updateLinePreviousPercent(line, percent))
                            }
                          />
                          <Button
                            type="button"
                            size="sm"
                            variant={rowMode === "qty" ? "primary" : "secondary"}
                            className="payment-apps-mode-toggle"
                            disabled={lineQty <= 0}
                            aria-label={`Switch progress unit for line ${sn} (currently ${rowMode === "qty" ? "No.s" : "%"})`}
                            title="Switch this row between % and No.s (Qty)"
                            onClick={() => toggleRowMode(line)}
                          >
                            {rowMode === "qty" ? "No.s" : "%"}
                          </Button>
                        </div>
                      ) : (
                        <span className="payment-apps-badge-prev">
                          {line.previous_progress_percent}%
                        </span>
                      )}
                    </td>
                    <td className="text-right col-curr">
                      {editable ? (
                        <div className="payment-apps-progress-cell">
                          <ProgressCellInput
                            aria-label={`Current work percent for line ${sn}`}
                            className="payment-apps-pct-input"
                            percent={line.current_progress_percent}
                            lineQuantity={lineQty}
                            mode={rowMode}
                            onModeHint={(hint) => setRowMode(line, hint)}
                            onCommitPercent={(percent) =>
                              replaceLine(idx, computeLineProgress(line, percent))
                            }
                          />
                          <Button
                            type="button"
                            size="sm"
                            variant={rowMode === "qty" ? "primary" : "secondary"}
                            className="payment-apps-mode-toggle"
                            disabled={lineQty <= 0}
                            aria-label={`Switch current work unit for line ${sn} (currently ${rowMode === "qty" ? "No.s" : "%"})`}
                            title="Switch this row between % and No.s (Qty)"
                            onClick={() => toggleRowMode(line)}
                          >
                            {rowMode === "qty" ? "No.s" : "%"}
                          </Button>
                        </div>
                      ) : (
                        <span>{line.current_progress_percent}%</span>
                      )}
                    </td>
                    <td className="text-right">
                      {isOver ? (
                        <span className="payment-apps-badge-over" data-testid="over-claim-badge">
                          <TriangleAlert size={12} aria-hidden="true" />
                          {line.overall_progress_percent}%
                        </span>
                      ) : (
                        <span style={{ fontWeight: 600 }}>{line.overall_progress_percent}%</span>
                      )}
                    </td>
                    <td className="text-right col-prev">
                      {formatCellAmount(line.previous_amount_minor, currency)}
                    </td>
                    <td className="text-right col-curr">
                      {formatCellAmount(line.current_amount_minor, currency)}
                    </td>
                    <td className="text-right col-cum">
                      {formatCellAmount(line.cumulative_amount_minor, currency)}
                    </td>
                    {editable && (
                      <td className="text-center">
                        <RowActions
                          subject={`Row ${sn}`}
                          items={rowMenuItems(idx, sn, false)}
                        />
                      </td>
                    )}
                  </tr>
                );
              })
            )}
          </tbody>
          {lines.length > 0 && (
            <tfoot>
              <tr className="payment-apps-tfoot-row">
                <td colSpan={4 + customColumns.length} className="text-right" style={{ padding: "8px 10px" }}>
                  TOTAL AMOUNT
                </td>
                <td className="text-right" style={{ padding: "8px 10px" }}>
                  {formatCellAmount(totals.contract, currency)}
                </td>
                <td className="col-prev" />
                <td className="col-curr" />
                <td />
                <td className="text-right col-prev" style={{ padding: "8px 10px" }}>
                  {formatCellAmount(totals.prev, currency)}
                </td>
                <td className="text-right col-curr" style={{ padding: "8px 10px" }}>
                  {formatCellAmount(totals.curr, currency)}
                </td>
                <td className="text-right col-cum" style={{ padding: "8px 10px" }}>
                  {formatCellAmount(totals.cum, currency)}
                </td>
                {editable && <td />}
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      {canAdd && (
        <div className="payment-apps-add-row flex flex-wrap gap-2">
          <Button type="button" variant="secondary" size="sm" onClick={handleAdd}>
            <Plus size={14} aria-hidden="true" />
            <span>Add Line Item</span>
          </Button>
          {editable && (
            <Button type="button" variant="secondary" size="sm" onClick={handleAddHeading}>
              <Heading size={14} aria-hidden="true" />
              <span>Add heading row</span>
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
