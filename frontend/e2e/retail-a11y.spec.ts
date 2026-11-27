import { test, expect, type Page } from "@playwright/test";
import {
  expectAccessible,
  navLink,
  signIn,
  watchPageErrors,
} from "./fixtures/retail";

// axe-core scans (all default rules, as the other specs run them) of the retail screens in the fixture organization.
// Each screen is waited for until its data is on screen, so the scan sees the real page and not its loading skeleton.

const screens: {
  name: string;
  path: string;
  ready: (page: Page) => Promise<void>;
}[] = [
  {
    name: "dashboard",
    path: "/org/21/dashboard",
    ready: async (page) => {
      await expect(page.getByRole("heading", { name: "Dashboard", level: 1 })).toBeVisible();
      await expect(page.getByText("Owed by customers").first()).toBeVisible();
      await expect(page.getByRole("link", { name: "View all customers" })).toBeVisible();
    },
  },
  {
    name: "customer list",
    path: "/org/21/customer_accounts",
    ready: async (page) => {
      await expect(page.getByRole("link", { name: "Ravi Kumar", exact: true })).toBeVisible();
    },
  },
  {
    name: "statement",
    path: "/org/21/customer_accounts/1",
    ready: async (page) => {
      await expect(page.getByRole("heading", { name: "Ravi Kumar", level: 1 })).toBeVisible();
      await expect(page.getByText("Balance due").first()).toBeVisible();
    },
  },
  {
    name: "sales",
    path: "/org/21/sales",
    ready: async (page) => {
      await expect(page.getByRole("link", { name: /^S-0000/ }).first()).toBeVisible();
      await expect(page.getByRole("region", { name: "Margin (estimate)" })).toBeVisible();
    },
  },
  {
    name: "price book",
    path: "/org/21/price_book",
    ready: async (page) => {
      await expect(page.getByText("Basmati rice 5 kg").first()).toBeVisible();
    },
  },
  {
    name: "price lists",
    path: "/org/21/price_book/price-lists",
    ready: async (page) => {
      await expect(page.getByRole("link", { name: "Wholesale", exact: true })).toBeVisible();
    },
  },
  {
    name: "inventory",
    path: "/org/21/inventory",
    ready: async (page) => {
      await expect(page.getByText("Basmati rice 5 kg").first()).toBeVisible();
    },
  },
  {
    name: "goods held",
    path: "/org/21/goods_ledger",
    ready: async (page) => {
      await expect(page.getByRole("heading", { name: "Goods held", level: 1 })).toBeVisible();
    },
  },
  {
    name: "settings modules",
    path: "/org/21/settings/modules",
    ready: async (page) => {
      await expect(
        page.getByRole("heading", { name: "Modules & Features", level: 1, exact: true }),
      ).toBeVisible();
    },
  },
];

for (const screen of screens)
  test(`${screen.name} has no accessibility violations`, async ({ page, request }) => {
    test.setTimeout(90_000);
    const errors = watchPageErrors(page);
    await signIn(page, request);
    await page.goto(screen.path);
    await screen.ready(page);
    await page.waitForLoadState("networkidle");
    await expectAccessible(page, screen.name);
    expect(errors).toEqual([]);
  });

test("the POS billing page has no accessibility violations", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const errors = watchPageErrors(page);
  await signIn(page, request);
  await navLink(page, "Customer accounts").click();
  await page.getByRole("link", { name: "Record sale", exact: true }).click();
  await expect(page).toHaveURL(/\/org\/21\/sales\/new/);
  const pos = page.locator(".pos-page");
  await expect(pos).toBeVisible();
  await expect(pos.getByRole("combobox", { name: "Customer" })).toBeVisible();
  await page.waitForLoadState("networkidle");
  await expectAccessible(page, "new sale POS page");
  expect(errors).toEqual([]);
});

test("the POS dropdowns have no accessibility violations open, empty or with item matches", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const errors = watchPageErrors(page);
  await signIn(page, request);
  await navLink(page, "Customer accounts").click();
  await page.getByRole("link", { name: "Record sale", exact: true }).click();
  await expect(page).toHaveURL(/\/org\/21\/sales\/new/);
  const pos = page.locator(".pos-page");
  await expect(pos).toBeVisible();
  const customer = pos.getByRole("combobox", { name: "Customer" });
  // A long list scrolls: the listbox is focusable, and the input points at it.
  await customer.click();
  await expect(page.getByRole("listbox").first()).toBeVisible();
  await expect(customer).toHaveAttribute("aria-expanded", "true");
  await expectAccessible(page, "customer list");
  // Nothing matches: no popup is claimed (aria-expanded false, no aria-controls) and the empty text is shown.
  await customer.fill("zzzz");
  await expect(
    page.locator(".combobox-empty", { hasText: "No customers match" }),
  ).toBeVisible();
  await expect(customer).toHaveAttribute("aria-expanded", "false");
  await expect(customer).not.toHaveAttribute("aria-controls", /.+/);
  await expectAccessible(page, "empty customer list");
  // The item picker lists price book items under the description field.
  const item = pos.getByRole("combobox", { name: "Item 1 description" });
  await item.fill("Basmati");
  await expect(page.getByRole("option", { name: /Basmati rice 5 kg/ }).first()).toBeVisible();
  await expectAccessible(page, "item picker list");
  expect(errors).toEqual([]);
});
