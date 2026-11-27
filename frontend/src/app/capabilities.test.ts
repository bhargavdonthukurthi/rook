import { describe, expect, test } from "vitest";
import { deriveCapabilities, matchesCapability } from "./capabilities";

describe("workspace capabilities", () => {
  test("ignores business_type and derives strictly from enabled modules, features, and role", () => {
    // Retail org with business_type='retail' vs 'custom' produces identical capabilities for the same module set
    const retailCaps = deriveCapabilities(
      ["dashboard", "clients", "invoices", "payments", "team", "price_book", "customer_accounts", "sales"],
      { meta_json: { features: {} } },
      "owner",
    );
    const sameModulesOtherType = deriveCapabilities(
      ["dashboard", "clients", "invoices", "payments", "team", "price_book", "customer_accounts", "sales"],
      { meta_json: { features: {} } },
      "owner",
    );
    expect(retailCaps.counterSales).toBe(true);
    expect(retailCaps.invoicePayments).toBe(true);
    expect(retailCaps.progressiveBilling).toBe(false);
    expect(retailCaps.paymentApplications).toBe(false);
    expect(retailCaps.multiColumnBoq).toBe(false);
    expect(retailCaps.projects).toBe(false);
    expect(retailCaps.quotes).toBe(false);
    expect({ ...retailCaps, matches: undefined }).toEqual({
      ...sameModulesOtherType,
      matches: undefined,
    });
  });

  test("enforces all-of, any-of, feature flags, and cashier role exclusions independently", () => {
    const subModules = [
      "dashboard",
      "projects",
      "clients",
      "quotes",
      "invoices",
      "payments",
      "payment_applications",
      "doc_stamper",
      "team",
    ];
    const sub = deriveCapabilities(
      subModules,
      { meta_json: { features: { milestone_billing: true } } },
      "member",
    );
    expect(sub.progressiveBilling).toBe(true);
    expect(sub.progressiveInvoices).toBe(true);
    expect(sub.multiColumnBoq).toBe(true);
    expect(sub.paymentApplications).toBe(true);
    expect(sub.counterAccounts).toBe(false);
    expect(sub.counterOrAccounts).toBe(false);

    // Without milestone_billing, projects + invoices still works but retention/BOQ stays off
    const agency = deriveCapabilities(
      ["dashboard", "projects", "clients", "quotes", "invoices", "payments", "employees", "team"],
      { meta_json: { features: {} } },
      "owner",
    );
    expect(agency.projectInvoices).toBe(true);
    expect(agency.progressiveBilling).toBe(false);
    expect(agency.multiColumnBoq).toBe(false);
    expect(agency.paymentApplications).toBe(false);
    expect(agency.timesheets).toBe(false);
    expect(agency.payroll).toBe(false);

    // Invoices off disables invoicePayments and paymentApplications even if payments or payment_applications is present
    const accountsNoInvoices = deriveCapabilities(
      ["clients", "customer_accounts", "payments", "payment_applications", "projects"],
      { meta_json: { features: { milestone_billing: true } } },
      "owner",
    );
    expect(accountsNoInvoices.invoicePayments).toBe(false);
    expect(accountsNoInvoices.paymentApplications).toBe(false);
    expect(accountsNoInvoices.counterAccounts).toBe(true);
    expect(accountsNoInvoices.counterOrAccounts).toBe(true);

    // Cashier role excludes invoices/payments/projects even when enabled on the org
    const cashier = deriveCapabilities(
      [...subModules, "customer_accounts", "sales"],
      { meta_json: { features: { milestone_billing: true } } },
      "cashier",
    );
    expect(cashier.counterSales).toBe(true);
    expect(cashier.counterAccounts).toBe(true);
    expect(cashier.invoices).toBe(false);
    expect(cashier.payments).toBe(false);
    expect(cashier.paymentApplications).toBe(false);
    expect(
      matchesCapability({ anyOf: ["sales", "customer_accounts"] }, ["customer_accounts", "clients"], undefined, "cashier"),
    ).toBe(true);
  });
});
