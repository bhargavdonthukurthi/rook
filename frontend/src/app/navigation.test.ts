import { expect, test } from "vitest";
import { moduleVisible, navigation } from "./module-registry";
test("every role but a cashier can reach shared settings from mobile navigation and nested feature pages stay selected", () => {
  const items = navigation(21, ["dashboard", "invoices"], "/org/21/invoices/6");
  expect(items.find((item) => item.label === "Settings")?.href).toBe(
    "/org/21/settings",
  );
  expect(items.find((item) => item.label === "Invoices")?.current).toBe(true);
  expect(items.find((item) => item.label === "Projects")).toBeUndefined();
});

const all = [
  "dashboard",
  "projects",
  "clients",
  "quotes",
  "invoices",
  "payments",
  "price_book",
  "customer_accounts",
  "sales",
  "inventory",
  "goods_ledger",
  "employees",
  "timesheets",
  "payroll",
  "letters",
  "payment-applications",
  "doc_stamper",
];

test("a cashier's navigation is the retail pages only, with no Settings and no Team", () => {
  const labels = navigation(21, all, "/org/21/sales", "cashier").map(
    (item) => item.label,
  );
  expect(labels).toEqual([
    "Dashboard",
    "Clients",
    "Price book",
    "Customer accounts",
    "Sales",
    "Inventory",
    "Goods held",
  ]);
});

test("a cashier is offered nothing from a module the organization has off", () => {
  const labels = navigation(21, ["clients", "sales"], "/org/21", "cashier").map(
    (item) => item.label,
  );
  expect(labels).toEqual(["Clients", "Sales"]);
});

test.each(["owner", "admin", "member", "viewer"] as const)(
  "a %s keeps every enabled module, Team & Accounts and Settings",
  (role) => {
    const labels = navigation(21, all, "/org/21", role).map((item) => item.label);
    // Every enabled module, Reports (under Sales), Payment Applications (offered whenever invoices or projects
    // are on, whether or not a "payment-applications" module id is enabled), Team & Accounts and Settings.
    expect(labels).toHaveLength(all.length + 4);
    expect(labels).toContain("Payment Applications");
    expect(labels).toContain("Team & Accounts");
    expect(labels[labels.indexOf("Sales") + 1]).toBe("Reports");
    expect(labels.at(-1)).toBe("Settings");
  },
);

test("moduleVisible without a role does not filter by role", () => {
  expect(moduleVisible("projects", all)).toBe(true);
  expect(moduleVisible("projects", all, "cashier")).toBe(false);
  expect(moduleVisible("payments", all, "cashier")).toBe(false);
  expect(moduleVisible("team", all, "cashier")).toBe(false);
  expect(moduleVisible("sales", all, "cashier")).toBe(true);
});

test("Reports is offered with the Sales module, and only while Sales is on", () => {
  const withSales = navigation(21, ["dashboard", "customer_accounts", "sales"], "/org/21", "viewer");
  expect(withSales.map((item) => item.label)).toContain("Reports");
  expect(withSales.find((item) => item.label === "Reports")?.href).toBe("/org/21/sales/reports");
  const without = navigation(21, ["dashboard", "customer_accounts"], "/org/21", "owner");
  expect(without.map((item) => item.label)).not.toContain("Reports");
});

test("on a report page only Reports is current; Sales stays current on the register and a sale", () => {
  const modules = ["dashboard", "customer_accounts", "sales"];
  const current = (path: string) =>
    navigation(21, modules, path, "owner")
      .filter((item) => item.current)
      .map((item) => item.label);
  expect(current("/org/21/sales/reports")).toEqual(["Reports"]);
  expect(current("/org/21/sales/reports/day-close")).toEqual(["Reports"]);
  expect(current("/org/21/sales")).toEqual(["Sales"]);
  expect(current("/org/21/sales/12")).toEqual(["Sales"]);
});
