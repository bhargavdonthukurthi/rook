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
/** Specialized merged document table, shared by authoring details. No entity list chrome. */
export function DocumentTableView({
  table,
  currency,
}: {
  table: CustomTable;
  currency: string;
}) {
  return (
    <section aria-label={table.label || "Document items"}>
      <h3>{table.label || "Document items"}</h3>
      <div
        className="document-grid-scroll"
        tabIndex={0}
        role="region"
        aria-label="Document table"
      >
        <table className="document-grid">
          <thead>
            <tr>
              {table.headers.map((h, c) => (
                <th
                  key={c}
                  scope="col"
                  style={{ width: table.columnWidths?.[c] ?? 150 }}
                >
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((row, r) => (
              <tr key={r} style={{ height: table.rowHeights?.[r] ?? 40 }}>
                {row.map((cell, c) => {
                  if (cell === "<<" || cell === "^^") return null;
                  const [, lastColumn] = horizontalMergeSpan(table, r, c),
                    [, lastRow] = verticalMergeSpan(table, r, c);
                  return (
                    <td
                      key={c}
                      colSpan={lastColumn - c + 1}
                      rowSpan={lastRow - r + 1}
                      style={{
                        verticalAlign: table.centerMergedCells
                          ? "middle"
                          : "top",
                      }}
                    >
                      {hasAutoAmount(table) &&
                      c === table.amountColumnIndex &&
                      !isHeaderRow(table, r) ? (
                        <MoneyText
                          currency={currency}
                          minor={toMinor(
                            computedAmountForRow(table, r),
                            exponentForCurrency(currency),
                          )}
                        />
                      ) : (
                        cell
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {table.showSubtotal && (
        <p>
          Table subtotal:{" "}
          <MoneyText
            currency={currency}
            minor={subtotalMinor(table, exponentForCurrency(currency))}
          />
        </p>
      )}
    </section>
  );
}
