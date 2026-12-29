import { useState } from "react";
import { Plus, Trash2, TriangleAlert } from "lucide-react";
import { Button, ButtonGroup, IconButton, MoneyInput } from "../../design-system";
import { exponentForCurrency, fromMinor } from "../../domain/money";
import { formatNumber } from "../../domain/number-format";
import {
  computeLineProgress,
  newPaymentApplicationLine,
  updateLinePreviousPercent,
  updateLineQuantityPrice,
  updateLineScheduledTotal,
  type PaymentApplicationCustomColumn,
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
  const qty = Number(line.quantity);
  return Number.isFinite(qty) ? qty : 0;
}

export function PaymentApplicationTable({
  lines,
  onChange,
  customColumns = [],
  onCustomColumnsChange,
  currency,
  readOnly = false,
  onAddLine,
}: PaymentApplicationTableProps) {
  const editable = !readOnly && Boolean(onChange);
  const canAdd = !readOnly && Boolean(onChange || onAddLine);
  const canEditColumns = editable && Boolean(onCustomColumnsChange);
  const [defaultMode, setDefaultMode] = useState<"percent" | "qty">("percent");
  const [rowModes, setRowModes] = useState<Record<string, "percent" | "qty">>({});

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

  const handleAdd = () => {
    if (onAddLine) {
      onAddLine();
      return;
    }
    if (onChange) {
      const nextNumber = String(
        lines.reduce((max, line) => {
          const n = Number(line.item_number);
          return Number.isFinite(n) && n > max ? n : max;
        }, 0) + 1,
      );
      onChange([...lines, newPaymentApplicationLine(nextNumber)]);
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

  const handleRemoveColumn = (colIdx: number) => {
    if (!canEditColumns) return;
    onCustomColumnsChange?.(customColumns.filter((_, i) => i !== colIdx));
  };

  const handleColumnCellChange = (colIdx: number, rowIdx: number, value: string) => {
    if (!canEditColumns) return;
    onCustomColumnsChange?.(
      customColumns.map((col, i) => {
        if (i !== colIdx) return col;
        const nextValues = lines.map((_, r) =>
          r === rowIdx ? value : (col.values[r] ?? ""),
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
            {canEditColumns && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={handleAddColumn}
              >
                <Plus size={14} aria-hidden="true" />
                Add Column
              </Button>
            )}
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
                Work in No.s (Qty)
              </Button>
            </ButtonGroup>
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
                SN
              </th>
              <th className="payment-apps-col-desc" style={{ minWidth: 200 }}>
                DESCRIPTION
              </th>
              {customColumns.map((col, cIdx) => (
                <th key={col.id} style={{ minWidth: 130 }}>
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
                QTY
              </th>
              <th className="text-right" style={{ width: 130 }}>
                UNIT PRICE
              </th>
              <th className="text-right" style={{ width: 130 }}>
                TOTAL ({currency})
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
                const isOver = line.overall_progress_percent > 100;
                const sn = line.item_number || String(idx + 1);
                const lineQty = quantityAsNumber(line);
                const rowMode = getRowMode(line);
                const qtyDisplay =
                  line.quantity !== undefined && line.quantity !== null && line.quantity !== ""
                    ? line.unit_of_measure && line.unit_of_measure !== "NOS"
                      ? `${line.quantity} ${line.unit_of_measure}`
                      : String(line.quantity)
                    : "-";

                return (
                  <tr key={lineKey(line)} className={isOver ? "payment-apps-row-over" : undefined}>
                    <td className="text-center payment-apps-col-sn" style={{ fontWeight: 500 }}>
                      {sn}
                    </td>
                    <td className="payment-apps-col-desc">
                      {editable ? (
                        <CellTextareaInput
                          aria-label={`Description for line ${sn}`}
                          value={line.description}
                          onCommit={(description) => replaceLine(idx, { ...line, description })}
                        />
                      ) : (
                        <span className="whitespace-pre-wrap" style={{ fontWeight: 500 }}>
                          {line.description}
                        </span>
                      )}
                    </td>
                    {customColumns.map((col, cIdx) => (
                      <td key={col.id}>
                        {canEditColumns ? (
                          <CellTextareaInput
                            aria-label={`${col.title || `Column ${cIdx + 1}`} for line ${sn}`}
                            value={col.values[idx] ?? ""}
                            onCommit={(val) => handleColumnCellChange(cIdx, idx, val)}
                          />
                        ) : (
                          <span className="whitespace-pre-wrap">
                            {col.values[idx] ?? ""}
                          </span>
                        )}
                      </td>
                    ))}
                    <td className="text-center">
                      {editable ? (
                        <span className="payment-apps-qty-cell">
                          <CellNumberInput
                            aria-label={`Quantity for line ${sn}`}
                            className="payment-apps-qty-input"
                            value={quantityAsNumber(line)}
                            onCommit={(quantity) =>
                              replaceLine(
                                idx,
                                updateLineQuantityPrice(line, quantity, line.unit_price_minor),
                              )
                            }
                          />
                          <CellTextInput
                            aria-label={`Unit of measure for line ${sn}`}
                            className="payment-apps-uom-input"
                            value={line.unit_of_measure}
                            onCommit={(unit_of_measure) =>
                              replaceLine(idx, { ...line, unit_of_measure })
                            }
                          />
                        </span>
                      ) : (
                        qtyDisplay
                      )}
                    </td>
                    <td className="text-right">
                      {editable ? (
                        <MoneyInput
                          aria-label={`Unit price for line ${sn}`}
                          className="payment-apps-money-cell"
                          currency={currency}
                          currencyPosition="none"
                          value={line.unit_price_minor}
                          onChange={(unitPriceMinor) =>
                            replaceLine(
                              idx,
                              updateLineQuantityPrice(
                                line,
                                quantityAsNumber(line),
                                unitPriceMinor ?? 0,
                              ),
                            )
                          }
                        />
                      ) : (
                        formatCellAmount(line.unit_price_minor, currency)
                      )}
                    </td>
                    <td className="text-right" style={{ fontWeight: 500 }}>
                      {editable ? (
                        <MoneyInput
                          aria-label={`Total amount for line ${sn}`}
                          className="payment-apps-money-cell"
                          currency={currency}
                          currencyPosition="none"
                          value={line.total_amount_minor}
                          onChange={(totalMinor) =>
                            replaceLine(idx, updateLineScheduledTotal(line, totalMinor ?? 0))
                          }
                        />
                      ) : (
                        formatCellAmount(line.total_amount_minor, currency)
                      )}
                    </td>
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
                        <IconButton
                          label={`Remove line ${sn}`}
                          variant="ghost"
                          size="sm"
                          onClick={() => handleRemoveLine(idx)}
                        >
                          <Trash2 size={14} aria-hidden="true" />
                        </IconButton>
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
        <div className="payment-apps-add-row">
          <Button type="button" variant="secondary" size="sm" onClick={handleAdd}>
            <Plus size={14} aria-hidden="true" />
            <span>Add Line Item</span>
          </Button>
        </div>
      )}
    </div>
  );
}
