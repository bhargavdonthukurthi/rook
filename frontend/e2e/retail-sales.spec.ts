import { test, expect } from "@playwright/test";
import {
  amount,
  expectNoHorizontalScroll,
  navLink,
  signIn,
  watchPageErrors,
} from "./fixtures/retail";

// The sales register from e2e/retail-server.mjs: 64 sales over the last 60 days; 19 of them are on credit (nothing paid).
// S-000009 (sale 108) is one of those: three items, 1,280.00, nothing paid yet.

test("sales page: totals tiles, the On credit filter and a sale's detail", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const errors = watchPageErrors(page);
  await signIn(page, request);
  await navLink(page, "Sales").click();
  await expect(
    page.getByRole("heading", { name: "Sales", level: 1 }),
  ).toBeVisible();

  // The four headline tiles for the default range (this month).
  for (const tile of [
    "Sales this month",
    "Today",
    "Paid vs on credit",
    "Margin (estimate)",
  ])
    await expect(page.getByRole("region", { name: tile, exact: true })).toBeVisible();
  await expect(
    page.getByRole("group", { name: "Date range" }).getByRole("button", {
      name: "This month",
    }),
  ).toHaveAttribute("aria-pressed", "true");

  // Filter the register to sales on credit.
  const status = page.getByRole("group", { name: "Status" });
  await expect(status.getByRole("button", { name: "All" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByText("64 sales", { exact: true })).toBeVisible();
  await status.getByRole("button", { name: "On credit" }).click();
  await expect(status.getByRole("button", { name: "On credit" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page).toHaveURL(/status=unpaid/);
  await expect(page.getByText("19 sales", { exact: true })).toBeVisible();

  // Open one: the bill number is a link, the detail lists its items and says nothing was paid.
  await page.getByRole("link", { name: "S-000009", exact: true }).click();
  await expect(page).toHaveURL(/\/org\/21\/sales\/108$/);
  await expect(
    page.getByRole("heading", { name: "S-000009", level: 1 }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Items" })).toBeVisible();
  await expect(page.getByText("Gift wrapping")).toBeVisible();
  await expect(page.getByText("Nothing has been paid on this bill yet.")).toBeVisible();
  await expect(page.getByLabel("Sale totals")).toContainText(amount("1,280.00"));
  expect(errors).toEqual([]);
});

// 375 px wide: nothing may scroll sideways, in the sale dialog (long customer name, line cards) or on the sales page.
test.describe("on a 375 px screen", () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test("the sale dialog and the sales page do not scroll sideways", async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    const errors = watchPageErrors(page);
    await signIn(page, request);
    await page.goto("/org/21/sales");
    await expect(
      page.getByRole("heading", { name: "Sales", level: 1 }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: /^S-0000/ }).first()).toBeVisible();
    await expectNoHorizontalScroll(page);

    // The sale dialog with the longest customer name and two filled item lines.
    await page.getByRole("button", { name: "New sale", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Record sale" });
    await expect(dialog).toBeVisible();
    const customer = dialog.getByRole("combobox", { name: "Customer" });
    await customer.click();
    await customer.pressSequentially("Lakshmi");
    await page
      .getByRole("option", { name: /^Lakshmi Narayanan Textiles and General/ })
      .click();
    await expect(customer).toHaveValue(/^Lakshmi Narayanan Textiles/);
    const item1 = dialog.getByRole("combobox", { name: "Item 1 description" });
    await item1.click();
    await item1.pressSequentially("Basmati");
    await page.getByRole("option", { name: /Basmati rice 5 kg/ }).click();
    await dialog.getByRole("button", { name: "Add item", exact: true }).click();
    await dialog
      .getByRole("combobox", { name: "Item 2 description" })
      .pressSequentially("Toor dal");
    await page.getByRole("option", { name: /Toor dal 1 kg/ }).click();
    await dialog.getByLabel(/^Paid now/).fill("1000");
    await expect(dialog.getByLabel("Sale summary")).toBeVisible();
    await expectNoHorizontalScroll(page);
    // The dialog itself fits its own width too (its content must not push it wider than the screen).
    const box = await dialog.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(375);
    const inner = await dialog.evaluate((el) => ({
      scroll: el.scrollWidth,
      client: el.clientWidth,
    }));
    expect(inner.scroll).toBeLessThanOrEqual(inner.client);
    expect(errors).toEqual([]);
  });
});
