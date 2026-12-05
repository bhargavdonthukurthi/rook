import type { CustomTable } from "../domain/custom-table";
import { DocumentEngineError } from "./types";
export type Measure = (text: string, size: number, bold?: boolean) => number;
export type TableLayout = {
  widths: number[];
  fontSize: number;
  hPadding: number;
  vPadding: number;
  headerLines: string[][];
  /** The size the heading row prints at: `fontSize` unless the caller asked for its own heading size. */
  headerFontSize: number;
};
export function normalizeCanonical(value: string): string {
  return value
    .replaceAll("/n", "\n")
    .replaceAll("\\n", "\n")
    .split("\n")
    .map((s) => s.trim())
    .join("\n");
}
export function isSerialHeader(header: string, index: number): boolean {
  if (index !== 0) return false;
  const clean = header
    .trim()
    .toLowerCase()
    .replaceAll(/[\s.\-_/]+/g, "");
  return (
    clean === "#" ||
    clean === "sn" ||
    clean === "sno" ||
    clean === "sl" ||
    clean === "slno" ||
    clean === "sr" ||
    clean === "srno" ||
    clean === "no" ||
    clean === "itemno"
  );
}

function isDescriptionHeader(header: string): boolean {
  const h = header.trim().toLowerCase();
  return (
    h.includes("desc") ||
    h.includes("scope") ||
    h.includes("particular") ||
    h.includes("item") ||
    h.includes("detail") ||
    h.includes("work") ||
    h.includes("piping") ||
    h.includes("wiring") ||
    h.includes("power") ||
    h.includes("electrical") ||
    h.includes("plumbing") ||
    h.includes("hvac") ||
    h.includes("cable") ||
    h.includes("conduit") ||
    h.includes("lighting") ||
    h.includes("installation") ||
    h.includes("material") ||
    h.includes("activity") ||
    h.includes("remark")
  );
}

/** Replicates the UI column size ratios for PDF table layout. */
export function defaultColumnWeight(
  header: string,
  index: number,
  totalCols: number,
): number {
  if (isSerialHeader(header, index)) return 55;
  const h = header
    .trim()
    .toUpperCase()
    .replace(/\s*\([^)]*\)\s*$/, "")
    .trim();
  if (
    h === "QTY" ||
    h === "QUANTITY" ||
    h === "QTY." ||
    h === "NOS" ||
    h === "UNIT" ||
    h === "UNITS" ||
    h === "UOM"
  ) {
    return 75;
  }
  if (h === "%" || h.endsWith("%") || h.includes("PERCENT")) {
    return 95;
  }
  if (
    h === "RATE" ||
    h === "UNIT RATE" ||
    h === "UNIT PRICE" ||
    h === "PRICE"
  ) {
    return 100;
  }
  if (
    h === "AMOUNT" ||
    h === "TOTAL" ||
    h === "NET AMOUNT" ||
    h === "TOTAL AMOUNT" ||
    h === "LINE TOTAL"
  ) {
    return 125;
  }
  if (
    h === "PHASE" ||
    h === "ZONE" ||
    h === "TYPE" ||
    h === "DATE" ||
    h === "STATUS"
  ) {
    return 90;
  }
  if (
    h === "PLEX NUMBER" ||
    h === "PLEX TYPE" ||
    h === "VILLA TYPE" ||
    h === "ITEM CODE" ||
    h === "CODE"
  ) {
    return 110;
  }
  if (h === "PLEX NAME") {
    return 130;
  }
  if (isDescriptionHeader(header)) {
    return 220;
  }
  return totalCols > 7 ? 120 : 160;
}

/**
 * Splits one unbreakable word into pieces that each fit `width` (the widest prefix that fits, character by character).
 * A single character wider than `width` is kept whole so the split always ends.
 */
export function breakWord(
  word: string,
  width: number,
  size: number,
  measure: Measure,
  bold = false,
): string[] {
  const pieces: string[] = [];
  let current = "";
  for (const ch of Array.from(word)) {
    if (current && measure(current + ch, size, bold) > width) {
      pieces.push(current);
      current = ch;
    } else current += ch;
  }
  pieces.push(current);
  return pieces;
}
/**
 * Wraps `text` at spaces. A word wider than `width` stays whole (the caller rejects or tolerates it) unless
 * `breakLong` is set: then it is broken by character as a last resort, so a long IBAN, URL or e-mail still prints.
 */
export function wrapText(
  text: string,
  width: number,
  size: number,
  measure: Measure,
  bold = false,
  breakLong = false,
): string[] {
  const result: string[] = [];
  for (const line of normalizeCanonical(text).split("\n")) {
    let current = "";
    for (const word of line.split(/\s+/)) {
      if (breakLong && measure(word, size, bold) > width) {
        const pieces = breakWord(word, width, size, measure, bold);
        if (current) result.push(current);
        result.push(...pieces.slice(0, -1));
        current = pieces.at(-1)!;
        continue;
      }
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
  /** Base font size relative to the 10pt design size; scales the automatic table font only. */
  fontScale = 1,
  /** Optional own size and measurer of the heading row (a heading style); absent measures the heading like the body. */
  header?: { size?: number; measure?: Measure },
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
      : (n >= 10 ? 7.5 : n >= 7 ? 8.5 : 9.5) * fontScale;
  const fontSize0 = fontSize,
    headerMeasure = header?.measure ?? measure,
    headerSize0 = header?.size ?? fontSize;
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
  // A word wider than this (an IBAN, a URL) is broken by character instead of widening its column, which would shrink
  // the whole table; ordinary words are far narrower, so they are never capped.
  const wordCap = availableWidth * 0.4;
  const headers = table.headers.map(normalizeCanonical),
    minima = headers.map((header, c) => {
      const lines = header.split("\n");
      let maxWord = Math.max(
        ...lines.flatMap((line) =>
          line
            .split(/\s+/)
            .map((word) =>
              Math.min(headerMeasure(word, headerSize0, true), wordCap),
            ),
        ),
      );
      for (const row of table.rows.slice(0, 50)) {
        const isBannerRow =
          row.length > 1 && row.slice(1).every((cell) => cell === "<<");
        if (isBannerRow) continue;
        if (c + 1 < row.length && row[c + 1] === "<<") continue;

        const value = row[c];
        if (value && value !== "<<" && value !== "^^")
          maxWord = Math.max(
            maxWord,
            ...value
              .split(/\s+/)
              .map((word) => Math.min(measure(word, fontSize), wordCap)),
          );
      }
      const rawMin =
        (lines.length > 1
          ? Math.max(
              ...lines.map((line) =>
                Math.min(headerMeasure(line, headerSize0, true), wordCap),
              ),
            )
          : maxWord) +
        2 * hPadding +
        2;
      return isSerialHeader(header, c) ? Math.min(rawMin, 42) : rawMin;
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
  else {
    // Replicate UI size ratios: use explicit user widths if provided, or UI smart defaults
    const hasExplicit =
      table.columnWidths?.length === n &&
      table.columnWidths.every((w) => Number.isFinite(w) && w > 0);
    const weights = hasExplicit
      ? table.columnWidths!.map((w, i) =>
          isSerialHeader(headers[i]!, i) ? Math.min(w, 55) : w,
        )
      : headers.map((h, i) => defaultColumnWeight(h, i, n));
    let remainingWidth = availableWidth,
      remainingWeight = weights.reduce((a, b) => a + b, 0);
    widths = Array<number>(n).fill(0);
    const flexible = new Set(weights.map((_, i) => i));

    // Serial number column stays compact at its measured minimum without absorbing surplus page width
    if (isSerialHeader(headers[0] ?? "", 0) && n > 1) {
      widths[0] = Math.max(minima[0]!, Math.min(42, weights[0]!));
      remainingWidth -= widths[0]!;
      remainingWeight -= weights[0]!;
      flexible.delete(0);
    }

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
  }
  // Headings shrink with the table down to the font floor; a word that still does not fit is then broken by character.
  const headerFontSize = header?.size
    ? header.size * (fontSize / fontSize0)
    : fontSize;
  const headerLines = headers.map((h, i) =>
    wrapText(
      h,
      widths[i]! - 2 * hPadding,
      headerFontSize,
      headerMeasure,
      true,
      true,
    ),
  );
  for (let i = 0; i < n; i++)
    if (
      widths[i]! <= 2 * hPadding ||
      headerLines[i]!.some(
        (line) =>
          headerMeasure(line, headerFontSize, true) >
          widths[i]! - 2 * hPadding + 0.01,
      )
    )
      throw new DocumentEngineError(
        "invalid-layout",
        "A column heading cannot fit at the minimum font size. Widen the column, add a line break or use landscape.",
      );
  return { widths, fontSize, hPadding, vPadding, headerLines, headerFontSize };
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

/** The editor and export must use the same printable page geometry. */
export function documentPageMargins(layout: string) {
  switch (layout) {
    case "compact_clean":
      return { margin: 20, top: 25, bottom: 25 };
    case "creative_studio":
      return { margin: 26, top: 32, bottom: 32 };
    case "classic_corporate":
      return { margin: 34, top: 40, bottom: 40 };
    case "construction_subcontractor":
      return { margin: 28, top: 34, bottom: 34 };
    default:
      return { margin: 30, top: 35, bottom: 35 };
  }
}
