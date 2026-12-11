import type { CustomTable } from "../../domain/custom-table";
import {
  horizontalMergeSpan,
  verticalMergeSpan,
  hasAutoAmount,
  isHeaderRow,
  computedAmountForRow,
  subtotalMinor,
  visibleCustomTable,
} from "../../domain/custom-table";
import { exponentForCurrency, toMinor } from "../../domain/money";
import { formatNumber } from "../../domain/number-format";
import { MoneyText } from "../../design-system";
import { getColumnWidth, getColumnAlignment } from "./table-editor";

function resolveDisplayColumnWidth(table: CustomTable, index: number): number {
  const base = getColumnWidth(table, index);
  const header = (table.headers[index] ?? "").trim();
  if (!header) return base;
  // Guarantee every header's longest word fits comfortably without overflowing into adjacent columns.
  const longestWord = header
    .split(/\s+/)
    .reduce((max, word) => Math.max(max, word.length), 0);
  const minForWord = Math.min(220, longestWord * 8 + 24);
  return Math.max(base, minForWord);
}

function formatNumericAmountCell(raw: string, currency: string): string | null {
  const trimmed = raw.trim();
  if (!/^-?\d{1,3}(?:,\d{3})*(?:\.\d+)?$|^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    return null;
  }
  const value = Number(trimmed.replaceAll(",", ""));
  if (!Number.isFinite(value)) return null;
  const exponent = exponentForCurrency(currency);
  const minor = toMinor(value, exponent);
  const major = minor / 10 ** exponent;
  return formatNumber(major, {
    locale: "en-US",
    minimumFractionDigits: exponent,
    maximumFractionDigits: exponent,
  });
}

/** Specialized merged document table, shared by authoring details. No entity list chrome. */
export function DocumentTableView({
  table: rawTable,
  currency,
}: {
  table: CustomTable;
  currency: string;
}) {
  const table = visibleCustomTable(rawTable);
  const colWidths = table.headers.map((_, i) =>
    resolveDisplayColumnWidth(table, i),
  );
  const totalTableWidth = colWidths.reduce((sum, w) => sum + w, 0);
  const hasValidAmountCol =
    table.amountColumnIndex !== null &&
    table.amountColumnIndex >= 0 &&
    table.amountColumnIndex < table.headers.length;

  return (
    <section
      aria-label={table.label || "Document items"}
      className="space-y-3 min-w-0 max-w-full"
    >
      {table.label && (
        <h3 className="text-sm font-bold text-foreground">{table.label}</h3>
      )}
      <div
        className="document-grid-scroll w-full max-w-full overflow-x-auto"
        tabIndex={0}
        role="region"
        aria-label="Document table"
      >
        {/* design-standard §7 exemption: merged-cell document grid */}
        {/* eslint-disable-next-line local/feature-policy */}
        <table
          className="border-collapse border border-border/80 text-xs table-fixed"
          style={{ minWidth: "100%", width: `${totalTableWidth}px` }}
        >
          <thead>
            <tr className="bg-surface-subtle/80 text-muted-foreground uppercase tracking-wider text-xs font-semibold">
              {table.headers.map((h, c) => {
                const w = colWidths[c]!;
                const { thAlign } = getColumnAlignment(table, c, false);
                return (
                  <th
                    key={c}
                    scope="col"
                    style={{ width: w }}
                    className={`py-2 px-2.5 border border-border/80 font-bold tracking-wider whitespace-normal break-words overflow-hidden align-bottom leading-snug ${thAlign}`}
                  >
                    {h}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody className="divide-y divide-border/80">
            {table.rows.map((row, r) => {
              const heading = isHeaderRow(table, r);
              return (
                <tr
                  key={r}
                  className={
                    heading ? "bg-surface-subtle/70 font-semibold" : ""
                  }
                >
                  {row.map((cell, c) => {
                    if (cell === "<<" || cell === "^^") return null;
                    const [, lastColumn] = horizontalMergeSpan(table, r, c);
                    const [, lastRow] = verticalMergeSpan(table, r, c);
                    const isVerticalMerged = lastRow > r;
                    const { tdAlign } = getColumnAlignment(table, c, heading);
                    const formattedAmount =
                      !heading && c === table.amountColumnIndex && !hasAutoAmount(table)
                        ? formatNumericAmountCell(cell, currency)
                        : null;
                    const isNumericCol =
                      tdAlign === "text-right" || tdAlign === "text-center";
                    return (
                      <td
                        key={c}
                        colSpan={lastColumn - c + 1}
                        rowSpan={lastRow - r + 1}
                        style={{
                          verticalAlign:
                            isVerticalMerged && table.centerMergedCells
                              ? "middle"
                              : "top",
                        }}
                        className={`py-2 px-2.5 border border-border/80 text-foreground text-xs break-words ${isNumericCol ? "tabular-nums" : ""} ${tdAlign}`}
                      >
                        {hasAutoAmount(table) &&
                        c === table.amountColumnIndex &&
                        !heading ? (
                          <div className="font-mono tabular-nums font-semibold">
                            <MoneyText
                              currency={currency}
                              minor={toMinor(
                                computedAmountForRow(table, r),
                                exponentForCurrency(currency),
                              )}
                            />
                          </div>
                        ) : formattedAmount !== null ? (
                          <span className="font-mono tabular-nums">
                            {formattedAmount}
                          </span>
                        ) : (
                          <span className="whitespace-pre-wrap">{cell}</span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {table.showSubtotal && hasValidAmountCol && (
        <div className="flex items-baseline justify-end gap-1.5 pt-1 text-xs text-muted-foreground">
          <span>Table subtotal:</span>
          <span className="font-mono text-sm font-bold text-foreground">
            <MoneyText
              currency={currency}
              minor={subtotalMinor(table, exponentForCurrency(currency))}
            />
          </span>
        </div>
      )}
    </section>
  );
}
