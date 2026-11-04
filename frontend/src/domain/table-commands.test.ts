import { describe, expect, it } from "vitest";
import { customTable, defaultTable, subtotalMinor } from "./custom-table";
import {
  autoMergeColumn,
  canMergeColumn,
  mergeColumnCells,
  protectedColumnReason,
  unmergeColumnCells,
} from "./table-commands";

function table(values: string[]) {
  return customTable({
    headers: ["Code", "Description"],
    rows: values.map((value) => [value, "detail"]),
  });
}

describe("column merge commands", () => {
  it("merges identical nonempty consecutive values, preserving blanks and distinct values", () => {
    const t = table(["12", "12", "", "A", "A", "B", " ", " "]);
    expect(autoMergeColumn(t, 0)).toBe(2);
    expect(t.rows.map((row) => row[0])).toEqual([
      "12",
      "^^",
      "",
      "A",
      "^^",
      "B",
      " ",
      " ",
    ]);
    expect(autoMergeColumn(t, 0)).toBe(0);
  });
  it("merges the selected range and retains a value when its first cell is blank", () => {
    const t = table(["outside", "", "item", "item", ""]);
    expect(mergeColumnCells(t, 0, 1, 4)).toBe(1);
    expect(t.rows.map((row) => row[0])).toEqual([
      "outside",
      "item",
      "^^",
      "^^",
      "^^",
    ]);
    expect(unmergeColumnCells(t, 0)).toBe(1);
    expect(t.rows.map((row) => row[0])).toEqual([
      "outside",
      "item",
      "item",
      "item",
      "item",
    ]);
  });
  it("never merges distinct values or changes any cell on failure", () => {
    const t = table(["A", "A", "B"]);
    const before = structuredClone(t);
    expect(() => mergeColumnCells(t, 0, 0, 2)).toThrow(/different|distinct/i);
    expect(t).toEqual(before);
  });
  it("stops auto merge at header rows and horizontal spans", () => {
    const t = table(["A", "A", "Section", "A", "A", "A", "A"]);
    t.rows[2] = ["Section", "<<"];
    t.rows[4] = ["A", "<<"];
    expect(autoMergeColumn(t, 0)).toBe(2);
    expect(t.rows.map((row) => row[0])).toEqual([
      "A",
      "^^",
      "Section",
      "A",
      "A",
      "A",
      "^^",
    ]);
    const before = structuredClone(t);
    expect(() => mergeColumnCells(t, 0, 2, 4)).toThrow(/header|horizontal/i);
    expect(t).toEqual(before);
  });
  it("rejects partial existing groups without changing earlier eligible groups", () => {
    const t = table(["A", "^^", "B", "B", "C", "^^"]);
    const before = structuredClone(t);
    for (const command of [
      autoMergeColumn,
      mergeColumnCells,
      unmergeColumnCells,
    ]) {
      expect(() => command(t, 0, 0, 4)).toThrow(/whole|partial|entire/i);
      expect(t).toEqual(before);
    }
    expect(unmergeColumnCells(t, 0, 0, 1)).toBe(1);
    expect(t.rows[1]?.[0]).toBe("A");
  });
  it("can combine whole existing groups with identical values", () => {
    const t = table(["A", "^^", "A", "^^"]);
    expect(mergeColumnCells(t, 0, 0, 3)).toBe(1);
    expect(t.rows.map((row) => row[0])).toEqual(["A", "^^", "^^", "^^"]);
  });
  it.each([
    { values: ["^^", "A"] },
    { values: ["", "^^"] },
    { values: [" ", "^^"] },
  ])(
    "rejects malformed orphan or blank-anchor vertical merges $values",
    ({ values }) => {
      const t = table(values);
      const before = structuredClone(t);
      for (const command of [
        autoMergeColumn,
        mergeColumnCells,
        unmergeColumnCells,
      ]) {
        expect(() => command(t, 0, 0, 1)).toThrow(/orphan|anchor|malformed/i);
        expect(t).toEqual(before);
      }
    },
  );
  it("rejects horizontal and vertical intersections without altering horizontal merges", () => {
    const t = table(["A", "^^"]);
    t.rows[0] = ["A", "<<"];
    const before = structuredClone(t);
    expect(() => unmergeColumnCells(t, 0)).toThrow(/horizontal|incompatible/i);
    expect(t).toEqual(before);
    const horizontal = table(["A", "A"]);
    horizontal.rows[0] = ["A", "<<"];
    expect(unmergeColumnCells(horizontal, 0)).toBe(0);
    expect(horizontal.rows[0]).toEqual(["A", "<<"]);
  });
  it("protects quantity, rate and amount columns and preserves computed totals", () => {
    const t = defaultTable();
    t.rows = [
      ["code", "item", "2", "3.75", "7.50"],
      ["code", "item", "2", "3.75", "7.50"],
    ];
    const before = structuredClone(t);
    expect(subtotalMinor(t, 2)).toBe(1500);
    for (const column of [2, 3, 4]) {
      expect(canMergeColumn(t, column)).toBe(false);
      expect(protectedColumnReason(t, column)).toMatch(
        /financial|quantity|rate|amount/i,
      );
      for (const command of [
        autoMergeColumn,
        mergeColumnCells,
        unmergeColumnCells,
      ]) {
        expect(() => command(t, column, 0, 1)).toThrow(
          /financial|quantity|rate|amount/i,
        );
        expect(t).toEqual(before);
      }
    }
    expect(autoMergeColumn(t, 0)).toBe(1);
    expect(subtotalMinor(t, 2)).toBe(1500);
    expect(unmergeColumnCells(t, 0)).toBe(1);
    expect(subtotalMinor(t, 2)).toBe(1500);
  });
  it("protects a manual amount column at index zero", () => {
    const t = customTable({
      headers: ["Amount", "Text"],
      rows: [
        ["1.23", "x"],
        ["1.23", "x"],
      ],
      amountColumnIndex: 0,
    });
    expect(canMergeColumn(t, 0)).toBe(false);
    expect(() => autoMergeColumn(t, 0)).toThrow(/amount|financial/i);
    expect(subtotalMinor(t, 2)).toBe(246);
    expect(canMergeColumn(t, 1)).toBe(true);
  });
  it("validates indices, reversed ranges and missing cells before mutation", () => {
    const t = table(["A", "A"]);
    for (const [column, start, end] of [
      [-1, 0, 1],
      [2, 0, 1],
      [0.5, 0, 1],
      [0, -1, 1],
      [0, 1, 0],
      [0, 0, 2],
      [0, 0.5, 1],
      [0, NaN, 1],
    ]) {
      const before = structuredClone(t);
      expect(canMergeColumn(t, column!)).toBe(column === 0);
      for (const command of [
        autoMergeColumn,
        mergeColumnCells,
        unmergeColumnCells,
      ]) {
        expect(() => command(t, column!, start!, end!)).toThrow(
          /column|row|range/i,
        );
        expect(t).toEqual(before);
      }
    }
    t.rows[1] = [];
    const before = structuredClone(t);
    expect(() => autoMergeColumn(t, 0)).toThrow(/missing|cell|row/i);
    expect(t).toEqual(before);
  });
  it("requires at least two rows and a nonempty value for manual merge", () => {
    expect(() => mergeColumnCells(table(["A"]), 0, 0, 0)).toThrow(/two|2/i);
    expect(() => mergeColumnCells(table(["", " "]), 0, 0, 1)).toThrow(
      /nonempty|non-empty|value/i,
    );
    expect(autoMergeColumn(table(["A"]), 0)).toBe(0);
    expect(unmergeColumnCells(table(["A"]), 0)).toBe(0);
  });
});

it("rejects orphan horizontal continuation cells without changing the table", () => {
  const t = table(["<<", "A"]);
  const before = structuredClone(t);
  for (const command of [
    autoMergeColumn,
    mergeColumnCells,
    unmergeColumnCells,
  ]) {
    expect(() => command(t, 0, 0, 1)).toThrow(/orphan|horizontal/i);
    expect(t).toEqual(before);
  }
});
