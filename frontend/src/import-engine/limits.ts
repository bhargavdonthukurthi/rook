export const importLimits = Object.freeze({
  fileBytes: 10 * 1024 * 1024,
  expandedBytes: 40 * 1024 * 1024,
  rows: 10000,
  columns: 100,
  cells: 100000,
});
export class ImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImportError";
  }
}
export function checkSize(rows: number, columns: number): void {
  if (
    rows > importLimits.rows ||
    columns > importLimits.columns ||
    rows * columns > importLimits.cells
  )
    throw new ImportError(
      "Import up to 10,000 rows, 100 columns and 100,000 cells at a time.",
    );
}
export function address(value: string): [number, number] {
  const m = /^([A-Z]+)([1-9]\d*)$/.exec(value);
  if (!m) throw new ImportError("Invalid spreadsheet cell address");
  let column = 0;
  for (const ch of m[1]!) column = column * 26 + ch.charCodeAt(0) - 64;
  const row = Number(m[2]);
  checkSize(row, column);
  return [row - 1, column - 1];
}
export function rectangular(rows: string[][]): string[][] {
  const columns = rows.reduce((max, row) => Math.max(max, row.length), 0);
  checkSize(rows.length, columns);
  return rows.map((row) => [
    ...row,
    ...Array<string>(columns - row.length).fill(""),
  ]);
}
