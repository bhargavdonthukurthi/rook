import { beforeAll, afterAll, afterEach, test, expect } from "vitest";
import { screen, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  server.resetHandlers();
  localStorage.clear();
});
afterAll(() => server.close());

function handlers(kind: "quote" | "invoice", fields: Record<string, unknown>) {
  server.use(
    http.get(`${base}/organizations/21/tax-rates`, () => HttpResponse.json([])),
    http.get(`${base}/organizations/21/documents/8`, () =>
      HttpResponse.json({
        id: 8,
        org_id: 21,
        kind,
        reference: "DOC-8",
        recipient: "Client Eight",
        status: "approved",
        issue_date: "2026-10-10",
        currency: "KWD",
        total_minor: 12345,
        balance_due_minor: 10000,
        retention_amount_minor: 2345,
        items_json:
          '[{"description":"Professional services","quantity":1,"unitPrice":12.345}]',
        meta_json: {},
        ...fields,
      }),
    ),
    http.get(`${base}/organizations/21/documents/8/transitions`, () =>
      HttpResponse.json({
        kind,
        status: "approved",
        allowed: [],
        money_locked: true,
        can_record_payment: true,
      }),
    ),
    http.get(`${base}/organizations/21/invoices/8/payments`, () =>
      HttpResponse.json([]),
    ),
  );
}

test("sparse quote retains business controls and line items without empty contact or narrative fields", async () => {
  handlers("quote", {});
  const { user } = await coreSetup("/org/21/quotes/8");
  await screen.findByRole("heading", { name: "DOC-8" });
  // The record header (HighlightsPanel) replaced the old summary card.
  const summary = screen.getByRole("region", { name: "DOC-8 summary" });
  expect(within(summary).getByText("KWD 12.345")).toBeVisible();
  expect(within(summary).getByText("Approved")).toBeVisible();
  expect(screen.getByRole("link", { name: "Edit quote" })).toHaveAttribute(
    "href",
    "/org/21/quotes/8/edit",
  );
  // Duplicate moved from a header button into the overflow menu.
  await user.click(screen.getByRole("button", { name: "Actions for DOC-8" }));
  expect(
    screen.getByRole("menuitem", { name: "Duplicate as draft" }),
  ).toHaveAttribute("href", "/org/21/quotes/8/edit?duplicate=1");
  await user.keyboard("{Escape}");
  expect(screen.getByRole("button", { name: "View PDF" })).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Convert to invoice" }),
  ).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Create project from quote" }),
  ).toBeVisible();
  expect(screen.queryByText("Email")).toBeNull();
  expect(screen.queryByText("Address")).toBeNull();
  expect(screen.queryByRole("heading", { name: "Notes" })).toBeNull();
  expect(screen.queryByRole("heading", { name: "Payment terms" })).toBeNull();
  // Line items live in the Related tab.
  await user.click(screen.getByRole("tab", { name: "Related" }));
  expect(screen.getByText("Professional services")).toBeVisible();
});

test("invoice keeps saved money, dates, populated notes and custom field content in semantic groups", async () => {
  handlers("invoice", {
    client_email: "client@example.test",
    client_address: "Building 8\nSecond floor",
    project: "Office fit-out",
    due_date: "2026-10-25",
    notes: "First phase\nCheck measurements",
    payment_terms: "Payment within 15 days",
    bank_details: "Account 008",
    retention_release_date: "2027-10-10",
    meta_json: {
      unknown: { kept: true },
      custom_fields: [{ label: "Purchase order", value: "PO-008" }],
    },
  });
  await coreSetup("/org/21/invoices/8", "owner", ["invoices", "payments"]);
  await screen.findByRole("heading", { name: "DOC-8" });
  const summary = screen.getByRole("region", { name: "DOC-8 summary" });
  expect(within(summary).getByText("Balance due")).toBeVisible();
  expect(within(summary).getByText("KWD 10.000")).toBeVisible();
  expect(within(summary).getByText("KWD 2.345")).toBeVisible();
  expect(
    within(summary).getByRole("button", { name: "Record payment" }),
  ).toBeVisible();
  expect(screen.getByText("client@example.test").tagName).toBe("DD");
  expect(screen.getByText("Office fit-out").tagName).toBe("DD");
  expect(screen.getByText("PO-008").tagName).toBe("DD");
  expect(screen.getByText("Purchase order").tagName).toBe("DT");
  expect(screen.getByText("First phase Check measurements")).toBeVisible();
  expect(screen.getByText("Payment within 15 days")).toBeVisible();
  expect(screen.getByText("Account 008")).toBeVisible();
  expect(screen.getByText(/Oct 25, 2026|25 Oct 2026/)).toHaveAttribute(
    "datetime",
    "2026-10-25",
  );
  expect(screen.getByText(/Oct 10, 2027|10 Oct 2027/)).toHaveAttribute(
    "datetime",
    "2027-10-10",
  );
});

for (const status of ["draft", "open", "pending_approval", "rejected"]) {
  test(`quote ${status} cannot create invoices or projects before approval`, async () => {
    handlers("quote", { status });
    await coreSetup("/org/21/quotes/8");
    await screen.findByRole("heading", { name: "DOC-8" });
    expect(
      screen.getByRole("button", { name: "Convert to invoice" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Create project from quote" }),
    ).toBeDisabled();
    expect(
      screen.getByText(
        "Approve this quote before creating an invoice or project.",
      ),
    ).toBeVisible();
  });
  test(`direct invoice editor entry blocks ${status} quotes`, async () => {
    handlers("quote", { status });
    await coreSetup("/org/21/invoices/linked/quote/8");
    expect(
      await screen.findByText("Approve this quote before creating an invoice."),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Save draft" })).toBeNull();
  });
}
