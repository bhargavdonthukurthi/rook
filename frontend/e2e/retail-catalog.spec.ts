import { test, expect } from "@playwright/test";
import {
  amount,
  navLink,
  signIn,
  watchPageErrors,
} from "./fixtures/retail";

// Corner Mart (INR) from e2e/retail-server.mjs. The Wholesale price list (id 1) prices Basmati rice 5 kg (item 1) at
// 1,170.00 against a base price of 1,300.00; Shampoo sachet (item 22) is not stock tracked yet.

test("adds a price book item: category dropdown, Generate SKU and the unit dropdown", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const errors = watchPageErrors(page);
  await signIn(page, request);
  await navLink(page, "Price book").click();
  await expect(
    page.getByRole("heading", { name: "Price book", level: 1 }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Add item", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Add item" });
  await dialog.getByLabel(/^Name/).fill("Fresh milk 500 ml");

  // Category: type to narrow the starter list, pick the match. Generate then asks for the next SKU of that category.
  const category = dialog.getByRole("combobox", { name: "Category" });
  await category.click();
  await category.pressSequentially("Dai");
  await expect(page.getByRole("option", { name: "Dairy" })).toBeVisible();
  await page.getByRole("option", { name: "Dairy" }).click();
  await expect(category).toHaveValue("Dairy");
  await dialog.getByRole("button", { name: "Generate", exact: true }).click();
  await expect(dialog.getByLabel("SKU", { exact: true })).toHaveValue("DAI-0001");

  // Unit: a dropdown of standard units with their short names.
  const unit = dialog.getByRole("combobox", { name: "Unit" });
  await unit.click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.press("Backspace");
  await unit.pressSequentially("litre");
  await page.getByRole("option", { name: /^Litre \(ltr\)/ }).click();
  await expect(unit).toHaveValue("Litre (ltr)");
  await dialog.getByLabel(/^Price/).fill("28");

  const posted = page.waitForRequest(
    (r) => r.method() === "POST" && r.url().endsWith("/organizations/21/items"),
  );
  await dialog.getByRole("button", { name: "Save item", exact: true }).click();
  expect((await posted).postDataJSON()).toMatchObject({
    name: "Fresh milk 500 ml",
    sku: "DAI-0001",
    unit: "ltr",
    category: "Dairy",
    price_minor: 2800,
    track_stock: false,
  });
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("Item added.")).toBeVisible();

  // The new item is on the list (found by search: it is the 26th item, past the first page).
  await page.getByRole("searchbox").fill("Fresh milk");
  const row = page.getByRole("row").filter({ hasText: "Fresh milk 500 ml" });
  await expect(row).toContainText("DAI-0001");
  await expect(row).toContainText("Dairy");
  await expect(row).toContainText(amount("28.00"));
  expect(errors).toEqual([]);
});

test("edits a price in a price list and saves the change", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const errors = watchPageErrors(page);
  await signIn(page, request);
  await navLink(page, "Price book").click();
  await page
    .getByRole("navigation", { name: "Price book views" })
    .getByRole("link", { name: "Price lists", exact: true })
    .click();
  await expect(page).toHaveURL(/\/price_book\/price-lists$/);
  await page.getByRole("link", { name: "Wholesale", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Wholesale", level: 1 }),
  ).toBeVisible();

  const price = page.getByLabel("Price in this list for Basmati rice 5 kg");
  await expect(price).toHaveValue(amount("1,170.00"));
  await price.click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.press("Backspace");
  await price.pressSequentially("1150");
  await expect(page.getByText("Changed", { exact: true })).toBeVisible();
  const bar = page.getByRole("region", { name: "Unsaved price changes" });
  await expect(bar).toContainText("1 change");

  const put = page.waitForRequest(
    (r) => r.method() === "PUT" && /\/price-lists\/1\/items$/.test(r.url()),
  );
  await bar.getByRole("button", { name: "Save changes", exact: true }).click();
  expect((await put).postDataJSON()).toEqual({
    rows: [{ item_id: 1, price_minor: 115000 }],
    dry_run: false,
  });
  await expect(page.getByText("1 price saved.")).toBeVisible();
  await expect(bar).toHaveCount(0);

  // The fixture server keeps the saved price while it runs: a reload shows it.
  await page.reload();
  await expect(
    page.getByLabel("Price in this list for Basmati rice 5 kg"),
  ).toHaveValue(amount("1,150.00"));
  expect(errors).toEqual([]);
});

test("adds stock for an item that is not tracked yet, choosing the item and a reason by label", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const errors = watchPageErrors(page);
  await signIn(page, request);
  await navLink(page, "Inventory").click();
  await expect(
    page.getByRole("heading", { name: "Inventory", level: 1 }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Add stock", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Add stock" });

  const item = dialog.getByRole("combobox", { name: /^Item/ });
  await item.click();
  await item.pressSequentially("Shampoo");
  await page.getByRole("option", { name: /^Shampoo sachet/ }).click();
  await expect(
    dialog.getByText(
      "Shampoo sachet is not tracked yet. Adding stock will start tracking it.",
    ),
  ).toBeVisible();

  // Reasons are plain sentences, not codes; an untracked item starts with its opening stock.
  const reason = dialog.getByRole("combobox", { name: /^Reason/ });
  await expect(reason).toHaveValue("Opening stock (what you already have)");
  await reason.click();
  await expect(page.getByRole("option")).toHaveText([
    "Opening stock (what you already have)",
    "Purchase / received from supplier",
    "Adjustment (count correction)",
    "Customer return",
  ]);
  await page
    .getByRole("option", { name: "Purchase / received from supplier" })
    .click();
  await expect(reason).toHaveValue("Purchase / received from supplier");
  await dialog.getByLabel(/^Quantity/).fill("12");
  await expect(dialog.getByText("On hand after this change: 12 each")).toBeVisible();

  const tracking = page.waitForRequest(
    (r) => r.method() === "PUT" && /\/organizations\/21\/items\/22$/.test(r.url()),
  );
  const movement = page.waitForRequest(
    (r) => r.method() === "POST" && r.url().endsWith("/stock-movements"),
  );
  await dialog.getByRole("button", { name: "Record movement", exact: true }).click();
  // Choosing an untracked item switches tracking on first, then records the movement.
  expect((await tracking).postDataJSON()).toMatchObject({
    name: "Shampoo sachet",
    track_stock: true,
  });
  expect((await movement).postDataJSON()).toMatchObject({
    item_id: 22,
    quantity_milli: 12000,
    reason: "purchase",
  });
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("Stock updated.")).toBeVisible();
  expect(errors).toEqual([]);
});

test("every dropdown is searchable: typing narrows the list and a pick applies", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const errors = watchPageErrors(page);
  await signIn(page, request);
  await navLink(page, "Customer accounts").click();

  // A filter dropdown on a list page: open shows every choice, typing keeps the matches.
  const show = page.getByRole("combobox", { name: "Show" });
  await show.click();
  await expect(page.getByRole("option")).toHaveText([
    "All customers",
    "Owing money",
    "Overdue",
  ]);
  await show.pressSequentially("over");
  await expect(page.getByRole("option")).toHaveText(["Overdue"]);
  await page.getByRole("option", { name: "Overdue" }).click();
  await expect(show).toHaveValue("Overdue");
  await expect(page).toHaveURL(/show=overdue/);
  // Five of the twelve customers are past their due date.
  await expect(page.getByText("5 customers", { exact: true })).toBeVisible();

  // Text with no match says so instead of leaving an empty box.
  await show.click();
  await show.pressSequentially("zzz");
  await expect(page.locator(".combobox-empty", { hasText: "No matches" })).toBeVisible();
  await page.keyboard.press("Escape");

  // The same on Payments received, where the choices are payment methods.
  await navLink(page, "Payments Received").click();
  const method = page.getByRole("combobox", { name: "Method" });
  await method.click();
  await method.pressSequentially("UP");
  await page.getByRole("option", { name: "UPI" }).click();
  await expect(method).toHaveValue("UPI");
  await expect(page).toHaveURL(/method=UPI/);
  expect(errors).toEqual([]);
});
