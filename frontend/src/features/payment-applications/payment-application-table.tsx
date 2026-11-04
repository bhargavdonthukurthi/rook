import { Plus, Trash2 } from "lucide-react";
import { exponentForCurrency, fromMinor } from "../../domain/money";
import {
  computeLineProgress,
  type PaymentApplicationLine,
} from "../../domain/payment-application";
import "./payment-applications.css";

export interface PaymentApplicationTableProps {
  lines: PaymentApplicationLine[];
  onChange?: (lines: PaymentApplicationLine[]) => void;
  currency: string;
  readOnly?: boolean;
  onAddLine?: () => void;
}

function formatAmount(minor: number, currency: string): string {
  const exp = exponentForCurrency(currency);
  const major = fromMinor(minor, exp);
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: exp,
    maximumFractionDigits: exp,
  }).format(major);
}

export function PaymentApplicationTable({
  lines,
  onChange,
  currency,
  readOnly = false,
  onAddLine,
}: PaymentApplicationTableProps) {
  const handleCurrentPctChange = (index: number, rawVal: string) => {
    if (readOnly || !onChange) return;
    const targetLine = lines[index];
    if (!targetLine) return;
    const numericVal = rawVal === "" ? 0 : parseFloat(rawVal);
    const updatedLine = computeLineProgress(
      targetLine,
      Number.isNaN(numericVal) ? 0 : numericVal,
    );
    const newLines = lines.map((l, i) => (i === index ? updatedLine : l));
    onChange(newLines);
  };

  const handleRemoveLine = (index: number) => {
    if (readOnly || !onChange) return;
    const newLines = lines.filter((_, i) => i !== index);
    onChange(newLines);
  };

  const handleAdd = () => {
    if (onAddLine) {
      onAddLine();
      return;
    }
    if (onChange) {
      const nextNum = String(lines.length + 1);
      const newLine: PaymentApplicationLine = {
        item_number: nextNum,
        description: `New Scope Item #${nextNum}`,
        quantity: 1,
        unit_of_measure: "NOS",
        unit_price_minor: 0,
        total_amount_minor: 0,
        previous_progress_percent: 0,
        current_progress_percent: 0,
        overall_progress_percent: 0,
        previous_amount_minor: 0,
        current_amount_minor: 0,
        cumulative_amount_minor: 0,
      };
      onChange([...lines, newLine]);
    }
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

  return (
    <div className="payment-apps-container">
      <div className="payment-apps-grid-wrapper">
        <table className="payment-apps-spreadsheet" data-testid="payment-application-table">
          <thead>
            <tr>
              <th className="text-center" style={{ width: 45 }}>
                SN
              </th>
              <th style={{ minWidth: 200 }}>DESCRIPTION</th>
              <th className="text-center" style={{ width: 70 }}>
                QTY
              </th>
              <th className="text-right" style={{ width: 95 }}>
                UNIT PRICE
              </th>
              <th className="text-right" style={{ width: 110 }}>
                TOTAL ({currency})
              </th>
              <th className="text-right col-prev" style={{ width: 95 }}>
                PREV WORK %
              </th>
              <th className="text-right col-curr" style={{ width: 105 }}>
                CURR WORK %
              </th>
              <th className="text-right" style={{ width: 95 }}>
                OVERALL %
              </th>
              <th className="text-right col-prev" style={{ width: 110 }}>
                PREV ({currency})
              </th>
              <th className="text-right col-curr" style={{ width: 110 }}>
                CURR ({currency})
              </th>
              <th className="text-right col-cum" style={{ width: 120 }}>
                CUMULATIVE
              </th>
              {!readOnly && onChange && (
                <th className="text-center" style={{ width: 45 }} aria-label="Actions" />
              )}
            </tr>
          </thead>
          <tbody>
            {lines.length === 0 ? (
              <tr>
                <td
                  colSpan={!readOnly && onChange ? 12 : 11}
                  className="payment-apps-empty-cell"
                >
                  No line items in this payment application.
                </td>
              </tr>
            ) : (
              lines.map((line, idx) => {
                const isOver = line.overall_progress_percent > 100;
                const qtyDisplay =
                  line.quantity !== undefined && line.quantity !== null && line.quantity !== ""
                    ? line.unit_of_measure && line.unit_of_measure !== "NOS"
                      ? `${line.quantity} ${line.unit_of_measure}`
                      : String(line.quantity)
                    : "-";

                return (
                  <tr
                    key={line.item_number || idx}
                    className={isOver ? "payment-apps-row-over" : undefined}
                  >
                    <td className="text-center" style={{ fontWeight: 500 }}>
                      {line.item_number || idx + 1}
                    </td>
                    <td>
                      <span style={{ fontWeight: 500 }}>{line.description}</span>
                    </td>
                    <td className="text-center">{qtyDisplay}</td>
                    <td className="text-right">{formatAmount(line.unit_price_minor, currency)}</td>
                    <td className="text-right" style={{ fontWeight: 500 }}>
                      {formatAmount(line.total_amount_minor, currency)}
                    </td>
                    <td className="text-right col-prev">
                      <span className="payment-apps-badge-prev">
                        {line.previous_progress_percent}%
                      </span>
                    </td>
                    <td className="text-right col-curr">
                      {readOnly ? (
                        <span>{line.current_progress_percent}%</span>
                      ) : (
                        <input
                          type="number"
                          step="any"
                          min="0"
                          max={100}
                          className="payment-apps-input-compact"
                          aria-label={`Current work percent for line ${line.item_number || idx + 1}`}
                          value={line.current_progress_percent}
                          onChange={(e) => handleCurrentPctChange(idx, e.target.value)}
                        />
                      )}
                    </td>
                    <td className="text-right">
                      {isOver ? (
                        <span
                          className="payment-apps-badge-over"
                          data-testid="over-claim-badge"
                        >
                          {line.overall_progress_percent}% ⚠️
                        </span>
                      ) : (
                        <span style={{ fontWeight: 600 }}>{line.overall_progress_percent}%</span>
                      )}
                    </td>
                    <td className="text-right col-prev">
                      {formatAmount(line.previous_amount_minor, currency)}
                    </td>
                    <td className="text-right col-curr">
                      {formatAmount(line.current_amount_minor, currency)}
                    </td>
                    <td className="text-right col-cum">
                      {formatAmount(line.cumulative_amount_minor, currency)}
                    </td>
                    {!readOnly && onChange && (
                      <td className="text-center">
                        <button
                          type="button"
                          className="payment-apps-btn-remove payment-apps-text-danger"
                          onClick={() => handleRemoveLine(idx)}
                          aria-label={`Remove line ${line.item_number || idx + 1}`}
                          title="Remove line"
                        >
                          <Trash2 size={14} />
                        </button>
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
                <td colSpan={4} className="text-right" style={{ padding: "8px 10px" }}>
                  TOTAL AMOUNT
                </td>
                <td className="text-right" style={{ padding: "8px 10px" }}>
                  {formatAmount(totals.contract, currency)}
                </td>
                <td className="col-prev" />
                <td className="col-curr" />
                <td />
                <td className="text-right col-prev" style={{ padding: "8px 10px" }}>
                  {formatAmount(totals.prev, currency)}
                </td>
                <td className="text-right col-curr" style={{ padding: "8px 10px" }}>
                  {formatAmount(totals.curr, currency)}
                </td>
                <td className="text-right col-cum" style={{ padding: "8px 10px" }}>
                  {formatAmount(totals.cum, currency)}
                </td>
                {!readOnly && onChange && <td />}
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      {!readOnly && (onChange || onAddLine) && (
        <div style={{ display: "flex", justifyContent: "flex-start", marginTop: 4 }}>
          <button
            type="button"
            onClick={handleAdd}
            className="payment-apps-btn-add"
          >
            <Plus size={14} />
            <span>Add Line Item</span>
          </button>
        </div>
      )}
    </div>
  );
}
