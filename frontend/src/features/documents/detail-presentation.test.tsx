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
  expect(screen.queryByRole("link", { name: "Edit quote" })).toBeNull();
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
  const { user } = await coreSetup("/org/21/invoices/8", "owner", ["invoices", "payments"]);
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
  const bankRegion = screen
    .getByRole("heading", { name: "Bank details" })
    .closest("section")!;
  expect(within(bankRegion).queryByText("Account 008")).toBeNull();
  await user.click(
    within(bankRegion).getByRole("button", { name: "Reveal bank details" }),
  );
  expect(within(bankRegion).getByText("Account 008")).toBeVisible();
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

test("hides Retention status Held on zero-retention invoice, structures & masks Bank details PII, and renders non-overlapping formatted BOQ tables", async () => {
  const inlineBank =
    "Account Name : NIKITH NOVA TECHNICAL SERVICES LLC Account No: 144622145200011 IBAN: AE62 0030 0144 6221 4920 001 Bank Name : Abu Dhabi Commercial Bank (ADCB) Branch : Al Jurf Branch, Ajman - UAE SWIFT CODE: ADCBAEAA";

  handlers("invoice", {
    status: "pending_approval",
    currency: "AED",
    retention_amount: 0,
    retention_amount_minor: 0,
    retention_status: "held",
    bank_details: inlineBank,
    items_json: JSON.stringify({
      label: "9. GROUND FLOOR POWER WIRING (30%)",
      headers: [
        "SN",
        "PHASE",
        "ZONE",
        "PLEX NAME",
        "PLEX TYPE",
        "PLEX NUMBER",
        "VILLA TYPE",
        "GROUND FLOOR POWER WIRING",
        "QTY",
        "UNIT PRICE",
        "AMOUNT (AED)",
      ],
      rows: [
        [
          "1",
          "1",
          "ZONE-2",
          "6-PLEX",
          "TYPE-1",
          "TH-2",
          "3BR",
          "VILL NO.359,360,361",
          "3",
          "390",
          "1170",
        ],
        [
          "^^",
          "^^",
          "^^",
          "^^",
          "^^",
          "^^",
          "4BR",
          "VILL NO.362",
          "1",
          "^^",
          "390",
        ],
      ],
      amountColumnIndex: 10,
      quantityColumnIndex: null,
      rateColumnIndex: null,
      showSubtotal: true,
      showTotal: true,
      centerMergedCells: true,
      additionalTables: [
        {
          label: "10. RATES SCHEDULE",
          headers: ["SN", "SCOPE", "UNIT PRICE"],
          rows: [["1", "Cabling", "40"]],
          amountColumnIndex: null,
          quantityColumnIndex: null,
          rateColumnIndex: null,
          showSubtotal: true,
          showTotal: false,
        },
      ],
    }),
  });

  const { user } = await coreSetup("/org/21/invoices/8", "owner", [
    "invoices",
    "payments",
  ]);
  await screen.findByRole("heading", { name: "DOC-8" });

  // Zero-retention invoice never displays misleading "Retention status: Held" or "Retention".
  const summary = screen.getByRole("region", { name: "DOC-8 summary" });
  expect(within(summary).queryByText("Retention")).toBeNull();
  expect(screen.queryByText("Retention status")).toBeNull();
  expect(screen.queryByText("Held")).toBeNull();

  // Bank details are ordered into structured fields with sensitive identifiers masked until revealed.
  const bankRegion = screen
    .getByRole("heading", { name: "Bank details" })
    .closest("section")!;
  const labels = Array.from(bankRegion.querySelectorAll("dt")).map((el) => el.textContent);
  expect(labels).toEqual([
    "Account Name",
    "Bank Name",
    "Branch",
    "Account No",
    "IBAN",
    "SWIFT CODE",
  ]);
  expect(within(bankRegion).getByText("NIKITH NOVA TECHNICAL SERVICES LLC")).toBeVisible();
  expect(within(bankRegion).queryByText("144622145200011")).toBeNull();
  expect(within(bankRegion).queryByText(/AE62 0030/)).toBeNull();

  await user.click(
    within(bankRegion).getByRole("button", { name: "Reveal bank details" }),
  );
  expect(within(bankRegion).getByText("144622145200011")).toBeVisible();
  expect(within(bankRegion).getByText("AE62 0030 0144 6221 4920 001")).toBeVisible();
  expect(within(bankRegion).getByText("ADCBAEAA")).toBeVisible();

  // Check BOQ tables in Related tab: header wrap, UNIT PRICE alignment, formatted amounts, no subtotal when amountColumnIndex is null.
  await user.click(screen.getByRole("tab", { name: "Related" }));
  const table9 = await screen.findByRole("region", {
    name: "9. GROUND FLOOR POWER WIRING (30%)",
  });
  const powerHeader = within(table9).getByRole("columnheader", {
    name: "GROUND FLOOR POWER WIRING",
  });
  expect(powerHeader.className).toContain("whitespace-normal");
  expect(
    within(table9).getByRole("columnheader", { name: "UNIT PRICE" }).className,
  ).toContain("text-right");
  expect(within(table9).getByText("1,170.00")).toBeVisible();
  expect(within(table9).getByText("390.00")).toBeVisible();
  expect(within(table9).getByText(/Table subtotal:/)).toBeVisible();

  const table10 = screen.getByRole("region", { name: "10. RATES SCHEDULE" });
  expect(within(table10).queryByText(/Table subtotal:/)).toBeNull();

  // Follow-ups live in their own top-level tab rather than buried under Details.
  await user.click(screen.getByRole("tab", { name: "Follow-ups" }));
  const panel = screen.getByRole("tabpanel");
  expect(
    await within(panel).findByRole("heading", {
      name: "Deliveries, customer responses & follow-ups",
    }),
  ).toBeVisible();
});

test("invoice email action shows Send email when only failed or queued records exist", async () => {
  handlers("invoice", { status: "approved" });
  server.use(
    http.get(`${base}/organizations/21/documents/8/timeline`, () =>
      HttpResponse.json({
        has_sent_email: false,
        deliveries: [
          {
            id: 101,
            recipient_email: "client@example.test",
            subject: "Invoice DOC-8",
            provider: "resend",
            status: "failed",
            created_at: "2026-10-11T10:00:00Z",
          },
          {
            id: 102,
            recipient_email: "client@example.test",
            subject: "Invoice DOC-8",
            provider: "resend",
            status: "queued",
            created_at: "2026-10-12T10:00:00Z",
          },
        ],
        follow_ups: [],
        quote_responses: [],
      }),
    ),
  );

  await coreSetup("/org/21/invoices/8", "owner", ["invoices", "payments"]);
  await screen.findByRole("heading", { name: "DOC-8" });
  const sendEmailLink = await screen.findByRole("link", { name: "Send email" });
  expect(sendEmailLink).toHaveAttribute(
    "href",
    "/org/21/invoices/8/compose-email",
  );
});

test("invoice email action shows Send again after an older confirmed send even with a newer failure and dispatches nothing", async () => {
  let sendPosts = 0;
  handlers("invoice", { status: "approved" });
  server.use(
    http.post(`${base}/organizations/21/documents/8/email`, () => {
      sendPosts++;
      return HttpResponse.json({ ok: true });
    }),
    http.get(`${base}/organizations/21/documents/8/timeline`, () =>
      HttpResponse.json({
        has_sent_email: true,
        deliveries: [
          {
            id: 201,
            recipient_email: "client@example.test",
            subject: "Invoice DOC-8",
            provider: "resend",
            status: "failed",
            created_at: "2026-10-13T10:00:00Z",
          },
        ],
        follow_ups: [],
        quote_responses: [],
      }),
    ),
  );

  await coreSetup("/org/21/invoices/8", "owner", ["invoices", "payments"]);
  await screen.findByRole("heading", { name: "DOC-8" });
  const sendAgainLink = await screen.findByRole("link", { name: "Send again" });
  expect(sendAgainLink).toHaveAttribute(
    "href",
    "/org/21/invoices/8/compose-email",
  );
  expect(sendPosts).toBe(0);
});

test("invoice email action falls back to Send email when timeline fails", async () => {
  handlers("invoice", { status: "approved" });
  server.use(
    http.get(`${base}/organizations/21/documents/8/timeline`, () =>
      HttpResponse.json({ detail: "Temporary error" }, { status: 500 }),
    ),
  );

  await coreSetup("/org/21/invoices/8", "owner", ["invoices", "payments"]);
  await screen.findByRole("heading", { name: "DOC-8" });
  expect(await screen.findByRole("link", { name: "Send email" })).toHaveAttribute(
    "href",
    "/org/21/invoices/8/compose-email",
  );
});

test("invoice email action stays hidden for viewers", async () => {
  handlers("invoice", { status: "approved" });
  await coreSetup("/org/21/invoices/8", "viewer", ["invoices", "payments"]);
  await screen.findByRole("heading", { name: "DOC-8" });
  expect(screen.queryByRole("link", { name: /Send email|Send again/ })).toBeNull();
});
