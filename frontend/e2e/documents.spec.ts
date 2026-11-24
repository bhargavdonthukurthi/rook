import { test, expect } from "@playwright/test";
import { chooseOption } from "./fixtures/select";
import AxeBuilder from "@axe-core/playwright";
import { writeFile } from "node:fs/promises";
test("built authoring grid, real import, issue/PDF partial retry, payment and tenant clearing", async ({
  page,
  request,
}, info) => {
  test.setTimeout(75000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("https://assets.fixture/logo.gif", async (route) => {
    expect(route.request().headers().authorization).toBeUndefined();
    await route.fulfill({
      contentType: "image/gif",
      body: Buffer.from(
        "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
        "base64",
      ),
    });
  });
  await page.goto("/login");
  await page.getByLabel("Email or username").fill("owner");
  await page.getByLabel(/^Password/).fill("password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("button", { name: "Open Alpha" }).click();
  await page.goto("/org/21/invoices/new?clientId=4");
  await expect(page.getByLabel(/^Client name/)).toHaveValue("Legal Client");
  await page
    .getByRole("button", { name: "Multi-Column BOQ", exact: true })
    .click();
  const grid = page.getByRole("region", { name: "Table 1", exact: true });
  await grid.getByLabel("Row 1 Item description").fill("Build");
  await grid.getByLabel("Row 1 Quantity").fill("2");
  await grid.getByLabel("Row 1 Rate").fill("3");
  await grid.getByLabel("Row 1 Quantity").press("Enter");
  await expect(grid.getByLabel("Row 2 Quantity")).toBeFocused();
  await grid.getByLabel("Row 2 Item description").fill("More");
  await grid.getByLabel("Row 2 Item description").press("Shift+Enter");
  await grid.getByLabel("Row 2 Item description").press("M");
  await grid
    .getByRole("slider", { name: "Resize column 1" })
    .press("ArrowRight");
  await grid.getByRole("button", { name: "Import Excel", exact: true }).click();
  await page.getByLabel("Spreadsheet file").setInputFiles({
    name: "items.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("Item,Amount\nImported,2.123\nSecond,3.001"),
  });
  await expect(page.getByText("3 rows available.")).toBeVisible();
  await page.getByRole("button", { name: "Import selected sheet" }).click();
  await expect(grid.getByLabel("Row 1 Item")).toHaveValue("Imported");
  await page.getByRole("button", { name: "Add another table" }).click();
  await expect(
    page.getByRole("region", { name: "Table 2", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Remove table 2", exact: true })
    .click();
  expect(
    (await (await request.get("http://127.0.0.1:4183/testing/counts")).json())
      .writes,
  ).toBe(0);
  // The save strip repeats the primary action once the command bar scrolls away; the bar's copy is first.
  await page
    .getByRole("button", { name: "Save & issue", exact: true })
    .first()
    .click();
  await page
    .getByRole("button", { name: "Confirm issue", exact: true })
    .click();
  await expect(
    page.getByText(/PDF creation or upload did not finish/),
  ).toBeVisible();
  const before = await (
    await request.get("http://127.0.0.1:4183/testing/counts")
  ).json();
  await page
    .getByRole("button", { name: "Retry PDF creation and upload", exact: true })
    .click();
  await expect(
    page.getByText("Document saved.", { exact: true }),
  ).toBeVisible();
  const after = await (
    await request.get("http://127.0.0.1:4183/testing/counts")
  ).json();
  expect(after.writes).toBe(before.writes);
  expect(after.statuses).toBe(before.statuses);
  expect(after.pdfAttempts).toBe(before.pdfAttempts + 1);
  await page.getByRole("button", { name: "Preview PDF", exact: true }).click();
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
  await writeFile(info.outputPath("invoice.pdf"), new Uint8Array(bytes));
  await page.getByRole("button", { name: "Close dialog" }).click();
  await page.screenshot({
    path: info.outputPath("document-editor.png"),
    fullPage: true,
  });
  const audit = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(audit.violations).toEqual([]);
  await page.goto("/org/21/invoices/8");
  // Status moves are header actions: "Submit for approval" is the primary one and the other
  // server-allowed moves (here "Issue invoice") sit in the record's overflow menu.
  await page
    .getByRole("button", { name: "Actions for INV8", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "Issue invoice", exact: true })
    .click();
  await page.getByRole("button", { name: "Confirm status change" }).click();
  await page
    .getByRole("button", { name: "Record payment", exact: true })
    .click();
  await page.getByLabel(/^Payment amount/).fill("1.2345");
  await chooseOption(
    page.getByLabel("Payment method", { exact: true }),
    "Cash",
  );
  await page.getByRole("button", { name: "Save payment" }).click();
  // The payment history is a related list on the Related tab; each row has a kebab menu.
  await page.getByRole("tab", { name: /^Related/ }).click();
  await expect(page.getByText("Cash", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /^Actions for .* payment/ }).click();
  await page
    .getByRole("menuitem", { name: "Remove payment", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Confirm removal", exact: true })
    .click();
  await expect(page.getByText("Cash", { exact: true })).toHaveCount(0);
  await page.goto("/org/22/invoices");
  await expect(
    page.getByText("This page is unavailable in your workspace."),
  ).toBeVisible();
  expect(await page.getByText("Legal Client", { exact: true }).count()).toBe(0);
  expect(errors).toEqual([]);
});

test("built member quote submission uses only authorized save and denied stored PDF remains explicit", async ({
  page,
  request,
}) => {
  await page.goto("/login");
  await page.getByLabel("Email or username").fill("member");
  await page.getByLabel(/^Password/).fill("password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("button", { name: "Open Alpha" }).click();
  await page.goto("/org/21/quotes/new");
  await page
    .getByRole("combobox", { name: "Saved client", exact: true })
    .click();
  await page.getByRole("option", { name: /^Legal Client/ }).click();
  await expect(page.getByLabel(/^Client name/)).toHaveValue("Legal Client");
  // The notes section region is aria-label="Customer notes", so match the field label exactly.
  await page.getByLabel("Notes", { exact: true }).fill("Member work");
  // The save strip repeats the primary action once the command bar scrolls away; the bar's copy is first.
  await page
    .getByRole("button", { name: "Submit for approval", exact: true })
    .first()
    .click();
  await page
    .getByRole("button", { name: "Confirm submission", exact: true })
    .click();
  await expect(
    page.getByText("Document saved.", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Pending approval", { exact: true }),
  ).toBeVisible();
  const counts = await (
    await request.get("http://127.0.0.1:4183/testing/counts")
  ).json();
  expect(counts).toMatchObject({ writes: 1, statuses: 0, pdfAttempts: 0 });
  await expect(page.getByLabel("Document status")).toHaveCount(0);
  await page.goto("/org/21/quotes/9");
  await page.getByRole("button", { name: "View PDF", exact: true }).click();
  await expect(
    page.getByText("You do not have permission to perform this action.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("dialog", { name: "Document PDF preview" }),
  ).toHaveCount(0);
});
