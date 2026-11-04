import ExcelJS from "exceljs";
import {
  ImportError,
  importLimits,
  checkSize,
  address,
  rectangular,
} from "./limits";
import { parseCsv } from "./csv";
import { preflightWorkbook } from "./workbook-preflight";
export type SpreadsheetSheets = Record<string, string[][]>;
export function plainNumber(value: number): string {
  if (!Number.isFinite(value))
    throw new ImportError("A cell contains an invalid number.");
  const text = String(value);
  if (!/[eE]/.test(text)) return text;
  const [mantissa, exponent] = text.toLowerCase().split("e"),
    negative = mantissa!.startsWith("-"),
    base = mantissa!.replace("-", ""),
    digits = base.replace(".", "");
  const decimal =
    (base.includes(".") ? base.indexOf(".") : base.length) + Number(exponent);
  return `${negative ? "-" : ""}${decimal <= 0 ? "0." + "0".repeat(-decimal) + digits : decimal >= digits.length ? digits + "0".repeat(decimal - digits.length) : digits.slice(0, decimal) + "." + digits.slice(decimal)}`;
}
function formatValue(value: ExcelJS.CellValue, numFmt?: string): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return plainNumber(value);
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (typeof value === "string") return value.trim();
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime()))
      throw new ImportError("A cell contains an invalid date.");
    const iso = value.toISOString();
    return /[hs]/i.test((numFmt ?? "").replace(/"[^"]*"/g, ""))
      ? iso.slice(0, 19).replace("T", " ")
      : iso.slice(0, 10);
  }
  if ("error" in value)
    throw new ImportError("A cell contains an Excel error.");
  if ("formula" in value || "sharedFormula" in value) {
    // Preflight already rejects missing caches. ExcelJS drops a valid empty t=str result.
    if (value.result === undefined || value.result === null) return "";
    return formatValue(value.result, numFmt);
  }
  if ("richText" in value)
    return value.richText
      .map((part) => part.text)
      .join("")
      .trim();
  if ("text" in value) return value.text.trim();
  throw new ImportError("A cell contains an unsupported value.");
}
export async function parseSpreadsheet(
  name: string,
  bytes: Uint8Array,
): Promise<SpreadsheetSheets> {
  if (bytes.length === 0) throw new ImportError("The selected file is empty.");
  if (bytes.length > importLimits.fileBytes)
    throw new ImportError("Choose a spreadsheet smaller than 10 MB.");
  if (name.toLowerCase().endsWith(".csv")) return { Sheet1: parseCsv(bytes) };
  if (!name.toLowerCase().endsWith(".xlsx"))
    throw new ImportError(
      "Choose an .xlsx or .csv file. Save legacy .xls files as .xlsx first.",
    );
  try {
    preflightWorkbook(bytes);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(bytes as unknown as ExcelJS.Buffer);
    const result: SpreadsheetSheets = Object.create(null);
    let totalCells = 0;
    for (const sheet of book.worksheets) {
      let rowCount = sheet.rowCount,
        columnCount = sheet.columnCount;
      checkSize(rowCount, columnCount);
      const merges = sheet.model.merges ?? [];
      for (const range of merges) {
        const ends = range.split(":");
        const [r, c] = address(ends.at(-1)!);
        rowCount = Math.max(rowCount, r + 1);
        columnCount = Math.max(columnCount, c + 1);
        checkSize(rowCount, columnCount);
      }
      const rows = Array.from({ length: rowCount }, (_, r) =>
        Array.from({ length: columnCount }, (_, c) => {
          const cell = sheet.getCell(r + 1, c + 1);
          if (cell.isMerged && cell.master.address !== cell.address) return "";
          const value = formatValue(cell.value, cell.numFmt);
          if (value === "<<" || value === "^^")
            throw new ImportError(
              "Literal << and ^^ cell values are reserved for table merges.",
            );
          return value;
        }),
      );
      for (const range of merges) {
        const ends = range.split(":"),
          [r0, c0] = address(ends[0]!),
          [r1, c1] = address(ends.at(-1)!);
        for (let r = r0; r <= r1; r++)
          for (let c = c0; c <= c1; c++)
            if (c > c0) rows[r]![c] = "<<";
            else if (r > r0) rows[r]![c] = "^^";
      }
      while (rows.length && rows.at(-1)!.every((c) => !c)) rows.pop();
      const cells = rectangular(rows);
      totalCells += cells.length * (cells[0]?.length ?? 0);
      if (totalCells > importLimits.cells)
        throw new ImportError("The workbook exceeds 100,000 cells.");
      result[sheet.name] = cells;
    }
    return result;
  } catch (error) {
    if (error instanceof ImportError) throw error;
    throw new ImportError(
      "This workbook could not be read. Open it in Excel and save a new .xlsx copy.",
    );
  }
}
