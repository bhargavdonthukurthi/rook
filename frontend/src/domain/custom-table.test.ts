import { expect, it } from "vitest";
import {
  customTable,
  defaultTable,
  subtotalMinor,
  horizontalMergeSpan,
  verticalMergeSpan,
  convertToHeaderRow,
  splitHeaderRow,
  parseClipboardGrid,
  pasteGrid,
} from "./custom-table";
it("preserves defaults and rounds each row once with headers excluded", () => {
  const t = defaultTable();
  t.rows = [
    ["phase", "<<", "<<", "<<", "<<"],
    ...Array.from({ length: 3 }, () => ["a", "b", "1", "0.145", "99"]),
  ];
  expect(subtotalMinor(t, 2)).toBe(45);
  expect(t.boxedTotal).toBe(true);
  expect(t.centerMergedCells).toBe(true);
  expect(
    customTable({
      headers: ["Amount"],
      rows: [["USD 1,200.55"], ["bad.."], ["-2.00"]],
      amountColumnIndex: 0,
    }).showTotal,
  ).toBe(true);
  expect(
    subtotalMinor(
      customTable({
        headers: ["Amount"],
        rows: [["USD 1,200.55"], ["bad.."], ["-2.00"]],
        amountColumnIndex: 0,
      }),
      2,
    ),
  ).toBe(119855);
});
it("restores sizing and styles without losing merge sentinels", () => {
  const raw = {
    headers: ["Scope", "Detail", "Amount"],
    rows: [
      ["Rectangle", "<<", "10"],
      ["^^", "<<", "20"],
      ["Vertical", "rowA", "40"],
      ["^^", "rowB", "50"],
    ],
    amountColumnIndex: 2,
    columnWidths: [80, 120, 60],
    rowHeights: [30, 90, 30, 70],
    label: "Scope",
    showSubtotal: false,
    showTotal: false,
    boxedTotal: true,
    fontSize: 8,
    cellPadding: 3,
    orientation: "landscape",
    centerMergedCells: false,
  };
  expect(customTable(JSON.parse(JSON.stringify(raw)))).toEqual({
    ...raw,
    quantityColumnIndex: null,
    rateColumnIndex: null,
    hideHeaders: false,
  });
  const t = customTable(raw);
  expect(horizontalMergeSpan(t, 1, 1)).toEqual([0, 1]);
  expect(verticalMergeSpan(t, 1, 0)).toEqual([0, 1]);
  expect(verticalMergeSpan(t, 3, 0)).toEqual([2, 3]);
  convertToHeaderRow(t, 2, "Section");
  expect(t.rows[2]).toEqual(["Section", "<<", "<<"]);
  splitHeaderRow(t, 2);
  expect(t.rows[2]).toEqual(["Section", "", ""]);
});
it("parses quoted clipboard fields and skips covered/writeup/computed cells while adding rows", () => {
  expect(parseClipboardGrid('"a\nb"\t"say ""yes"""\r\nx\ty\r\n')).toEqual([
    ["a\nb", 'say "yes"'],
    ["x", "y"],
  ]);
  const t = defaultTable();
  t.rows = [
    ["phase", "<<", "<<", "<<", "<<"],
    ["anchor", "<<", "1", "2", ""],
    ["^^", "detail", "3", "4", ""],
  ];
  expect(
    pasteGrid(
      t,
      "x\ty\t9\t8\t100\nx\ty\t5\t6\t200\nx\ty\t7\t8\t300\na\tb\t1\t2\t400",
      0,
      0,
    ),
  ).toBe(10);
  expect(t.rows[0]).toEqual(["phase", "<<", "<<", "<<", "<<"]);
  expect(t.rows[1]).toEqual(["x", "<<", "5", "6", ""]);
  expect(t.rows[2]?.[0]).toBe("^^");
  expect(t.rows[3]).toEqual(["a", "b", "1", "2", ""]);
});
it("guards unsafe row sums", () => {
  expect(() =>
    subtotalMinor(
      customTable({
        headers: ["Amount"],
        rows: [
          [String(Number.MAX_SAFE_INTEGER)],
          [String(Number.MAX_SAFE_INTEGER)],
        ],
        amountColumnIndex: 0,
      }),
      0,
    ),
  ).toThrow(RangeError);
});
