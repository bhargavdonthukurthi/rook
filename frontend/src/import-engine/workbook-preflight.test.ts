// @vitest-environment node
import { expect, it } from "vitest";
import { zipSync, strToU8 } from "fflate";
import { preflightWorkbook } from "./workbook-preflight";
import { ImportError } from "./limits";
// Preflight-only probes: unsafe coordinates must never be passed to ExcelJS allocation.
const archive = (sheet: string) =>
  zipSync({
    "[Content_Types].xml": strToU8("<Types/>"),
    "xl/workbook.xml": strToU8("<workbook/>"),
    "xl/worksheets/sheet1.xml": strToU8(`<worksheet>${sheet}</worksheet>`),
  });
it.each([
  "10001",
  "1000000000",
  "0",
  "-1",
  "1.5",
  "1junk",
  "",
  "9007199254740993",
])(
  "rejects invalid allocation-driving row index %s before library load",
  (index) => {
    expect(() =>
      preflightWorkbook(
        archive(
          `<sheetData><row r="${index}"><c r="A1"><v>1</v></c></row></sheetData>`,
        ),
      ),
    ).toThrow(ImportError);
  },
);
it.each([
  ["1", "1000000000"],
  ["101", "101"],
  ["0", "1"],
  ["2", "1"],
  ["1", "1.5"],
  ["1junk", "2"],
  ["1", ""],
  ["9007199254740993", "9007199254740993"],
])("rejects invalid column range %s:%s before library load", (min, max) => {
  expect(() =>
    preflightWorkbook(
      archive(
        `<cols><col min="${min}" max="${max}" width="10"/></cols><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData>`,
      ),
    ),
  ).toThrow(ImportError);
});
it("rejects row/cell mismatch and cells outside a row before allocation", () => {
  for (const content of [
    '<row r="2"><c r="A1"><v>1</v></c></row>',
    '<c r="A1"><v>1</v></c>',
  ])
    expect(() =>
      preflightWorkbook(archive(`<sheetData>${content}</sheetData>`)),
    ).toThrow(ImportError);
});
it("counts row and column metadata toward bounded sheet dimensions, while accepting valid sparse metadata", () => {
  expect(() =>
    preflightWorkbook(
      archive(
        '<cols><col min="1" max="100"/></cols><sheetData><row r="1001"/></sheetData>',
      ),
    ),
  ).toThrow(/100,000/);
  expect(() =>
    preflightWorkbook(
      archive(
        '<cols><col min="1" max="100"/></cols><sheetData><row r="1000"><c r="CV1000"><v>1</v></c></row></sheetData>',
      ),
    ),
  ).not.toThrow();
});
