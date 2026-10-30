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
    expect(labels).toHaveLength(all.length + 2);
    expect(labels).toContain("Team & Accounts");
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
