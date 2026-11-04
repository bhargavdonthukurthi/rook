import type { CustomTable } from "../../domain/custom-table";
import {
  horizontalMergeSpan,
  verticalMergeSpan,
  hasAutoAmount,
  isHeaderRow,
  computedAmountForRow,
  subtotalMinor,
} from "../../domain/custom-table";
import { exponentForCurrency, toMinor } from "../../domain/money";
import { MoneyText } from "../../design-system";
import { getColumnWidth, getColumnAlignment } from "./table-editor";

/** Specialized merged document table, shared by authoring details. No entity list chrome. */
export function DocumentTableView({
  table,
  currency,
}: {
  table: CustomTable;
  currency: string;
}) {
  const totalTableWidth = table.headers.reduce(
    (sum, _, i) => sum + getColumnWidth(table, i),
    0,
  );

  return (
    <section
      aria-label={table.label || "Document items"}
      className="space-y-3 min-w-0 max-w-full"
    >
      {table.label && (
        <h3 className="text-sm font-bold text-foreground">{table.label}</h3>
      )}
      <div
        className="document-editor-grid-scroll w-full max-w-full overflow-x-auto"
        tabIndex={0}
        role="region"
        aria-label="Document table"
      >
        {/* design-standard §7 exemption: merged-cell document grid */}
        <table
          className="border-collapse border border-border/80 text-xs table-fixed"
          style={{ minWidth: "100%", width: `${totalTableWidth}px` }}
        >
          <thead>
            <tr className="bg-surface-subtle/80 text-muted-foreground uppercase tracking-wider text-xs font-semibold">
              {table.headers.map((h, c) => {
                const w = getColumnWidth(table, c);
                const { thAlign } = getColumnAlignment(table, c, false);
                return (
                  <th
                    key={c}
                    scope="col"
                    style={{ width: w }}
                    className={`py-2 px-2.5 border border-border/80 font-bold tracking-wider ${thAlign}`}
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
                  style={{ height: table.rowHeights?.[r] ?? 36 }}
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
                        className={`py-2 px-2.5 border border-border/80 text-foreground text-xs ${tdAlign}`}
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
      {table.showSubtotal && (
        <div className="text-right text-xs text-muted-foreground pt-1">
          Table subtotal:{" "}
          <span className="font-mono text-sm font-bold text-foreground ml-1">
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
