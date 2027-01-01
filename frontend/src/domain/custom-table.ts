import { z } from "zod";
import { sumMinor, toMinor } from "./money";
const nullableIndex = z.number().int().safe().nullable().default(null);
export const customTableSchema = z.object({
  headers: z.array(z.string()),
  rows: z.array(z.array(z.string())),
  amountColumnIndex: nullableIndex,
  quantityColumnIndex: nullableIndex,
  rateColumnIndex: nullableIndex,
  columnWidths: z.array(z.number().finite()).nullable().optional(),
  rowHeights: z.array(z.number().finite()).nullable().optional(),
  label: z.string().nullable().default(null),
  showSubtotal: z.boolean().default(true),
  showTotal: z.boolean().default(true),
  boxedTotal: z.boolean().default(false),
  fontSize: z.number().finite().nullable().default(null),
  cellPadding: z.number().finite().nullable().default(null),
  orientation: z.enum(["portrait", "landscape"]).nullable().optional(),
  centerMergedCells: z.boolean().default(true),
  hideHeaders: z.boolean().default(false),
  hiddenColumns: z.array(z.number().int().nonnegative()).optional(),
});
export type CustomTable = z.infer<typeof customTableSchema>;
export function customTable(value: unknown): CustomTable {
  return customTableSchema.parse(value);
}
export function defaultTable(
  options: {
    boxedTotal?: boolean;
    centerMergedCells?: boolean;
    hideHeaders?: boolean;
  } = {},
): CustomTable {
  return customTable({
    headers: ["#", "Item description", "Quantity", "Rate", "Amount"],
    rows: [["", "", "", "", ""]],
    amountColumnIndex: 4,
    quantityColumnIndex: 2,
    rateColumnIndex: 3,
    boxedTotal: options.boxedTotal ?? true,
    centerMergedCells: options.centerMergedCells ?? true,
    hideHeaders: options.hideHeaders ?? false,
  });
}
export function hasAutoAmount(t: CustomTable): boolean {
  return (
    t.quantityColumnIndex !== null &&
    t.rateColumnIndex !== null &&
    t.quantityColumnIndex !== t.rateColumnIndex
  );
}
export function isHeaderRow(t: CustomTable, r: number): boolean {
  const row = t.rows[r];
  if (!row || row.length <= 1) return false;
  if (row.slice(1).every((c) => c === "<<")) return true;
  // A heading pasted into a table whose amount column is calculated: that cell is read-only, so the paste leaves it empty
  // while every other cell after the first carries the merge marker. It is the same heading row, not a row with a stray amount.
  const amount = t.amountColumnIndex;
  return (
    hasAutoAmount(t) &&
    amount !== null &&
    amount > 0 &&
    amount < row.length &&
    row[amount] === "" &&
    row.length > 2 &&
    row.every((c, i) => i === 0 || i === amount || c === "<<")
  );
}
/** The table with every heading row written as the editor writes it (first cell, then `<<` across); same object when none differ. */
export function normalizeBannerRows(t: CustomTable): CustomTable {
  let rows: string[][] | null = null;
  t.rows.forEach((row, r) => {
    if (!isHeaderRow(t, r) || row.slice(1).every((c) => c === "<<")) return;
    rows ??= t.rows.map((line) => [...line]);
    for (let c = 1; c < row.length; c++) rows[r]![c] = "<<";
  });
  return rows ? { ...t, rows } : t;
}
export function convertToHeaderRow(
  t: CustomTable,
  r: number,
  text?: string,
): void {
  const row = t.rows[r];
  if (!row) return;
  if (text !== undefined) row[0] = text;
  for (let c = 1; c < t.headers.length; c++) row[c] = "<<";
}
export function splitHeaderRow(t: CustomTable, r: number): void {
  const row = t.rows[r];
  if (!row) return;
  for (let c = 1; c < row.length; c++) if (row[c] === "<<") row[c] = "";
}
export function addHeaderRow(t: CustomTable, text = ""): void {
  t.rows.push(t.headers.map((_, i) => (i === 0 ? text : "<<")));
}
export function verticalMergeSpan(
  t: CustomTable,
  r: number,
  c: number,
): [number, number] {
  if (r < 0 || r >= t.rows.length || c < 0) return [r, r];
  let start = r,
    end = r;
  while (start > 0 && t.rows[start]?.[c] === "^^") start--;
  while (end + 1 < t.rows.length && t.rows[end + 1]?.[c] === "^^") end++;
  return [start, end];
}
export function horizontalMergeSpan(
  t: CustomTable,
  r: number,
  c: number,
): [number, number] {
  const row = t.rows[r];
  if (!row || c < 0 || c >= row.length) return [c, c];
  let start = c,
    end = c;
  while (start > 0 && row[start] === "<<") start--;
  while (end + 1 < row.length && row[end + 1] === "<<") end++;
  return [start, end];
}
function parseNumericCell(value: string): number | null {
  let raw = value.trim();
  if (!raw || raw === "^^" || raw === "<<") return 0;
  if (["$", "€", "£", "¥", "₹"].some((symbol) => raw.startsWith(symbol)))
    raw = raw.slice(1).trimStart();
  if (raw.length > 3 && /^[A-Z]{3}$/.test(raw.slice(0, 3)) && /\s/.test(raw[3]!))
    raw = raw.slice(3).trimStart();
  const normalized = Array.from(raw)
    .filter((character) => {
      const code = character.charCodeAt(0);
      return character !== "," && !(code >= 9 && code <= 13) && code !== 32;
    })
    .join("");
  const unsigned = normalized.startsWith("-")
    ? normalized.slice(1)
    : normalized;
  if (
    !unsigned ||
    !/^\d*\.?\d*$/.test(unsigned) ||
    !/\d/.test(unsigned) ||
    (unsigned.match(/\./g) ?? []).length > 1
  )
    return null;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}
function numericCell(t: CustomTable, r: number, c: number | null): number {
  if (c === null || c < 0) return 0;
  return parseNumericCell(t.rows[r]?.[c] ?? "") ?? 0;
}
/** A written quantity label (for example L/S) represents one priced unit. */
function isQuantityLabel(raw: string): boolean {
  const value = raw.trim();
  return value === "-" || value === "—" || (!/\d/.test(value) && /\p{L}/u.test(value));
}
/** The first malformed financial cell; headings and supported merge markers are not amounts. */
export function tableAmountIssue(t: CustomTable): { row: number; column: number } | null {
  for (const index of [t.amountColumnIndex, t.quantityColumnIndex, t.rateColumnIndex]) {
    if (index !== null && (index < 0 || index >= t.headers.length))
      return { row: 0, column: index + 1 };
  }
  const amount = t.amountColumnIndex;
  if (amount === null) return null;
  const columns = hasAutoAmount(t) ? [t.quantityColumnIndex!, t.rateColumnIndex!] : [amount];
  for (let row = 0; row < t.rows.length; row++) {
    if (isHeaderRow(t, row)) continue;
    for (const column of columns) {
      const raw = t.rows[row]?.[column] ?? "";
      if (column >= 0 && column < t.headers.length &&
          !(hasAutoAmount(t) && column === t.quantityColumnIndex && isQuantityLabel(raw)) &&
          parseNumericCell(raw) === null)
        return { row: row + 1, column: column + 1 };
    }
  }
  return null;
}
function quantityCell(t: CustomTable, r: number, c: number | null): number {
  if (c === null || c < 0 || c >= t.headers.length) return 0;
  const raw = (t.rows[r]?.[c] ?? "").trim();
  if (!raw || raw === "-" || raw === "—" || raw === "<<" || raw === "^^") return 0;
  if (isQuantityLabel(raw)) return 1;
  return numericCell(t, r, c);
}
export function computedAmountForRow(t: CustomTable, r: number): number {
  if (isHeaderRow(t, r)) return 0;
  return hasAutoAmount(t)
    ? quantityCell(t, r, t.quantityColumnIndex) *
        numericCell(t, r, t.rateColumnIndex)
    : numericCell(t, r, t.amountColumnIndex);
}
export function subtotalMinor(t: CustomTable, exponent: number): number {
  if (
    t.amountColumnIndex === null ||
    t.amountColumnIndex < 0 ||
    t.amountColumnIndex >= t.headers.length
  )
    return 0;
  return sumMinor(
    t.rows.map((_, r) =>
      isHeaderRow(t, r) ? 0 : toMinor(computedAmountForRow(t, r), exponent),
    ),
  );
}
/** Source clipboard grammar deliberately accepts an unfinished quoted cell and preserves whitespace. */
export function parseClipboardGrid(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [],
    cell = "",
    quoted = false,
    started = false;
  const endCell = () => {
    row.push(cell);
    cell = "";
    started = false;
  };
  const endRow = () => {
    endCell();
    rows.push(row);
    row = [];
  };
  const s = text.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && !started) {
      quoted = true;
      started = true;
    } else if (ch === "\t") endCell();
    else if (ch === "\n") endRow();
    else {
      cell += ch;
      started = true;
    }
  }
  if (cell || row.length || started) endRow();
  return rows;
}
export function visibleCustomTable(t: CustomTable): CustomTable {
  const hidden = new Set(t.hiddenColumns ?? []);
  if (hidden.size === 0) return t;
  const kept = t.headers.map((_, i) => i).filter((i) => !hidden.has(i));
  if (kept.length === 0 || kept.length === t.headers.length) return t;
  const remap = (idx: number | null) => {
    if (idx === null) return null;
    const pos = kept.indexOf(idx);
    return pos < 0 ? null : pos;
  };
  return {
    ...t,
    headers: kept.map((i) => t.headers[i]!),
    rows: t.rows.map((row) => {
      const cells = kept.map((i) => row[i] ?? "");
      if (cells[0] === "<<") {
        // If column 0 was merged into later columns and hidden, promote its label to the first visible column.
        for (let src = kept[0]! - 1; src >= 0; src--) {
          const val = row[src];
          if (val !== undefined && val !== "<<") {
            cells[0] = val;
            break;
          }
        }
      }
      return cells;
    }),
    ...(t.columnWidths && t.columnWidths.length === t.headers.length
      ? { columnWidths: kept.map((i) => t.columnWidths![i]!) }
      : {}),
    amountColumnIndex: remap(t.amountColumnIndex),
    quantityColumnIndex: remap(t.quantityColumnIndex),
    rateColumnIndex: remap(t.rateColumnIndex),
    hiddenColumns: undefined,
  };
}
export function isEditable(t: CustomTable, r: number, c: number): boolean {
  return (
    r >= 0 &&
    r < t.rows.length &&
    c >= 0 &&
    c < t.headers.length &&
    !isHeaderRow(t, r) &&
    !(hasAutoAmount(t) && c === t.amountColumnIndex) &&
    t.rows[r]?.[c] !== "<<" &&
    t.rows[r]?.[c] !== "^^"
  );
}
export function pasteGrid(
  t: CustomTable,
  text: string,
  row: number,
  col: number,
): number {
  if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || col < 0)
    return 0;
  const grid = parseClipboardGrid(text);
  if (
    row + grid.length > 10000 ||
    t.headers.length * (row + grid.length) > 100000
  )
    throw new RangeError("Clipboard grid exceeds table limits");
  let written = 0;
  for (let i = 0; i < grid.length; i++) {
    const r = row + i;
    while (r >= t.rows.length) t.rows.push(t.headers.map(() => ""));
    if (isHeaderRow(t, r)) continue;
    const line = t.rows[r]!;
    while (line.length < t.headers.length) line.push("");
    for (let j = 0; j < grid[i]!.length; j++) {
      const c = col + j;
      if (c >= t.headers.length) break;
      if (!isEditable(t, r, c)) continue;
      line[c] = grid[i]![j]!;
      written++;
    }
    // A pasted heading (first cell, then `<<`) becomes the row "Add heading row" writes, whatever the amount column holds.
    if (isHeaderRow(t, r)) convertToHeaderRow(t, r);
  }
  return written;
}
