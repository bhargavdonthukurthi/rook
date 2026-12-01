/**
 * The two text rules the bank box and the bulleted notes / terms share between the PDF (`schema-to-pdf`) and the canvas
 * views, so both show the same lines.
 */

/** One bullet per non-empty line; a marker typed in front of a line (`- `, `* `, a bullet) is not doubled. */
export function bulletItems(lines: readonly string[]): string[] {
  return lines
    .map((line) => line.replace(/^\s*[•·*-]\s+/, "").trim())
    .filter(Boolean);
}

export type BankRow = { label?: string; value: string };

/** Bank lines as box rows: each line is split at its FIRST colon into label and value; a line without one has no label. */
export function bankRowsOf(lines: readonly string[]): BankRow[] {
  return lines
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const at = line.indexOf(":");
      return at > 0
        ? { label: line.slice(0, at).trim(), value: line.slice(at + 1).trim() }
        : { value: line };
    });
}
