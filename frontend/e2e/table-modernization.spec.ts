import { test, expect, type Page, type Locator } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { writeFile } from "node:fs/promises";

async function bounds(locator: Locator) {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return box!;
}

async function noPageOverflow(page: Page) {
  const layout = await page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth - window.innerWidth,
    outside: Array.from(document.querySelectorAll("main *"))
      .filter(
        (element) =>
          element.getBoundingClientRect().right > window.innerWidth + 1,
      )
      .slice(0, 12)
      .map((element) => ({
        tag: element.tagName,
        class: element.className,
        right: element.getBoundingClientRect().right,
      })),
  }));
  expect(layout.overflow, JSON.stringify(layout.outside)).toBeLessThanOrEqual(
    1,
  );
}

test("wide BOQ fits the document workspace, preserves merges and restores expanded focus", async ({
  page,
}, info) => {
  test.setTimeout(90000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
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
  // The saved-client picker is a combobox that shows the selected client's name, not its id.
  await expect(
    page.getByRole("combobox", { name: "Saved client", exact: true }),
  ).toHaveValue("Legal Client");
  await page
    .getByRole("button", { name: "Multi-Column BOQ", exact: true })
    .click();
  const table = page.getByRole("region", { name: "Table 1", exact: true });
  await table
    .getByRole("button", { name: "Import Excel", exact: true })
    .click();
  await page.getByLabel("Spreadsheet file").setInputFiles({
    name: "bill-of-quantities.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      [
        "Code,Description,Location,Trade,Specification,Unit,Length,Width,Height,Quantity,Rate,Amount",
        "A01,Ground floor concrete,Ground,Civil,C30,m3,10,5,0.2,10,25,250",
        "A01,First floor concrete,First,Civil,C30,m3,12,5,0.2,12,25,300",
        "B02,Formwork,Ground,Civil,Plywood,m2,10,2,1,20,15,300",
      ].join("\n"),
    ),
  });
  await expect(page.getByText("4 rows available.")).toBeVisible();
  await page
    .getByRole("button", { name: "Import selected sheet", exact: true })
    .click();
  await expect(
    table.getByLabel("Column 12 header", { exact: true }),
  ).toHaveValue("Amount");
  await expect(
    table.getByRole("button", { name: "Fit width", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await noPageOverflow(page);
  const tableAudit = await new AxeBuilder({ page })
    .include('[role="region"][aria-label="Table 1"]')
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(tableAudit.violations).toEqual([]);

  const shortcuts = table
    .locator("summary")
    .filter({ hasText: /^Keyboard shortcuts$/ });
  const shortcutsDisclosure = shortcuts.locator("..");
  await expect(shortcutsDisclosure).toHaveJSProperty("open", false);
  const shortcutHelp = table.getByText(/Tab or Enter moves between cells/);
  await expect(shortcutHelp).toBeHidden();
  await shortcuts.focus();
  await shortcuts.press("Enter");
  await expect(shortcutsDisclosure).toHaveJSProperty("open", true);
  await expect(shortcutHelp).toBeVisible();
  await shortcuts.press("Enter");
  await expect(shortcutsDisclosure).toHaveJSProperty("open", false);
  await expect(shortcutHelp).toBeHidden();

  for (const name of [
    "Undo",
    "Redo",
    "Fit width",
    "Fit content",
    "Expand table",
  ]) {
    await expect(
      table.getByRole("button", { name, exact: true }),
    ).toHaveAttribute("title", name);
  }
  expect(
    await page.evaluate(
      () => matchMedia("(prefers-reduced-motion: reduce)").matches,
    ),
  ).toBe(true);
  await expect
    .poll(async () =>
      page.evaluate(
        () =>
          document
            .getAnimations()
            .filter((animation) => animation.playState === "running").length,
      ),
    )
    .toBe(0);

  await page.evaluate(() => window.scrollTo(0, 0));
  const details = await bounds(
    page.getByRole("region", { name: "Document details", exact: true }),
  );
  const grid = await bounds(table);
  const tax = await bounds(
    page.getByRole("heading", { name: "Tax & adjustments", exact: true }),
  );
  expect(details.y + details.height).toBeLessThanOrEqual(grid.y);
  expect(tax.y).toBeGreaterThan(grid.y + grid.height);
  if (info.project.name === "table-desktop") {
    expect(details.height).toBeLessThanOrEqual(300);
    // Payment terms and the Document design row are always visible now, so the table starts
    // lower than the old 550px budget; it must still begin inside the first 1000px viewport.
    expect(grid.y).toBeLessThan(900);
    expect(grid.width).toBeGreaterThan(1000);
    const viewport = table.getByRole("region", {
      name: "Editable document table",
      exact: true,
    });
    expect(
      await viewport.evaluate(
        (element) => element.scrollWidth - element.clientWidth,
      ),
    ).toBeLessThanOrEqual(1);
    // The command bar is static (design standard section 9); once it scrolls away, a compact
    // sticky save strip keeps the total and Save reachable directly under the app header.
    await expect(
      page.getByRole("heading", { name: "New Invoice", exact: true }),
    ).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 500));
    const strip = page.getByRole("region", { name: "Save strip", exact: true });
    await expect(strip).toBeVisible();
    await expect(
      strip.getByRole("button", { name: "Save draft", exact: true }),
    ).toBeVisible();
    const saveStrip = await bounds(strip);
    const appHeader = await bounds(page.getByRole("banner"));
    expect(saveStrip.y).toBeGreaterThanOrEqual(
      appHeader.y + appHeader.height - 2,
    );
    expect(saveStrip.y).toBeLessThan(130);
    await page.evaluate(() => window.scrollTo(0, 0));
  } else {
    expect(
      await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
    ).toBe(true);
    const expandTarget = await bounds(
      table.getByRole("button", { name: "Expand table", exact: true }),
    );
    expect(expandTarget.width).toBeGreaterThanOrEqual(48);
    expect(expandTarget.height).toBeGreaterThanOrEqual(48);
  }

  const heading = table.getByLabel("Column 2 header", { exact: true });
  expect(await heading.evaluate((element) => element.tagName)).toBe("TEXTAREA");
  await heading.fill("Description\nScope of work");
  await expect(heading).toHaveValue("Description\nScope of work");
  const headingBox = await bounds(heading);
  const cellBox = await bounds(heading.locator(".."));
  expect(headingBox.width).toBeGreaterThan(cellBox.width * 0.7);
  expect(headingBox.height).toBeLessThanOrEqual(cellBox.height);
  if (info.project.name === "table-desktop") {
    // The grid starts lower now (see the grid.y budget above), so its header row sits
    // around y=1000; require it to be reachable within the first viewport plus one scroll step.
    expect(headingBox.y + headingBox.height).toBeLessThan(1400);
  } else {
    expect(
      (await bounds(table.getByRole("rowgroup").first())).height,
    ).toBeLessThanOrEqual(180);
  }

  await table
    .getByRole("button", { name: "Column 1 options", exact: true })
    .click();
  await page
    .getByRole("menuitem", {
      name: "Auto merge consecutive equal cells",
      exact: true,
    })
    .click();
  await expect(table.getByLabel("Row 2 Code", { exact: true })).toHaveCount(0);
  await expect(
    table.getByLabel("Row 1 Code", { exact: true }).locator(".."),
  ).toHaveAttribute("rowspan", "2");
  await expect(table.getByLabel("Row 2 Amount", { exact: true })).toHaveValue(
    "300",
  );
  const selectedAudit = await new AxeBuilder({ page })
    .include(
      '[role="region"][aria-label="Table 1"], [role="region"][aria-label="Document totals"]',
    )
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(selectedAudit.violations).toEqual([]);
  await table.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(table.getByLabel("Row 2 Code", { exact: true })).toHaveValue(
    "A01",
  );
  await table.getByRole("button", { name: "Redo", exact: true }).click();
  await expect(table.getByLabel("Row 2 Code", { exact: true })).toHaveCount(0);
  await table
    .getByRole("button", { name: "Column 12 options", exact: true })
    .click();
  await expect(
    page.getByRole("menuitem", {
      name: "Auto merge consecutive equal cells",
      exact: true,
    }),
  ).toHaveAttribute("data-disabled", "");
  await page.keyboard.press("Escape");

  const expand = table.getByRole("button", {
    name: "Expand table",
    exact: true,
  });
  await expand.click();
  await expect(
    page.getByRole("dialog", { name: "Expanded document table", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("dialog", { name: "Expanded document table", exact: true }),
  ).toHaveCount(0);
  await expect(expand).toBeFocused();
  await noPageOverflow(page);

  const saveResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().endsWith("/organizations/21/documents"),
  );
  // The save strip repeats Save draft once the command bar scrolls away; the bar's copy is first.
  await page
    .getByRole("button", { name: "Save draft", exact: true })
    .first()
    .click();
  const response = await saveResponse;
  expect(response.ok()).toBe(true);
  const saved = (await response.json()) as { id: number };
  await expect(
    page.getByText("Document saved.", { exact: true }),
  ).toBeVisible();
  await page.goto(`/org/21/invoices/${saved.id}/edit`);
  await expect(
    table.getByLabel("Column 2 header", { exact: true }),
  ).toHaveValue("Description\nScope of work");
  await expect(
    table.getByLabel("Row 1 Code", { exact: true }).locator(".."),
  ).toHaveAttribute("rowspan", "2");
  await expect(table.getByLabel("Row 2 Amount", { exact: true })).toHaveValue(
    "300",
  );
  // The "PDF appearance & bank details" disclosure is gone: payment terms and the one "Document design" row
  // (template choice, "Manage templates" link) are always visible.
  await expect(page.getByLabel("Payment terms", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("combobox", { name: "Document design", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Manage templates", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Preview PDF", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "Document PDF preview", exact: true }),
  ).toBeVisible();
  const url = await page.locator("iframe").getAttribute("src");
  expect(url).toBeTruthy();
  const bytes = await page.evaluate(
    async (source) =>
      Array.from(new Uint8Array(await (await fetch(source!)).arrayBuffer())),
    url,
  );
  expect(bytes.slice(0, 4)).toEqual([37, 80, 68, 70]);
  await writeFile(info.outputPath("wide-boq.pdf"), new Uint8Array(bytes));
  await info.attach("wide-boq.pdf", {
    path: info.outputPath("wide-boq.pdf"),
    contentType: "application/pdf",
  });
  await page.getByRole("button", { name: "Close dialog", exact: true }).click();
  await noPageOverflow(page);
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    window.scrollTo(0, 0);
  });
  await page.screenshot({ path: info.outputPath("wide-boq-editor-viewport.png") });
  await info.attach("wide-boq-editor-viewport", {
    path: info.outputPath("wide-boq-editor-viewport.png"),
    contentType: "image/png",
  });
  await page.screenshot({
    path: info.outputPath("wide-boq-editor.png"),
    fullPage: true,
  });
  await info.attach("wide-boq-editor", {
    path: info.outputPath("wide-boq-editor.png"),
    contentType: "image/png",
  });
  expect(errors).toEqual([]);
});
