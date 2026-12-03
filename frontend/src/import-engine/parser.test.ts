// @vitest-environment node
import { expect, it } from "vitest";
import ExcelJS from "exceljs";
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import { parseSpreadsheet } from "./parser";
import {
  buildCustomTable,
  buildCustomTablesFromWorkbook,
  detectColumns,
} from "./table-import";
import { customTable, subtotalMinor } from "../domain/custom-table";
const csv = (text: string) =>
  parseSpreadsheet("items.csv", new TextEncoder().encode(text));
async function workbook(configure: (book: ExcelJS.Workbook) => void) {
  const book = new ExcelJS.Workbook();
  configure(book);
  return new Uint8Array(await book.xlsx.writeBuffer());
}
async function merged() {
  return workbook((book) => {
    const s = book.addWorksheet("Sheet1");
    for (const r of [
      ["Description", "Detail", "Amount"],
      ["Rectangle", "", "10"],
      ["", "", "20"],
      ["Horizontal", "", "30"],
      ["Vertical", "Row A", "40"],
      ["", "Row B", "50"],
    ])
      s.addRow(r);
    for (const range of ["A2:B3", "A4:B4", "A5:A6"]) s.mergeCells(range);
  });
}
const patch = (bytes: Uint8Array, fn: (xml: string) => string) => {
  const files = unzipSync(bytes);
  files["xl/worksheets/sheet1.xml"] = strToU8(
    fn(strFromU8(files["xl/worksheets/sheet1.xml"]!)),
  );
  return zipSync(files);
};
it("imports merges, dates/rich text/precision and multiple sheets with no invented blank merges", async () => {
  const rows = (await parseSpreadsheet("items.xlsx", await merged())).Sheet1!;
  expect(rows).toEqual([
    ["Description", "Detail", "Amount"],
    ["Rectangle", "<<", "10"],
    ["^^", "<<", "20"],
    ["Horizontal", "<<", "30"],
    ["Vertical", "Row A", "40"],
    ["^^", "Row B", "50"],
  ]);
  const table = buildCustomTable({ rawRows: rows, firstRowIsHeader: true });
  expect(subtotalMinor(table, 2)).toBe(15000);
  expect(table.quantityColumnIndex).toBe(null);
  const bytes = await workbook((book) => {
    const s = book.addWorksheet("Sheet1");
    s.addRow([
      { richText: [{ text: "Rich " }, { text: "text" }] },
      0.123456789,
      1e-7,
      new Date("2026-09-28T13:14:15Z"),
      true,
    ]);
    s.getCell("D1").numFmt = "yyyy-mm-dd hh:mm:ss";
    book.addWorksheet("Other").addRow(["Two"]);
  });
  const sheets = await parseSpreadsheet("items.xlsx", bytes);
  expect(sheets.Sheet1?.[0]).toEqual([
    "Rich text",
    "0.123456789",
    "0.0000001",
    "2026-09-28 13:14:15",
    "TRUE",
  ]);
  expect(sheets.Other).toEqual([["Two"]]);
});
it("uses saved formula numeric/string/empty string results, never evaluates missing caches", async () => {
  const bytes = await workbook((book) => {
    book.addWorksheet("Sheet1").addRow([
      { formula: 'CONCAT("Work"," item")', result: "Work item" },
      { formula: "SUM(B3:B4)", result: 180 },
      { formula: '""', result: "" },
    ]);
  });
  expect((await parseSpreadsheet("items.xlsx", bytes)).Sheet1).toEqual([
    ["Work item", "180", ""],
  ]);
  const missing = await workbook((book) => {
    book.addWorksheet("Sheet1").addRow([{ formula: "1+1" }]);
  });
  await expect(parseSpreadsheet("items.xlsx", missing)).rejects.toThrow(
    /saved result/i,
  );
  await expect(
    parseSpreadsheet(
      "items.xlsx",
      patch(bytes, (xml) => xml.replace('t="str"', 't="e"')),
    ),
  ).rejects.toThrow(/error/i);
});
it("preserves trailing empty merged rectangles and rejects header/body crossings", async () => {
  const bytes = await workbook((book) => {
    const s = book.addWorksheet("Sheet1");
    s.getCell("A1").value = "Heading";
    s.mergeCells("A1:C3");
  });
  const rows = (await parseSpreadsheet("items.xlsx", bytes)).Sheet1!;
  expect(rows).toEqual([
    ["Heading", "<<", "<<"],
    ["^^", "<<", "<<"],
    ["^^", "<<", "<<"],
  ]);
  expect(() =>
    buildCustomTable({ rawRows: rows, firstRowIsHeader: true }),
  ).toThrow(/merged/i);
  expect(
    buildCustomTable({ rawRows: rows, firstRowIsHeader: false }).rows,
  ).toEqual(rows);
});
it("CSV accepts source grammar, normalizes semicolon decimals and pads to widest data row", async () => {
  expect(
    (await csv('\uFEFFItem,Amount\r\n"First\nSecond ""quote""; note",100\r\n'))
      .Sheet1,
  ).toEqual([
    ["Item", "Amount"],
    ['First\nSecond "quote"; note', "100"],
  ]);
  expect((await csv("Item;Amount\nWidget;12,50")).Sheet1).toEqual([
    ["Item", "Amount"],
    ["Widget", "12.50"],
  ]);
  expect((await csv("Item\tAmount\nWidget\t5")).Sheet1).toEqual([
    ["Item", "Amount"],
    ["Widget", "5"],
  ]);
  expect(
    buildCustomTable({
      rawRows: (await csv("Title\nWidget,10,20")).Sheet1!,
      firstRowIsHeader: true,
    }).headers,
  ).toEqual(["Title", "Column 2", "Column 3"]);
  for (const s of [
    'Item,Amount\n"unclosed,10',
    'Item,Amount\n"closed"junk,10',
    "<<,10",
    "^^,10",
  ])
    await expect(csv(s)).rejects.toThrow();
});
it("enforces compressed/actual-inflated/cell/row/column bounds before workbook allocation", async () => {
  await expect(
    parseSpreadsheet("items.xlsx", new Uint8Array(10 * 1024 * 1024 + 1)),
  ).rejects.toThrow(/10 MB/i);
  const bomb = zipSync({ "padding.bin": new Uint8Array(40 * 1024 * 1024 + 1) });
  await expect(parseSpreadsheet("items.xlsx", bomb)).rejects.toThrow(/40 MB/i);
  const base = await workbook((book) =>
    book.addWorksheet("Sheet1").addRow([1]),
  );
  for (const address of ["A10001", "CW1", "CV1001"])
    await expect(
      parseSpreadsheet(
        "items.xlsx",
        patch(base, (xml) => xml.replace('r="A1"', `r="${address}"`)),
      ),
    ).rejects.toThrow(/100,000|10,000/);
  await expect(
    csv(
      Array.from({ length: 1001 }, () =>
        Array.from({ length: 100 }, () => 1).join(","),
      ).join("\n"),
    ),
  ).rejects.toThrow(/100,000/);
  await expect(
    parseSpreadsheet("bad.xlsx", new Uint8Array([1, 2, 3])),
  ).rejects.toThrow();
  await expect(parseSpreadsheet("legacy.xls", base)).rejects.toThrow(/xlsx/);
});
it("detects exact synonyms and append preserves styles/amounts/sizes without mutating original", () => {
  expect(
    detectColumns(["Internet", "Discount", "Qty", "Unit Rate", "Net Total"]),
  ).toEqual({ amountIndex: 4, quantityIndex: 2, rateIndex: 3 });
  const old = customTable({
    headers: ["Item", "Amount"],
    rows: [["old", "5"]],
    amountColumnIndex: 1,
    columnWidths: [80, 20],
    rowHeights: [50],
    label: "Original",
    fontSize: 8,
    cellPadding: 3,
    orientation: "landscape",
    showSubtotal: false,
    showTotal: false,
    boxedTotal: true,
    centerMergedCells: false,
  });
  const added = buildCustomTable({
    rawRows: [
      ["item", "amount"],
      ["new", "180"],
    ],
    firstRowIsHeader: true,
    existingTable: old,
    appendOnly: true,
  });
  expect(added.rows).toEqual([
    ["old", "5"],
    ["new", "180"],
  ]);
  expect(added.rowHeights).toEqual([50, 36]);
  expect(added).toMatchObject({
    columnWidths: [80, 20],
    fontSize: 8,
    showTotal: false,
    centerMergedCells: false,
    label: "Original",
  });
  added.rows[0]![0] = "changed";
  expect(old.rows[0]?.[0]).toBe("old");
  for (const headers of [
    ["Amount", "Item"],
    ["Item"],
    ["Item", "Amount", "Extra"],
  ])
    expect(() =>
      buildCustomTable({
        rawRows: [headers, headers],
        firstRowIsHeader: true,
        existingTable: old,
        appendOnly: true,
      }),
    ).toThrow(/count and order/i);
  expect(() =>
    buildCustomTable({
      rawRows: [old.headers, ["new", "180"]],
      firstRowIsHeader: true,
      existingTable: { ...old, quantityColumnIndex: 0, rateColumnIndex: 1 },
      appendOnly: true,
    }),
  ).toThrow(/automatic/i);

  // Guard: expression quantity ("22+17") or merged rate ("^^") clears auto qty/rate while keeping amountIndex.
  expect(
    detectColumns(
      ["Scope", "Qty", "Rate", "Amount"],
      [
        ["22. SECTION", "<<", "<<", "<<"],
        ["GI Box", "22+17", "^^", "1560.50"],
      ],
    ),
  ).toEqual({ amountIndex: 3, quantityIndex: null, rateIndex: null });

  const multi = buildCustomTablesFromWorkbook(
    {
      "Section 1": [
        ["Desc", "Qty", "Rate", "Amount"],
        ["22. SECTION", "<<", "<<", "<<"],
        ["Item A", "22+17", "^^", "1,250.25"],
      ],
      "Section 2": [
        ["Desc", "Amount"],
        ["Item B", "750.00"],
      ],
    },
    { currency: "AED" },
  );
  expect(multi.tables).toHaveLength(2);
  expect(multi.tables[0]?.showTotal).toBe(false);
  expect(multi.tables[1]?.showTotal).toBe(true);
  expect(multi.reconciliation).toEqual([
    {
      index: 0,
      label: "Section 1",
      rowCount: 2,
      amountColumnIndex: 3,
      subtotalMinor: 125_025,
    },
    {
      index: 1,
      label: "Section 2",
      rowCount: 1,
      amountColumnIndex: 1,
      subtotalMinor: 75_000,
    },
  ]);
});
