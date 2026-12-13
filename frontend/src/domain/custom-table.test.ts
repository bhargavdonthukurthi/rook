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
  isHeaderRow,
  addHeaderRow,
  computedAmountForRow,
  normalizeBannerRows,
  visibleCustomTable,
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
it("parses the same currency-prefixed amounts as the document backend", () => {
  const t = customTable({
    headers: ["Amount"],
    rows: [["AED 100.00"], ["USD 1,200.55"], ["100 AED"], ["$-2.00"]],
    amountColumnIndex: 0,
  });
  expect(subtotalMinor(t, 2)).toBe(129855);
});
it("rounds negative custom-table rows half away from zero", () => {
  const t = customTable({
    headers: ["Amount"],
    rows: [["-0.145"]],
    amountColumnIndex: 0,
  });
  expect(subtotalMinor(t, 2)).toBe(-15);
});
it("a pasted heading row is the heading row 'Add heading row' writes, even when the amount column is calculated", () => {
  const t = defaultTable();
  t.rows = [["", "", "", "", ""]];
  expect(defaultTable().amountColumnIndex).toBe(4);
  // the amount cell is read-only, so the paste leaves it empty
  pasteGrid(t, "A. FIRST FLOOR\t<<\t<<\t<<\t<<\n1\tCable\t2\t3\t6", 0, 0);
  expect(t.rows[0]).toEqual(["A. FIRST FLOOR", "<<", "<<", "<<", "<<"]);
  expect(isHeaderRow(t, 0)).toBe(true);
  const added = defaultTable();
  addHeaderRow(added, "A. FIRST FLOOR");
  expect(added.rows.at(-1)).toEqual(t.rows[0]);
  // the heading is never computed or summed
  expect(computedAmountForRow(t, 0)).toBe(0);
  expect(subtotalMinor(t, 2)).toBe(subtotalMinor(customTable({ ...t, rows: [t.rows[1]!] }), 2));
});
it("a heading row whose calculated amount cell is empty counts as a heading row; other rows do not", () => {
  const t = defaultTable();
  t.rows = [
    ["Heading", "<<", "<<", "<<", ""],
    ["Heading", "<<", "<<", "5", ""],
    ["", "", "", "", ""],
    ["text", "", "", "", ""],
  ];
  expect([0, 1, 2, 3].map((r) => isHeaderRow(t, r))).toEqual([true, false, false, false]);
  expect(normalizeBannerRows(t).rows[0]).toEqual(["Heading", "<<", "<<", "<<", "<<"]);
  expect(normalizeBannerRows(t).rows.slice(1)).toEqual(t.rows.slice(1));
  // nothing to repair: the same table comes back
  const clean = defaultTable();
  expect(normalizeBannerRows(clean)).toBe(clean);
  // a table whose amount is typed (not calculated) keeps today's rule
  const typed = customTable({ ...t, quantityColumnIndex: null, rateColumnIndex: null });
  expect(isHeaderRow(typed, 0)).toBe(false);
});
it("visibleCustomTable filters hidden columns and preserves amounts and section headings", () => {
  const t = customTable({
    headers: ["SN", "Item", "Qty", "Rate", "Amount"],
    rows: [
      ["PHASE 1", "<<", "<<", "<<", "<<"],
      ["1", "Cabling", "2", "50", "100"],
    ],
    columnWidths: [40, 200, 60, 80, 100],
    quantityColumnIndex: 2,
    rateColumnIndex: 3,
    amountColumnIndex: 4,
    hiddenColumns: [0, 3],
  });
  const vis = visibleCustomTable(t);
  expect(vis.headers).toEqual(["Item", "Qty", "Amount"]);
  expect(vis.rows[0]).toEqual(["PHASE 1", "<<", "<<"]);
  expect(vis.rows[1]).toEqual(["Cabling", "2", "100"]);
  expect(vis.quantityColumnIndex).toBe(1);
  expect(vis.rateColumnIndex).toBeNull();
  expect(vis.amountColumnIndex).toBe(2);
  expect(subtotalMinor(vis, 2)).toBe(10000);
});
