/**
 * Pure helpers for generated SKUs (docs/retail-api-contract.md, `GET /items/suggest-sku`). The server picks the next free
 * number for a prefix; the importer asks once per prefix and counts up locally for the rest of the batch.
 */

/** Same rule as the server: the first three ASCII letters of the category, upper case, "ITM" when there are none. */
export function skuPrefix(category: string | null | undefined): string {
  const letters = (category ?? "").replace(/[^A-Za-z]/g, "").slice(0, 3);
  return letters ? letters.toUpperCase() : "ITM";
}

const NUMBERED = /^(.*-)(\d+)$/;

/** `GRO-0007` advanced by `steps` is `GRO-0007 + steps`, keeping the width of the number ("GRO-0009" + 2 = "GRO-0011"). */
export function advanceSku(suggestion: string, steps: number): string {
  const found = NUMBERED.exec(suggestion);
  if (!found) return steps === 0 ? suggestion : `${suggestion}-${steps}`;
  const [, head, digits] = found;
  return `${head}${String(Number(digits) + steps).padStart(digits!.length, "0")}`;
}

/**
 * One SKU per row for the rows that need one. `categories[i]` is the category of the i-th row; `suggestions` holds the
 * server's next free SKU per prefix. Rows sharing a prefix get consecutive numbers in file order, so the batch stays
 * unique without another request.
 */
export function planSkus(
  categories: readonly (string | null | undefined)[],
  suggestions: ReadonlyMap<string, string>,
): string[] {
  const used = new Map<string, number>();
  return categories.map((category) => {
    const prefix = skuPrefix(category);
    const steps = used.get(prefix) ?? 0;
    used.set(prefix, steps + 1);
    const first = suggestions.get(prefix);
    return advanceSku(first ?? `${prefix}-0001`, steps);
  });
}
