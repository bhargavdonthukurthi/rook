import type { CustomTable } from "../domain/custom-table";
import { DocumentEngineError } from "./types";
export type Measure = (text: string, size: number, bold?: boolean) => number;
export type TableLayout = {
  widths: number[];
  fontSize: number;
  hPadding: number;
  vPadding: number;
  headerLines: string[][];
};
export function normalizeCanonical(value: string): string {
  return value
    .replaceAll("/n", "\n")
    .replaceAll("\\n", "\n")
    .split("\n")
    .map((s) => s.trim())
    .join("\n");
}
export function wrapText(
  text: string,
  width: number,
  size: number,
  measure: Measure,
  bold = false,
): string[] {
  const result: string[] = [];
  for (const line of normalizeCanonical(text).split("\n")) {
    let current = "";
    for (const word of line.split(/\s+/)) {
      const candidate = current ? `${current} ${word}` : word;
      if (current && measure(candidate, size, bold) > width) {
        result.push(current);
        current = word;
      } else current = candidate;
    }
    result.push(current);
  }
  return result;
}
export function resolveTableLayout(
  table: CustomTable,
  availableWidth: number,
  measure: Measure,
): TableLayout {
  const n = table.headers.length;
  if (!n || !Number.isFinite(availableWidth) || availableWidth <= 0)
    throw new DocumentEngineError(
      "invalid-layout",
      "The table has no printable columns.",
    );
  let fontSize =
    table.fontSize !== null &&
    table.fontSize !== undefined &&
    table.fontSize >= 6.5
      ? table.fontSize
      : n >= 10
        ? 7.5
        : n >= 7
          ? 8.5
          : 9.5;
  const hPadding =
      table.cellPadding ?? (fontSize <= 7.5 ? 2.5 : fontSize <= 8.5 ? 3.5 : 5),
    vPadding =
      table.cellPadding ?? (fontSize <= 7.5 ? 3 : fontSize <= 8.5 ? 4 : 5);
  if (
    !Number.isFinite(fontSize) ||
    fontSize > 100 ||
    hPadding < 0 ||
    vPadding < 0 ||
    !Number.isFinite(hPadding) ||
    !Number.isFinite(vPadding)
  )
    throw new DocumentEngineError(
      "invalid-layout",
      "The table font or padding is invalid.",
    );
  const headers = table.headers.map(normalizeCanonical),
    minima = headers.map((header, c) => {
      const lines = header.split("\n");
      let maxWord = Math.max(
        ...lines.flatMap((line) =>
          line.split(/\s+/).map((word) => measure(word, fontSize, true)),
        ),
      );
      for (const row of table.rows.slice(0, 50)) {
        const value = row[c];
        if (value && value !== "<<" && value !== "^^")
          maxWord = Math.max(
            maxWord,
            ...value.split(/\s+/).map((word) => measure(word, fontSize)),
          );
      }
      return (
        (lines.length > 1
          ? Math.max(...lines.map((line) => measure(line, fontSize, true)))
          : maxWord) +
        2 * hPadding +
        2
      );
    });
  let sum = minima.reduce((a, b) => a + b, 0);
  if (sum > availableWidth && fontSize > 6.5) {
    const overhead = n * (hPadding * 2 + 2),
      ratio = (availableWidth - overhead) / (sum - overhead),
      fitted = Math.max(6.5, fontSize * ratio);
    for (let i = 0; i < n; i++)
      minima[i] =
        ((minima[i]! - 2 * hPadding - 2) * fitted) / fontSize +
        2 * hPadding +
        2;
    fontSize = fitted;
    sum = minima.reduce((a, b) => a + b, 0);
  }
  let widths: number[];
  if (sum >= availableWidth)
    widths = minima.map((w) => (w * availableWidth) / sum);
  else if (
    table.columnWidths?.length === n &&
    table.columnWidths.every((w) => Number.isFinite(w) && w > 0)
  ) {
    const weights = table.columnWidths;
    let remainingWidth = availableWidth,
      remainingWeight = weights.reduce((a, b) => a + b, 0);
    widths = Array<number>(n).fill(0);
    const flexible = new Set(weights.map((_, i) => i));
    while (flexible.size) {
      const pinned = [...flexible].filter(
        (i) => (remainingWidth * weights[i]!) / remainingWeight < minima[i]!,
      );
      if (!pinned.length) {
        for (const i of flexible)
          widths[i] = (remainingWidth * weights[i]!) / remainingWeight;
        break;
      }
      for (const i of pinned) {
        widths[i] = minima[i]!;
        remainingWidth -= minima[i]!;
        remainingWeight -= weights[i]!;
        flexible.delete(i);
      }
    }
  } else {
    const weights = headers.map((h) =>
        Math.max(1, measure(h.replaceAll("\n", " "), fontSize, true)),
      ),
      total = weights.reduce((a, b) => a + b, 0);
    widths = minima.map(
      (min, i) => min + ((availableWidth - sum) * weights[i]!) / total,
    );
  }
  // No mid-word clipping at the font floor: unsupported dense tables require wider page/user changes.
  const headerLines = headers.map((h, i) =>
    wrapText(h, widths[i]! - 2 * hPadding, fontSize, measure, true),
  );
  for (let i = 0; i < n; i++)
    if (
      widths[i]! <= 2 * hPadding ||
      headerLines[i]!.some(
        (line) =>
          measure(line, fontSize, true) > widths[i]! - 2 * hPadding + 0.01,
      )
    )
      throw new DocumentEngineError(
        "invalid-layout",
        "A column heading cannot fit at the minimum font size. Widen the column, add a line break or use landscape.",
      );
  return { widths, fontSize, hPadding, vPadding, headerLines };
}
export type MergedCell = {
  row: number;
  column: number;
  rowSpan: number;
  columnSpan: number;
  text: string;
};
export function mergedCells(table: CustomTable): MergedCell[] {
  const covered = new Set<string>(),
    cells: MergedCell[] = [];
  for (let r = 0; r < table.rows.length; r++)
    for (let c = 0; c < table.headers.length; c++) {
      const key = `${r}:${c}`;
      if (covered.has(key)) continue;
      const value = table.rows[r]?.[c] ?? "";
      if (value === "<<" || value === "^^")
        throw new DocumentEngineError(
          "invalid-layout",
          "A table merge has no anchor. Split or repair the merged cells.",
        );
      let c1 = c,
        r1 = r;
      while (c1 + 1 < table.headers.length && table.rows[r]?.[c1 + 1] === "<<")
        c1++;
      while (r1 + 1 < table.rows.length && table.rows[r1 + 1]?.[c] === "^^")
        r1++;
      for (let rr = r; rr <= r1; rr++)
        for (let cc = c; cc <= c1; cc++) {
          const expected = cc > c ? "<<" : rr > r ? "^^" : value;
          if (
            (table.rows[rr]?.[cc] ?? "") !== expected ||
            covered.has(`${rr}:${cc}`)
          )
            throw new DocumentEngineError(
              "invalid-layout",
              "A table merge rectangle is inconsistent. Split or repair the merged cells.",
            );
          covered.add(`${rr}:${cc}`);
        }
      cells.push({
        row: r,
        column: c,
        rowSpan: r1 - r + 1,
        columnSpan: c1 - c + 1,
        text: value,
      });
    }
  return cells;
}
/** A chain of vertical spans produces a single indivisible group. */
export function mergedRowGroups(
  rows: number,
  cells: readonly MergedCell[],
): [number, number][] {
  const groups: [number, number][] = [];
  for (let start = 0; start < rows;) {
    let end = start;
    for (let r = start; r <= end; r++)
      for (const cell of cells)
        if (cell.row === r) end = Math.max(end, cell.row + cell.rowSpan - 1);
    groups.push([start, end]);
    start = end + 1;
  }
  return groups;
}
