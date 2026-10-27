import type { CustomTable } from "./custom-table";

/** Explicit document intent; a zero total alone never means rates only. */
export function isRatesOnly(
  kind: string,
  metadata: Record<string, unknown>,
): boolean {
  return kind === "quote" && metadata.quote_pricing_mode === "rates_only";
}

/** Display-only projection. Stored quantities, rates, and calculations stay intact. */
export function ratesOnlyTable(table: CustomTable): CustomTable {
  const amount = table.amountColumnIndex;
  const remove =
    amount !== null &&
    Number.isInteger(amount) &&
    amount >= 0 &&
    amount < table.headers.length;
  const shift = (index: number | null): number | null => {
    if (
      index === null ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= table.headers.length
    )
      return null;
    return remove
      ? index === amount
        ? null
        : index > amount!
          ? index - 1
          : index
      : index;
  };
  return {
    ...table,
    headers: table.headers.filter((_, i) => !remove || i !== amount),
    rows: table.rows.map((row) => {
      const result = [...row];
      // When a removed cell anchors a horizontal section, keep its text in the
      // next remaining cell rather than leaving an orphan merge sentinel.
      if (remove) {
        if (result[amount! + 1] === "<<" && result[amount!] !== "<<")
          result[amount! + 1] = result[amount!] ?? "";
        result.splice(amount!, 1);
      }
      return result;
    }),
    columnWidths: table.columnWidths?.filter((_, i) => !remove || i !== amount),
    rowHeights: table.rowHeights ? [...table.rowHeights] : table.rowHeights,
    amountColumnIndex: null,
    quantityColumnIndex: shift(table.quantityColumnIndex),
    rateColumnIndex: shift(table.rateColumnIndex),
    showSubtotal: false,
    showTotal: false,
  };
}
