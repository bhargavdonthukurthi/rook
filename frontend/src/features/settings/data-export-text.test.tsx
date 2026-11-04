import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { screen } from "@testing-library/react";
import { server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

test("Data & Export lists what the JSON export contains, including the retail data, and does not claim payroll", async () => {
  await coreSetup("/org/21/settings/data");
  const section = (
    await screen.findByText(/The JSON export includes/)
  ).closest("p") as HTMLElement;
  for (const part of [
    "price book (items, price lists and their prices)",
    "stock movements",
    "customer account entries (sales, payments, returns and opening balances)",
    "goods held for customers",
    "audit log",
    "never their secrets",
  ])
    expect(section.textContent?.replace(/\s+/g, " ")).toContain(part);
  // What the export does not carry is said plainly, and it is the only place payroll is mentioned.
  expect(section.textContent).not.toMatch(/payroll/i);
  expect(
    screen.getByText(
      "It does not include payroll runs, payslips, pay rates, timesheets or contracts.",
      { normalizer: (text) => text.replace(/\s+/g, " ").trim() },
    ),
  ).toBeVisible();
});

test("Data & Export points to the per-screen CSV exports", async () => {
  await coreSetup("/org/21/settings/data");
  const pointer = (await screen.findByText("Download CSV exports.")).closest(
    "p",
  ) as HTMLElement;
  const text = pointer.textContent?.replace(/\s+/g, " ") ?? "";
  expect(text).toContain("Export button at the top of their screen");
  expect(text).toContain("Customers, statements, sales, payments received, items, stock, price lists and goods held");
  expect(text).toContain("opens in Excel");
  expect(text).toContain("cost columns are left out for viewers");
});
