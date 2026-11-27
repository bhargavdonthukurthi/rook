import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { Role } from "../../api/contracts";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import { noTaxOrg, taxOrg } from "../../test/tax-fixtures";
import { salesTaxDefaults, salesTaxPatch } from "./sales-tax-form";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const withAccounts = ["clients", "customer_accounts"];
const defaultRow = { id: 3, name: "VAT", percent: 5, is_default: true };

async function open(
  org: Record<string, unknown>,
  role: Role = "owner",
  modules: string[] = withAccounts,
) {
  const bodies: Record<string, unknown>[] = [];
  server.use(
    http.get(`${base}/organizations/:id/tax-rates`, () =>
      HttpResponse.json([defaultRow]),
    ),
    http.put(`${base}/organizations/21`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      bodies.push(body);
      return HttpResponse.json({ ...org, ...body });
    }),
  );
  const route = await coreSetup("/org/21/settings/taxes", role, modules, org);
  await screen.findByRole("heading", { name: "Taxes & VAT rates" });
  return { ...route, bodies };
}
const section = () => screen.getByRole("form", { name: "Sales tax" });
const taxKeys = (body: Record<string, unknown>) =>
  Object.keys(body).filter((key) => key.startsWith("account_sales"));

test("the Sales tax section sits under the tax rates, off by default, with its explanations", async () => {
  await open(noTaxOrg);
  const form = within(section());
  expect(form.getByRole("heading", { name: "Sales tax" })).toBeVisible();
  expect(
    form.getByRole("checkbox", { name: "Charge tax on customer sales" }),
  ).not.toBeChecked();
  expect(
    form.getByRole("checkbox", { name: "Prices already include tax" }),
  ).not.toBeChecked();
  expect(form.getByLabelText("Tax name")).toHaveValue("Tax");
  // Empty rate means the organization's default tax rate, which is shown read-only as the hint.
  expect(form.getByLabelText(/^Default tax rate/)).toHaveValue("");
  expect(
    await form.findByText(/organization's default tax rate, 5% \(VAT\)/),
  ).toBeVisible();
  expect(form.getByRole("link", { name: "organization profile" })).toHaveAttribute(
    "href",
    "/org/21/settings/profile",
  );
  expect(form.getByText(/currently 29ABCDE1234F1Z5/)).toBeVisible();
  expect(form.getByText("Changing this does not change past sales.")).toBeVisible();
  // Nothing changed: nothing to save.
  expect(form.getByRole("button", { name: "Save sales tax" })).toBeDisabled();
});

test("the section is not offered without Customer accounts", async () => {
  await open(noTaxOrg, "owner", ["clients", "invoices"]);
  expect(screen.queryByRole("form", { name: "Sales tax" })).toBeNull();
  expect(screen.queryByText("Charge tax on customer sales")).toBeNull();
});

test("Taxes & VAT section itself is disabled when no billing or retail modules are enabled", async () => {
  await coreSetup("/org/21/settings/taxes", "owner", ["clients"], noTaxOrg);
  expect(await screen.findByText("This module is not enabled")).toBeVisible();
});

test.each<Role>(["member", "viewer"])(
  "a %s sees the settings but cannot change them",
  async (role) => {
    await open(taxOrg, role);
    const form = within(section());
    expect(
      form.getByRole("checkbox", { name: "Charge tax on customer sales" }),
    ).toBeChecked();
    expect(
      form.getByRole("checkbox", { name: "Charge tax on customer sales" }),
    ).toBeDisabled();
    expect(form.getByLabelText("Tax name")).toBeDisabled();
    expect(form.getByLabelText(/^Default tax rate/)).toBeDisabled();
    expect(form.queryByRole("button", { name: "Save sales tax" })).toBeNull();
    expect(
      form.getByText(/Only organization owners and administrators/),
    ).toBeVisible();
  },
);

test("a cashier cannot open settings at all: the page is access denied", async () => {
  await coreSetup("/org/21/settings/taxes", "cashier", withAccounts, taxOrg);
  expect(await screen.findByRole("heading", { name: "Access denied" })).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Taxes & VAT rates" })).toBeNull();
});

test("an administrator can save", async () => {
  const { user, bodies } = await open(noTaxOrg, "admin");
  const form = within(section());
  await user.click(
    form.getByRole("checkbox", { name: "Charge tax on customer sales" }),
  );
  await user.click(form.getByRole("button", { name: "Save sales tax" }));
  await waitFor(() => expect(bodies).toHaveLength(1));
});

test("saving sends only the changed tax fields, with the profile the organization update always carries", async () => {
  const { user, bodies } = await open(noTaxOrg);
  const form = within(section());
  await user.click(
    form.getByRole("checkbox", { name: "Charge tax on customer sales" }),
  );
  await user.type(form.getByLabelText(/^Default tax rate/), "7.5");
  const name = form.getByLabelText("Tax name");
  await user.clear(name);
  await user.type(name, "GST");
  await user.click(form.getByRole("button", { name: "Save sales tax" }));
  await waitFor(() => expect(bodies).toHaveLength(1));
  const body = bodies[0]!;
  expect(taxKeys(body).sort()).toEqual([
    "account_sales_tax_enabled",
    "account_sales_tax_label",
    "account_sales_tax_rate",
  ]);
  expect(body).toMatchObject({
    account_sales_tax_enabled: true,
    account_sales_tax_rate: 7.5,
    account_sales_tax_label: "GST",
    // The profile and the unknown metadata travel as in every other settings save.
    name: "Alpha",
    meta_json: { unknown: { keep: 1 } },
  });
  expect(body).not.toHaveProperty("account_sales_prices_include_tax");
  await screen.findByText("Sales tax settings saved.");
  expect(form.getByRole("button", { name: "Save sales tax" })).toBeDisabled();
});

test("the prices-include-tax switch and clearing the override rate (null: use the shop's default) are sent on their own", async () => {
  const { user, bodies } = await open(taxOrg);
  const form = within(section());
  expect(form.getByLabelText(/^Default tax rate/)).toHaveValue("18");
  await user.click(
    form.getByRole("checkbox", { name: "Prices already include tax" }),
  );
  await user.clear(form.getByLabelText(/^Default tax rate/));
  await user.click(form.getByRole("button", { name: "Save sales tax" }));
  await waitFor(() => expect(bodies).toHaveLength(1));
  const body = bodies[0]!;
  expect(taxKeys(body).sort()).toEqual([
    "account_sales_prices_include_tax",
    "account_sales_tax_rate",
  ]);
  expect(body.account_sales_prices_include_tax).toBe(true);
  expect(body.account_sales_tax_rate).toBeNull();
});

test("a rate outside 0 to 100 is refused in the form and nothing is sent", async () => {
  const { user, bodies } = await open(noTaxOrg);
  const form = within(section());
  await user.type(form.getByLabelText(/^Default tax rate/), "101");
  await user.click(form.getByRole("button", { name: "Save sales tax" }));
  expect(
    await form.findByText(
      "Enter a rate from 0 to 100, with up to three decimals.",
    ),
  ).toBeVisible();
  expect(bodies).toHaveLength(0);
});

test("the tax name is limited to 20 characters", async () => {
  await open(noTaxOrg);
  expect(within(section()).getByLabelText("Tax name")).toHaveAttribute(
    "maxlength",
    "20",
  );
});

test("the patch helper keeps a blank name as the default and ignores whitespace", () => {
  const before = salesTaxDefaults(noTaxOrg as never);
  expect(salesTaxPatch(before, { ...before, label: "  " })).toEqual({});
  expect(salesTaxPatch(before, { ...before, rate: " 0 " })).toEqual({
    account_sales_tax_rate: 0,
  });
  expect(salesTaxPatch(before, { ...before, label: " VAT " })).toEqual({
    account_sales_tax_label: "VAT",
  });
});
