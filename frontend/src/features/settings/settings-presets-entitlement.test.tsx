import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import { screen } from "@testing-library/react";
import { server } from "../../test/identity-fixtures";
import { coreOrg, coreSetup } from "../../test/core-fixtures";
import { presets } from "../organizations/public";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const subcontractorOrg = {
  ...coreOrg,
  business_type: "subcontractor",
  name: "NNT Engineering",
  meta_json: {},
};

const retailOrg = {
  ...coreOrg,
  business_type: "retail",
  name: "Main Retail Outlet",
  meta_json: {},
};

test("subcontracting firm (NNT) has no retail or counter settings in General Preferences", async () => {
  await coreSetup(
    "/org/21/settings/general",
    "owner",
    [...presets.subcontractor.modules],
    subcontractorOrg,
  );

  // Common and project-contract settings render
  expect(await screen.findByRole("heading", { name: "General Preferences" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Document Sequences & Currency" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Operational & Payment Defaults" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Settlement account" })).toBeInTheDocument();

  // Retail and counter settings are NEVER present
  expect(screen.queryByRole("heading", { name: "Outlets & Counters" })).toBeNull();
  expect(screen.queryByRole("tab", { name: /Outlets & Counters/ })).toBeNull();
  expect(screen.queryByRole("tab", { name: /Sales Staff/ })).toBeNull();
  expect(screen.queryByRole("tab", { name: /Delivery Vehicles/ })).toBeNull();
  expect(screen.queryByRole("tab", { name: /This Workstation/ })).toBeNull();
  expect(screen.queryByRole("heading", { name: "Customer credit" })).toBeNull();
  expect(screen.queryByRole("heading", { name: "Bill numbers" })).toBeNull();
  expect(screen.queryByText(/Add "Main Store"/i)).toBeNull();

  // Navigation sidebar does not show Outlets & Staff
  expect(screen.queryByRole("link", { name: /Outlets & Staff/i })).toBeNull();
});

test("subcontracting firm visiting /settings/outlets directly sees module disabled empty state", async () => {
  await coreSetup(
    "/org/21/settings/outlets",
    "owner",
    [...presets.subcontractor.modules],
    subcontractorOrg,
  );

  expect(await screen.findByText("This module is not enabled")).toBeInTheDocument();
  expect(
    screen.getByText(/This settings section is only available when its corresponding module is enabled/i),
  ).toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Outlets & Counters" })).toBeNull();
});

test("retail organization has Outlets & Staff in navigation and customer accounts in general", async () => {
  await coreSetup(
    "/org/21/settings/general",
    "owner",
    [...presets.retail.modules],
    retailOrg,
  );

  // General Preferences shows customer credit and bill numbers for retail
  expect(await screen.findByRole("heading", { name: "General Preferences" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Customer credit" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Bill numbers" })).toBeInTheDocument();

  // But Outlets & Counters is cleanly kept out of General Preferences (belongs in /settings/outlets)
  expect(screen.queryByRole("heading", { name: "Outlets & Counters" })).toBeNull();

  // Outlets & Staff is available in the sidebar
  expect(screen.getByRole("link", { name: /Outlets & Staff/i })).toBeInTheDocument();
});

test("UAE Subcontractor hides Retail POS in Apps & Features unless opted in, shows Arabic branding, and hides POS exports", async () => {
  const uaeSub = {
    ...subcontractorOrg,
    currency: "AED",
    meta_json: { country: "AE" },
  };
  const { user } = await coreSetup(
    "/org/21/settings/modules",
    "owner",
    [...presets.subcontractor.modules],
    uaeSub,
  );
  expect(
    await screen.findByText(/Subcontracting & Construction · United Arab Emirates \(VAT\)/i),
  ).toBeVisible();
  expect(screen.getByRole("switch", { name: "Invoicing & Quotes" })).toBeVisible();
  expect(screen.getByRole("switch", { name: "Projects & Progress Billing" })).toBeVisible();
  expect(screen.queryByRole("switch", { name: "Retail POS & Inventory" })).toBeNull();

  await user.click(screen.getByText(/Advanced: Industry presets/i));
  await user.click(screen.getByRole("button", { name: "Show all business modules" }));
  expect(screen.getByRole("switch", { name: "Retail POS & Inventory" })).toBeVisible();

  await coreSetup("/org/21/settings/branding", "owner", [...presets.subcontractor.modules], uaeSub);
  expect(await screen.findByLabelText("Company name (Arabic)")).toBeVisible();

  await coreSetup("/org/21/settings/accounting", "owner", [...presets.subcontractor.modules], uaeSub);
  expect(await screen.findByRole("heading", { name: "Accounting & UAE VAT exports" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Download Voucher XML" })).toBeNull();
  expect(screen.getByText("Xero Invoices CSV")).toBeVisible();
});

test("India Retail hides Projects/Retention in Apps & Features, hides Arabic branding, and shows India GST/ITC exports", async () => {
  const indiaRetail = {
    ...retailOrg,
    currency: "INR",
    fiscal_year_start_month: undefined,
    meta_json: { country: "IN" },
  };
  await coreSetup(
    "/org/21/settings/modules",
    "owner",
    [...presets.retail.modules],
    indiaRetail,
  );
  expect(await screen.findByText(/Direct Sales & Retail POS · India \(GST\)/i)).toBeVisible();
  expect(screen.getByRole("switch", { name: "Retail POS & Inventory" })).toBeVisible();
  expect(screen.queryByRole("switch", { name: "Projects & Progress Billing" })).toBeNull();
  expect(screen.queryByRole("switch", { name: "Retention & Progress Billing" })).toBeNull();

  await coreSetup("/org/21/settings/branding", "owner", [...presets.retail.modules], indiaRetail);
  expect(await screen.findByText("Brand Appearance")).toBeVisible();
  expect(screen.queryByLabelText("Company name (Arabic)")).toBeNull();

  await coreSetup("/org/21/settings/accounting", "owner", [...presets.retail.modules], indiaRetail);
  expect(
    await screen.findByRole("heading", { name: "Accounting & Tally Prime integration" }),
  ).toBeVisible();
  expect(screen.getByText(/GST Input Tax Credit \(ITC\)/i)).toBeVisible();
  expect(document.body.textContent ?? "").not.toMatch(/\b(VAT 201|UAE VAT)\b/i);
});
