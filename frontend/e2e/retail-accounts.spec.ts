import { test, expect } from "@playwright/test";
import { chooseOption } from "./fixtures/select";
import {
  amount,
  navLink,
  signIn,
  summaryRow,
  watchPageErrors,
} from "./fixtures/retail";

// Corner Mart (INR) from e2e/retail-server.mjs: customer 1 is Ravi Kumar, customer 7 Deepak Singh; item 1 is Basmati rice
// 5 kg at 1,300.00 and item 3 is Toor dal 1 kg at 165.00.

test("records a part-paid sale with the keyboard and the payment lists under Payments received", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const errors = watchPageErrors(page);
  await signIn(page, request);
  await navLink(page, "Customer accounts").click();
  await expect(
    page.getByRole("heading", { name: "Customer accounts", level: 1 }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Record sale", exact: true }).click();
  await expect(page).toHaveURL(/\/org\/21\/sales\/new/);
  await expect(page.getByRole("heading", { name: "New sale" })).toBeAttached();

  const pos = page.locator(".pos-page");
  // Customer: type to search, wait for the server's answer, Enter picks the only match.
  const customer = pos.getByRole("combobox", { name: "Customer" });
  await customer.click();
  await customer.pressSequentially("Ravi");
  await expect(page.getByRole("option")).toHaveCount(1);
  await expect(page.getByRole("option", { name: /^Ravi Kumar/ })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(customer).toHaveValue("Ravi Kumar");

  // Line 1: type, Enter picks the item and moves to its quantity; typing replaces the selected 1.
  const item1 = pos.getByRole("combobox", { name: "Item 1 description" });
  await item1.click();
  await item1.pressSequentially("Basmati");
  await expect(
    page.getByRole("option", { name: /Basmati rice 5 kg/ }),
  ).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(item1).toHaveValue("Basmati rice 5 kg");
  await expect(pos.getByLabel("Item 1 unit price")).toHaveValue(
    amount("1,300.00"),
  );
  await expect(pos.getByLabel("Item 1 quantity")).toBeFocused();
  await page.keyboard.type("2");
  // Enter on a complete line adds the second line and focuses its Code field; exact SKU picks Toor dal.
  await page.keyboard.press("Enter");
  const code2 = pos.getByLabel("Item 2 code");
  await expect(code2).toBeFocused();
  await page.keyboard.type("DAL-T1");
  await page.keyboard.press("Enter");
  const item2 = pos.getByRole("combobox", { name: "Item 2 description" });
  await expect(item2).toHaveValue("Toor dal 1 kg");
  await expect(pos.getByLabel("Item 2 quantity")).toBeFocused();
  await page.keyboard.type("3");
  await expect(pos.getByLabel("Item 1 amount")).toHaveText(amount("2,600.00"));
  await expect(pos.getByLabel("Item 2 amount")).toHaveText(amount("495.00"));

  // A part payment: 1,000.00 of 3,095.00 now, the rest stays owing.
  await pos.getByLabel(/^Paid now/).fill("1000");
  const method = pos.getByRole("combobox", { name: "Payment method" });
  await expect(method).toHaveValue("Cash");
  await chooseOption(method, "Card");
  await expect(method).toHaveValue("Card");
  const summary = pos.getByLabel("Sale summary");
  await expect(summaryRow(summary, "Total Payable")).toContainText(amount("3,095.00"));
  await expect(pos.getByLabel(/^Paid now/)).toHaveValue(amount("1,000.00"));
  const balance = summaryRow(summary, "Balance due");
  await expect(balance).toContainText(amount("2,095.00"));
  await expect(balance).toHaveAttribute("data-owing", "");

  const posted = page.waitForRequest(
    (r) => r.method() === "POST" && /\/customer-accounts\/1\/sales$/.test(r.url()),
  );
  await pos.getByRole("button", { name: "Save & New", exact: true }).click();
  expect((await posted).postDataJSON()).toMatchObject({
    lines: [
      { description: "Basmati rice 5 kg", quantity: 2, unit_price_minor: 130000, item_id: 1, sku: "RICE-5", unit: "bag" },
      { description: "Toor dal 1 kg", quantity: 3, unit_price_minor: 16500, item_id: 3, sku: "DAL-T1", unit: "kg" },
    ],
    paid_now_minor: 100000,
    method: "card",
  });
  await expect(page.getByText("Cash sale recorded.")).toBeVisible();
  await expect(customer).toHaveValue("");
  await expect(item1).toHaveValue("");

  // The cash part of the sale is money received: it is listed under Payments received as a customer account payment.
  await navLink(page, "Payments Received").click();
  const row = page
    .getByRole("row")
    .filter({ hasText: "Ravi Kumar" })
    .filter({ hasText: "Card" });
  await expect(row).toContainText("Customer account");
  await expect(row).toContainText(amount("1,000.00"));
  expect(errors).toEqual([]);
});

test("a payment recorded on a customer's statement is listed under Payments received as a customer account payment", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const errors = watchPageErrors(page);
  await signIn(page, request);
  await navLink(page, "Customer accounts").click();
  await page
    .getByRole("link", { name: "Deepak Singh", exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("heading", { name: "Deepak Singh", level: 1 }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Record payment", exact: true }).click();
  const dialog = page.getByRole("dialog", {
    name: "Record payment from Deepak Singh",
  });
  await dialog.getByLabel(/^Amount received/).fill("500");
  await chooseOption(dialog.getByRole("combobox", { name: "Payment method" }), "UPI");
  const posted = page.waitForRequest(
    (r) => r.method() === "POST" && /\/customer-accounts\/7\/payments$/.test(r.url()),
  );
  await dialog.getByRole("button", { name: "Save payment", exact: true }).click();
  expect((await posted).postDataJSON()).toMatchObject({
    amount_minor: 50000,
    method: "upi",
  });
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("Payment recorded.")).toBeVisible();

  await navLink(page, "Payments Received").click();
  const source = page.getByRole("group", { name: "Payment source" });
  await source.getByRole("button", { name: "Customer accounts" }).click();
  await expect(
    source.getByRole("button", { name: "Customer accounts" }),
  ).toHaveAttribute("aria-pressed", "true");
  // The new payment (UPI, 500.00) next to Deepak Singh's earlier cash payment.
  const row = page
    .getByRole("row")
    .filter({ hasText: "Deepak Singh" })
    .filter({ hasText: "UPI" });
  await expect(row).toHaveCount(1);
  await expect(
    row.getByRole("link", { name: "Customer account: Deepak Singh" }),
  ).toBeVisible();
  await expect(row).toContainText("Customer account");
  await expect(row).toContainText(amount("500.00"));
  expect(errors).toEqual([]);
});
