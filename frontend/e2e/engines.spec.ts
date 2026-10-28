import { test, expect } from "@playwright/test";
import ExcelJS from "exceljs";
import { mkdir, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
test("built browser worker imports actual XLSX merges/cached amounts, bounds and cancels", async ({
  page,
}) => {
  await page.goto("/e2e/fixtures/engines.html");
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const workbook = new ExcelJS.Workbook(),
    sheet = workbook.addWorksheet("Sheet1");
  sheet.addRow(["Item", "Detail", "Amount"]);
  sheet.addRow(["Scope", "", 10]);
  sheet.addRow(["", "", 20]);
  sheet.mergeCells("A2:B3");
  sheet.getCell("C4").value = { formula: "SUM(C2:C3)", result: 30 };
  await page
    .getByLabel("Spreadsheet")
    .setInputFiles({
      name: "merged.xlsx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      buffer: Buffer.from(await workbook.xlsx.writeBuffer()),
    });
  await expect(page.getByRole("status")).toContainText('"Scope","<<","10"');
  await expect(page.getByRole("status")).toContainText('"^^","<<","20"');
  await expect(page.getByRole("status")).toContainText('"","","30"');
  await page.getByRole("button", { name: "Cancel import" }).click();
  await expect(page.getByRole("status")).toHaveText("AbortError");
  await page
    .getByLabel("Spreadsheet")
    .setInputFiles({
      name: "invalid.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("<<,10"),
    });
  await expect(page.getByRole("status")).toContainText("reserved");
  expect(errors).toEqual([]);
});
test("native browser Arabic shaping hook renders a real PDF and remains explicit raster text", async ({
  page,
}) => {
  await page.goto("/e2e/fixtures/engines.html");
  await page.getByRole("button", { name: "Render Arabic PDF" }).click();
  const link = page.getByRole("link", { name: "Download Arabic PDF" });
  await expect(link).toBeVisible();
  const download = page.waitForEvent("download");
  await link.click();
  const result = await download;
  await mkdir("test-results/engines", { recursive: true });
  const path = "test-results/engines/arabic-native.pdf";
  await result.saveAs(path);
  const text = execFileSync("pdftotext", [path, "-"], { encoding: "utf8" });
  expect(text).toContain("INV-Arabic");
  expect(text).toContain("INVOICE");
  expect(text).not.toContain("شركة");
  execFileSync("pdftoppm", [
    "-f",
    "1",
    "-singlefile",
    "-scale-to",
    "1000",
    "-png",
    path,
    "test-results/engines/arabic-native",
  ]);
  await writeFile("test-results/engines/arabic-native-text.txt", text);
});
