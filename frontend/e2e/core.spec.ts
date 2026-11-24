import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { writeFile } from "node:fs/promises";
import { chooseOrganization } from "./fixtures/org-switcher";
test("built core workflows retain scoped secret lifecycle, mixed-currency PDF, keyboard and responsive access", async ({
  page,
}, testInfo) => {
  test.setTimeout(75000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/login");
  await page.getByLabel("Email or username").fill("owner");
  await page.getByLabel(/^Password/).fill("password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("button", { name: "Open Alpha Workspace" }).click();
  await page.goto("/org/21/clients");
  await expect(page.getByRole("link", { name: "Short Client" })).toBeVisible();
  // Row actions name the row: "Edit <display name>" (RowActions subject).
  await page
    .getByRole("button", { name: "Edit Short Client", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByLabel(/^Address/).fill("First\nSecond");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  // Dirty forms ask "Discard changes?" before closing; confirm and focus returns to the row action.
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await expect(
    page.getByRole("button", { name: "Edit Short Client", exact: true }),
  ).toBeFocused();
  await page.getByRole("link", { name: "Short Client" }).click();
  // The per-currency ledger lives on the Statement tab (Details / Related / Statement).
  await page.getByRole("tab", { name: "Statement" }).click();
  await expect(page.getByRole("region", { name: "USD summary" })).toContainText(
    "$20.00",
  );
  await expect(page.getByRole("region", { name: "JPY summary" })).toBeVisible();
  await page
    .getByRole("button", { name: "View Statement of Account PDF" })
    .click();
  await expect(page.getByRole("dialog")).toBeVisible();
  const src = await page.locator("iframe").getAttribute("src");
  expect(src).toMatch(/^blob:/);
  const bytes = await page.evaluate(
    async (url) =>
      Array.from(new Uint8Array(await (await fetch(url!)).arrayBuffer())),
    src,
  );
  expect(bytes.slice(0, 4)).toEqual([37, 80, 68, 70]);
  await writeFile(
    testInfo.outputPath("client-statement.pdf"),
    new Uint8Array(bytes),
  );
  await page.getByRole("button", { name: "Close dialog" }).click();
  // Expenses are a tab of the project record; the row's inline Edit names the expense.
  await page.goto("/org/21/projects/5?tab=expenses");
  await expect(
    page.getByRole("heading", { name: "Site", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Edit Workers" }).click();
  const dialogAudit = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(dialogAudit.violations).toEqual([]);
  await page.getByRole("button", { name: "Close dialog" }).click();
  await expect(
    page.getByRole("button", { name: "Edit Workers" }),
  ).toBeFocused();
  await page.goto("/org/21/settings/api");
  await page.getByRole("button", { name: "Create key", exact: true }).click();
  await page.getByLabel(/^Name/).fill("Browser key");
  await page.getByLabel("clients:read").check();
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByText("show-once-browser-secret")).toBeVisible();
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(
    "show-once-browser-secret",
  );
  await page.getByRole("button", { name: "I've saved it" }).click();
  await expect(page.getByText("show-once-browser-secret")).toHaveCount(0);
  await page.goto("/org/21/settings/general");
  await expect(page.getByLabel("Bank value 1")).toHaveAttribute(
    "type",
    "password",
  );
  const audit = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(audit.violations).toEqual([]);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("core-settings.png"),
    fullPage: true,
    animations: "disabled",
  });
  await chooseOrganization(page, "Beta Workspace");
  await page.goto("/org/22/projects/5");
  await expect(
    page.getByRole("heading", { name: "Site", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Edit project", exact: true }),
  ).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("native browser upload keeps branding draft and reads exact stored capability without auth headers", async ({
  page,
}) => {
  const assetHeaders: Record<string, string>[] = [];
  await page.route("https://storage.test/current/logo.png", async (route) => {
    assetHeaders.push(route.request().headers());
    await route.fulfill({
      contentType: "image/png",
      body: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aSucAAAAASUVORK5CYII=",
        "base64",
      ),
    });
  });
  await page.goto("/login");
  await page.getByLabel("Email or username").fill("owner");
  await page.getByLabel(/^Password/).fill("password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("button", { name: "Open Alpha Workspace" }).click();
  await page.goto("/org/21/settings/branding");
  await page.getByLabel("Company name (Arabic)").fill("Unsaved brand name");
  await page.getByLabel("Upload logo").setInputFiles({
    name: "logo.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aSucAAAAASUVORK5CYII=",
      "base64",
    ),
  });
  await expect(page.getByText("Uploaded.", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Company name (Arabic)")).toHaveValue(
    "Unsaved brand name",
  );
  await expect(page.getByRole("img", { name: "logo preview" })).toBeVisible();
  expect(assetHeaders.length).toBeGreaterThan(0);
  for (const headers of assetHeaders) {
    expect(headers.authorization).toBeUndefined();
    expect(headers.cookie).toBeUndefined();
  }
});
