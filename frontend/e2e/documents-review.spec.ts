import { test, expect } from "@playwright/test";
import { writeFile } from "node:fs/promises";
for (const fixture of [
  {
    name: "Arabic-only primary organization name",
    org: "ألفا",
    reference: "INV8",
    file: "arabic-name",
  },
  {
    name: "Arabic-only reference",
    org: "Alpha",
    reference: "فاتورة٨",
    file: "arabic-reference",
  },
]) {
  test(`native document PDF supports ${fixture.name}`, async ({
    page,
  }, info) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/api/v1/organizations/21", async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        json: {
          ...(await response.json()),
          name: fixture.org,
          name_arabic: "",
          logo_url: "",
        },
      });
    });
    await page.goto("/login");
    await page.getByLabel("Email or username").fill("owner");
    await page.getByLabel(/^Password/).fill("password");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.getByRole("button", { name: "Open Alpha" }).click();
    await page.goto("/org/21/invoices/new?clientId=4");
    await expect(page.getByLabel(/^Client name/)).toHaveValue("Legal Client");
    await page.getByLabel("Reference", { exact: true }).fill(fixture.reference);
    await page
      .getByRole("button", { name: "Preview PDF", exact: true })
      .click();
    await expect(
      page.getByRole("dialog", { name: "Document PDF preview" }),
    ).toBeVisible();
    const src = await page.locator("iframe").getAttribute("src");
    const bytes = await page.evaluate(
      async (url) =>
        Array.from(new Uint8Array(await (await fetch(url!)).arrayBuffer())),
      src,
    );
    expect(bytes.slice(0, 4)).toEqual([37, 80, 68, 70]);
    await writeFile(
      info.outputPath(`${fixture.file}.pdf`),
      new Uint8Array(bytes),
    );
    expect(errors).toEqual([]);
  });
}
