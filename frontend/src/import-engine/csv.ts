import { checkSize, ImportError, rectangular } from "./limits";
export function parseCsv(bytes: Uint8Array): string[][] {
  const text = new TextDecoder("utf-8", { fatal: true })
    .decode(bytes)
    .replace(/^\uFEFF/, "");
  const counts = new Map([
    [",", 0],
    [";", 0],
    ["\t", 0],
  ]);
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"') {
      if (quoted && text[i + 1] === '"') i++;
      else quoted = !quoted;
    } else if (!quoted) {
      if (ch === "\n" || ch === "\r") break;
      if (counts.has(ch)) counts.set(ch, counts.get(ch)! + 1);
    }
  }
  let delimiter = ",",
    max = -1;
  for (const [ch, count] of counts)
    if (count > max) {
      delimiter = ch;
      max = count;
    }
  const rows: string[][] = [];
  let row: string[] = [],
    field = "",
    closedQuote = false;
  quoted = false;
  const endField = () => {
    let value = field.trim();
    if (value === "<<" || value === "^^")
      throw new ImportError(
        "Literal << and ^^ cell values are reserved for table merges.",
      );
    if (delimiter === ";" && /^[+-]?\d+,\d+$/.test(value))
      value = value.replace(",", ".");
    row.push(value);
    checkSize(rows.length + 1, row.length);
    field = "";
    closedQuote = false;
  };
  const endRow = () => {
    endField();
    if (row.some(Boolean)) rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
          closedQuote = true;
        }
      } else field += ch;
    } else if (ch === delimiter) endField();
    else if (ch === "\r" || ch === "\n") {
      endRow();
      if (ch === "\r" && text[i + 1] === "\n") i++;
    } else if (ch === '"' && !field && !closedQuote) quoted = true;
    else if (ch === '"' || (closedQuote && ch.trim()))
      throw new ImportError(
        "The CSV contains invalid quoting. Save a new CSV copy and try again.",
      );
    else if (!closedQuote) field += ch;
  }
  if (quoted) throw new ImportError("The CSV has an unclosed quoted cell.");
  if (field || row.length || closedQuote) endRow();
  return rectangular(rows);
}
