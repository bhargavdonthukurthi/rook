import { test, expect } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
for (const script of ["Latin", "Arabic"])
  test(`actual client route exports ${script} statement with native fonts and disposes shaping resources`, async ({
    page,
  }, info) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    // Local fixture records only; production statement spec/font/shaper/renderer run unchanged.
    if (script === "Arabic")
      await page.route("**/api/v1/organizations/21/clients", async (route) => {
        const response = await route.fetch();
        const clients = await response.json();
        await route.fulfill({
          response,
          json: clients.map((c: Record<string, unknown>) => ({
            ...c,
            name: "شركة النور",
            address: "الرياض، شارع الملك",
            phone: "هاتف ١٢٣",
            meta_json: { display_name: "Arabic Client" },
          })),
        });
      });
    await page.goto("/login");
    await page.getByLabel("Email or username").fill("owner");
    await page.getByLabel(/^Password/).fill("password");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.getByRole("button", { name: "Open Alpha Workspace" }).click();
    await page.goto("/org/21/clients/4");
    const fontCount = await page.evaluate(() => document.fonts.size);
    await page
      .getByRole("button", { name: "View Statement of Account PDF" })
      .click();
    await expect(page.getByTitle("Statement of Account PDF")).toBeVisible();
    const url = await page
      .getByTitle("Statement of Account PDF")
      .getAttribute("src");
    const bytes = await page.evaluate(
      async (src) =>
        Array.from(new Uint8Array(await (await fetch(src!)).arrayBuffer())),
      url,
    );
    expect(bytes.slice(0, 4)).toEqual([37, 80, 68, 70]);
    const path = info.outputPath(`statement-${script.toLowerCase()}.pdf`);
    await writeFile(path, new Uint8Array(bytes));
    const text = execFileSync("pdftotext", [path, "-"], { encoding: "utf8" });
    expect(text).toContain("STATEMENT OF ACCOUNT");
    expect(text).toContain("SUMMARY BY CURRENCY");
    expect(text).toContain("INV-6");
    if (script === "Latin") expect(text).toContain("Legal Client");
    else {
      expect(text).not.toContain("شركة");
      expect(
        execFileSync("pdfimages", ["-list", path], { encoding: "utf8" }),
      ).toMatch(/image/);
    }
    await writeFile(info.outputPath("extracted-text.txt"), text);
    execFileSync("pdftoppm", [
      "-f",
      "1",
      "-singlefile",
      "-scale-to",
      "1200",
      "-png",
      path,
      info.outputPath("statement"),
    ]);
    expect(await page.evaluate(() => document.fonts.size)).toBe(fontCount);
    await page.getByRole("button", { name: "Close dialog" }).click();
    expect(
      await page.evaluate(async (src) => {
        try {
          await fetch(src!);
          return false;
        } catch {
          return true;
        }
      }, url),
    ).toBe(true);
    expect(errors).toEqual([]);
  });
