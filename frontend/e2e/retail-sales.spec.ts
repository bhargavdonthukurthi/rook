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
  await expect(page.getByRole("region", { name: "S-000009 summary" })).toContainText(amount("1,280.00"));
  expect(errors).toEqual([]);
});

// 375 px wide: nothing may scroll sideways, in the sale dialog (long customer name, line cards) or on the sales page.
test.describe("on a 375 px screen", () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test("the full-screen POS page and the sales page do not scroll sideways", async ({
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

    // The full-screen POS page with the longest customer name, UOMs (1250 gms / 0.250 kg), and stacked mobile layout.
    await page.getByRole("link", { name: "New sale", exact: true }).click();
    await expect(page).toHaveURL(/\/org\/21\/sales\/new$/);
    const pos = page.locator(".pos-page");
    await expect(pos).toBeVisible();
    const customer = pos.getByRole("combobox", { name: "Customer" });
    await customer.click();
    await customer.pressSequentially("Lakshmi");
    await page
      .getByRole("option", { name: /^Lakshmi Narayanan Textiles and General/ })
      .click();
    await expect(customer).toHaveValue(/^Lakshmi Narayanan Textiles/);
    const item1 = pos.getByRole("combobox", { name: "Item 1 description" });
    await item1.click();
    await item1.pressSequentially("Basmati");
    await page.getByRole("option", { name: /Basmati rice 5 kg/ }).click();
    await pos.getByRole("button", { name: "Add item", exact: true }).click();
    await pos.getByLabel("Item 2 description").fill("Loose spice");
    await pos.getByLabel("Item 2 quantity").fill("1250");
    await pos.getByRole("combobox", { name: "Item 2 unit" }).click();
    await page.getByRole("option", { name: "gms", exact: true }).click();
    await pos.getByLabel("Item 2 unit price").fill("45");
    await pos.getByRole("button", { name: "Add item", exact: true }).click();
    await pos.getByLabel("Item 3 description").fill("Sugar loose");
    await pos.getByLabel("Item 3 quantity").fill("0.250");
    await pos.getByRole("combobox", { name: "Item 3 unit" }).click();
    await page.getByRole("option", { name: "kg", exact: true }).click();
    await pos.getByLabel("Item 3 unit price").fill("44");
    await pos.getByLabel(/^Paid now/).fill("1000");
    await expect(pos.getByLabel("Sale summary")).toBeVisible();
    await expectNoHorizontalScroll(page);

    const inner = await pos.evaluate((el) => ({
      scroll: el.scrollWidth,
      client: el.clientWidth,
    }));
    expect(inner.scroll).toBeLessThanOrEqual(inner.client);

    // Desktop viewport keeps checkout pinned in view without page horizontal scroll.
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(
      pos.getByRole("region", { name: "Payment and totals" }),
    ).toBeInViewport();
    await expect(
      pos.getByRole("button", { name: /Save & Receipt/ }),
    ).toBeInViewport();
    await expect(
      pos.getByRole("button", { name: "Save & New" }),
    ).toBeInViewport();
    await expectNoHorizontalScroll(page);
    expect(errors).toEqual([]);
  });
});

for (const viewport of [
  { width: 1366, height: 768 },
  { width: 1280, height: 720 },
]) {
  test(`POS layout stays pinned, readable, and accurate at ${viewport.width}x${viewport.height}`, async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    const errors = watchPageErrors(page);
    await page.setViewportSize(viewport);
    await signIn(page, request);

    // Override OIL-S1 / negative item lookup to verify zero and negative stock rendering.
    await page.route("**/api/v1/organizations/*/items**", async (route) => {
      const response = await route.fetch();
      const payload = (await response.json()) as {
        data?: Array<Record<string, unknown>>;
      };
      if (Array.isArray(payload.data)) {
        payload.data = payload.data.map((item) =>
          item.sku === "OIL-G5"
            ? { ...item, stock_on_hand_milli: -2000 }
            : item,
        );
      }
      await route.fulfill({ response, json: payload });
    });

    await page.goto("/org/21/sales/new");
    const pos = page.locator(".pos-page");
    await expect(pos).toBeVisible();
    await expect(pos.getByRole("heading", { name: "Checkout" })).toHaveCount(0);

    // Empty/ad-hoc row: Code placeholder, Qty width, and Unit width are all readable and non-overlapping.
    const codeInput = pos.getByRole("combobox", { name: "Item 1 code" });
    await expect(codeInput).toHaveAttribute("placeholder", "Code");
    const codeBox = await codeInput.boundingBox();
    expect(codeBox).not.toBeNull();
    expect(codeBox!.width).toBeGreaterThanOrEqual(72);

    const qtyInput = pos.getByLabel("Item 1 quantity");
    const unitSelect = pos.getByRole("combobox", { name: "Item 1 unit" });
    const qtyBox = await qtyInput.boundingBox();
    const unitBox = await unitSelect.boundingBox();
    expect(qtyBox).not.toBeNull();
    expect(unitBox).not.toBeNull();
    expect(qtyBox!.width).toBeGreaterThanOrEqual(56);
    expect(unitBox!.width).toBeGreaterThanOrEqual(60);
    expect(qtyBox!.x + qtyBox!.width).toBeLessThanOrEqual(unitBox!.x + 1);
    expect(Math.abs(qtyBox!.y - unitBox!.y)).toBeLessThanOrEqual(4);

    // Payment mode buttons sit cleanly on one row.
    const cashBtn = pos.getByRole("button", { name: "Cash", exact: true });
    const upiBtn = pos.getByRole("button", { name: "UPI / QR", exact: true });
    const creditBtn = pos.getByRole("button", { name: "Credit", exact: true });
    const cashBox = await cashBtn.boundingBox();
    const upiBox = await upiBtn.boundingBox();
    const creditBox = await creditBtn.boundingBox();
    expect(cashBox).not.toBeNull();
    expect(upiBox).not.toBeNull();
    expect(creditBox).not.toBeNull();
    expect(Math.abs(cashBox!.y - upiBox!.y)).toBeLessThanOrEqual(2);
    expect(Math.abs(cashBox!.y - creditBox!.y)).toBeLessThanOrEqual(2);

    // Zero stock (OIL-S1) and negative stock (OIL-G5) render exact formatted stock warnings.
    await codeInput.fill("OIL-S1");
    await codeInput.press("Enter");
    const zeroWarn = pos.getByText("0 in stock");
    await expect(zeroWarn).toBeVisible();
    await expect(zeroWarn).toHaveAttribute("data-warning", "true");

    await pos.getByRole("button", { name: "Add item", exact: true }).click();
    const code2 = pos.getByRole("combobox", { name: "Item 2 code" });
    await code2.fill("OIL-G5");
    await code2.press("Enter");
    const negWarn = pos.getByText("-2 in stock");
    await expect(negWarn).toBeVisible();
    await expect(negWarn).toHaveAttribute("data-warning", "true");

    // Credit + Due date expanded (+ discount box): Save & Receipt and Save & New remain pinned inside viewport.
    await creditBtn.click();
    await expect(pos.getByLabel("Due date", { exact: true })).toBeVisible();
    await pos.getByRole("button", { name: "+ Add discount", exact: true }).click();
    await expect(pos.getByLabel("Discount %", { exact: true })).toBeVisible();

    const totalCardBox = await pos.locator(".pos-total-card").boundingBox();
    const actionsBox = await pos.locator(".pos-checkout-actions").boundingBox();
    const saveReceiptBox = await pos
      .getByRole("button", { name: /Save & Receipt/ })
      .boundingBox();
    const saveNewBox = await pos
      .getByRole("button", { name: "Save & New" })
      .boundingBox();
    expect(totalCardBox).not.toBeNull();
    expect(actionsBox).not.toBeNull();
    expect(saveReceiptBox).not.toBeNull();
    expect(saveNewBox).not.toBeNull();
    expect(totalCardBox!.y).toBeGreaterThanOrEqual(0);
    expect(actionsBox!.y).toBeGreaterThan(totalCardBox!.y + totalCardBox!.height);
    expect(saveReceiptBox!.y + saveReceiptBox!.height).toBeLessThanOrEqual(
      viewport.height,
    );
    expect(saveNewBox!.y + saveNewBox!.height).toBeLessThanOrEqual(
      viewport.height,
    );
    await expect(
      pos.getByRole("button", { name: /Save & Receipt/ }),
    ).toBeInViewport();
    await expect(pos.getByRole("button", { name: "Save & New" })).toBeInViewport();
    await expectNoHorizontalScroll(page);
    expect(errors).toEqual([]);
  });
}
