import { Unzip, UnzipInflate } from "fflate";
import { SaxesParser } from "saxes";
import { address, checkSize, ImportError, importLimits } from "./limits";
/** Inflate incrementally and count emitted bytes, rather than trusting ZIP size fields.
 * Inspect XML coordinates/formula caches before ExcelJS allocates sparse arrays. */
export function preflightWorkbook(bytes: Uint8Array): void {
  let expanded = 0,
    files = 0,
    completed = 0,
    worksheetCells = 0;
  let failure: ImportError | null = null;
  const names = new Set<string>();
  const unzip = new Unzip((file) => {
    if (names.has(file.name))
      throw new ImportError("Duplicate workbook archive entry");
    names.add(file.name);
    files++;
    const worksheet = /^xl\/worksheets\/[^/]+\.xml$/.test(file.name);
    let maxRow = 0,
      maxColumn = 0,
      cellType = "",
      inCell = false,
      rowIndex = 0,
      formula = false,
      cache = false,
      value = "",
      inValue = false;
    const parser = worksheet ? new SaxesParser({ xmlns: false }) : null,
      decoder = new TextDecoder("utf-8", { fatal: true });
    parser?.on("doctype", () => {
      throw new ImportError("Workbook XML document types are unsupported");
    });
    const index = (raw: unknown, limit: number, label: string): number => {
      const value = String(raw ?? "");
      const number = Number(value);
      if (
        !/^\d+$/.test(value) ||
        !Number.isSafeInteger(number) ||
        number < 1 ||
        number > limit
      )
        throw new ImportError(
          `Invalid spreadsheet ${label}. Import up to 10,000 rows and 100 columns.`,
        );
      return number;
    };
    parser?.on("opentag", (tag) => {
      const name = tag.name.split(":").at(-1);
      if (name === "row") {
        if (rowIndex) throw new ImportError("Invalid nested spreadsheet row.");
        rowIndex = index(tag.attributes.r, importLimits.rows, "row index");
        maxRow = Math.max(maxRow, rowIndex);
        checkSize(maxRow, maxColumn);
      } else if (name === "col") {
        const min = index(
            tag.attributes.min,
            importLimits.columns,
            "column range",
          ),
          max = index(tag.attributes.max, importLimits.columns, "column range");
        if (min > max)
          throw new ImportError("Invalid spreadsheet column range.");
        maxColumn = Math.max(maxColumn, max);
        checkSize(maxRow, maxColumn);
      } else if (name === "c") {
        inCell = true;
        cellType = String(tag.attributes.t ?? "");
        formula = false;
        cache = false;
        value = "";
        const ref = String(tag.attributes.r ?? "");
        const [r, c] = address(ref);
        maxRow = Math.max(maxRow, r + 1);
        maxColumn = Math.max(maxColumn, c + 1);
        checkSize(maxRow, maxColumn);
        if (r + 1 !== rowIndex)
          throw new ImportError(
            "Spreadsheet cell address does not match its containing row.",
          );
        if (cellType === "e")
          throw new ImportError(
            "A cell contains an Excel error. Correct it before importing.",
          );
      } else if (name === "f" && inCell) formula = true;
      else if (name === "v" && inCell) {
        cache = true;
        inValue = true;
      } else if (name === "mergeCell")
        for (const ref of String(tag.attributes.ref ?? "").split(":")) {
          const [r, c] = address(ref);
          maxRow = Math.max(maxRow, r + 1);
          maxColumn = Math.max(maxColumn, c + 1);
          checkSize(maxRow, maxColumn);
        }
    });
    parser?.on("text", (text) => {
      if (inValue) value += text;
    });
    parser?.on("closetag", (tag) => {
      const name = tag.name.split(":").at(-1);
      if (name === "row") rowIndex = 0;
      if (name === "v") inValue = false;
      if (name === "c") {
        if (formula && (!cache || (!value && cellType !== "str")))
          throw new ImportError(
            "A formula has no saved result. Recalculate and save the workbook in Excel before importing.",
          );
        if (
          cache &&
          value &&
          (cellType === "" || cellType === "n") &&
          !Number.isFinite(Number(value))
        )
          throw new ImportError("A cell contains an invalid number.");
        inCell = false;
      }
    });
    file.ondata = (error, chunk, final) => {
      if (failure) return;
      try {
        if (error)
          throw new ImportError(
            "This workbook could not be read. Save a new .xlsx copy.",
          );
        expanded += chunk.byteLength;
        if (expanded > importLimits.expandedBytes) {
          file.terminate();
          throw new ImportError(
            "The expanded workbook exceeds the 40 MB import limit.",
          );
        }
        if (parser) {
          parser.write(decoder.decode(chunk, { stream: !final }));
          if (final) {
            parser.close();
            worksheetCells += maxRow * maxColumn;
            if (worksheetCells > importLimits.cells)
              throw new ImportError("The workbook exceeds 100,000 cells.");
          }
        }
        if (final) completed++;
      } catch (error) {
        failure =
          error instanceof ImportError
            ? error
            : new ImportError(
                "This workbook could not be read. Save a new .xlsx copy.",
              );
        file.terminate();
      }
    };
    file.start();
  });
  unzip.register(UnzipInflate);
  for (let offset = 0; offset < bytes.length; offset += 1024) {
    unzip.push(
      bytes.subarray(offset, offset + 1024),
      offset + 1024 >= bytes.length,
    );
    if (failure) throw failure;
  }
  if (
    files === 0 ||
    files !== completed ||
    !names.has("xl/workbook.xml") ||
    !names.has("[Content_Types].xml")
  )
    throw new ImportError(
      "This workbook could not be read. Save a new .xlsx copy.",
    );
}
