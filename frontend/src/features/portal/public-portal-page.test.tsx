import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SessionStore } from "../../auth/session";
import { AuthProvider } from "../../auth/provider";
import { ToastProvider } from "../../design-system";
import { base, memoryStorage, server } from "../../test/identity-fixtures";
import PublicPortalPage from "./public-portal-page";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  cleanup();
  server.resetHandlers();
});
afterAll(() => server.close());

function renderPortal(token: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const store = new SessionStore({
    baseUrl: base.replace("/api/v1", ""),
    storage: memoryStorage(),
    queryClient,
    google: async () => null,
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <AuthProvider store={store} bootstrap={false}>
          <MemoryRouter initialEntries={[`/portal/${token}`]}>
            <Routes>
              <Route path="/portal/:token" element={<PublicPortalPage />} />
            </Routes>
          </MemoryRouter>
        </AuthProvider>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

test("public portal renders UAE quote details and submits accept response", async () => {
  let decisionSeen = "";
  server.use(
    http.get(`${base}/public/portal/valid-token-1234567890`, () =>
      HttpResponse.json({
        entity_type: "document",
        allow_payment: false,
        stripe_enabled: false,
        organization: {
          name: "Acme UAE LLC",
          tax_id: "100234567800003",
          currency: "AED",
        },
        document: {
          id: 12,
          kind: "quote",
          reference: "QUO-0012",
          recipient: "Emirates Build Co",
          status: "open",
          issue_date: "2026-12-01",
          due_date: "2026-12-30",
          currency: "AED",
          subtotal_minor: 100_000,
          tax_percent: 5,
          tax_amount_minor: 5_000,
          total_minor: 105_000,
          balance_due_minor: 105_000,
          items_json: JSON.stringify([
            {
              description: "Consulting",
              quantity: 1,
              unitPrice: 1000,
              type: "standard",
              taxCategory: "standard",
            },
          ]),
        },
        quote_responses: [],
      }),
    ),
    http.post(`${base}/public/portal/valid-token-1234567890/respond`, async ({ request }) => {
      const body = (await request.json()) as { decision: string };
      decisionSeen = body.decision;
      return HttpResponse.json({ decision: body.decision, status: "approved" });
    }),
  );

  const user = userEvent.setup();
  renderPortal("valid-token-1234567890");

  expect(await screen.findByRole("heading", { name: "Acme UAE LLC" })).toBeVisible();
  expect(screen.getByRole("heading", { name: "QUO-0012" })).toBeVisible();

  await user.click(screen.getByRole("button", { name: "Accept Quote" }));
  await user.type(screen.getByPlaceholderText("Full name"), "Tariq");
  await user.click(screen.getByRole("button", { name: "Confirm & Accept" }));

  expect(decisionSeen).toBe("accepted");
  expect(
    await screen.findByText(/your quote acceptance has been recorded/i),
  ).toBeVisible();
});

test("public portal shows Pay Online button and UAE Tax Invoice label when payment is enabled", async () => {
  server.use(
    http.get(`${base}/public/portal/invoice-token-1234567890`, () =>
      HttpResponse.json({
        entity_type: "document",
        allow_payment: true,
        stripe_enabled: true,
        organization: {
          name: "Acme UAE LLC",
          tax_id: "100234567800003",
          currency: "AED",
          bank_details: "IBAN AE070331234567890123456",
        },
        document: {
          id: 42,
          kind: "invoice",
          reference: "INV-0042",
          recipient: "Emirates Build Co",
          status: "approved",
          issue_date: "2026-12-01",
          due_date: "2026-12-30",
          currency: "AED",
          subtotal_minor: 100_000,
          tax_percent: 5,
          tax_amount_minor: 5_000,
          total_minor: 105_000,
          balance_due_minor: 105_000,
          items_json: "[]",
        },
      }),
    ),
  );

  renderPortal("invoice-token-1234567890");

  expect(await screen.findByText("INV-0042")).toBeVisible();
  expect(screen.getByText("Tax Invoice")).toBeVisible();
  expect(screen.getByRole("button", { name: "Pay Online" })).toBeVisible();
  expect(screen.getByText(/IBAN AE070331234567890123456/)).toBeVisible();
});

test("renders charges, round off, retention and respects hidden_columns in customer portal", async () => {
  server.use(
    http.get(`${base}/public/portal/:token`, () =>
      HttpResponse.json({
        entity_type: "document",
        allow_payment: false,
        stripe_enabled: false,
        organization: {
          name: "Acme UAE LLC",
          tax_id: "100234567800003",
          currency: "AED",
        },
        document: {
          id: 99,
          kind: "invoice",
          reference: "INV-0099",
          recipient: "Emirates Build Co",
          status: "approved",
          issue_date: "2026-12-01",
          due_date: "2026-12-30",
          currency: "AED",
          subtotal_minor: 100_000,
          discount_amount_minor: 10_000,
          tax_percent: 5,
          tax_amount_minor: 4_500,
          shipping_charges_minor: 2_500,
          adjustment_minor: -500,
          round_off_minor: -10,
          total_minor: 96_490,
          retention_percent: 10,
          retention_amount_minor: 9_649,
          balance_due_minor: 86_841,
          items_json: JSON.stringify([
            { description: "Cable tray work", quantity: 5, unit_price: 200 },
          ]),
          meta_json: {
            hidden_columns: ["quantity"],
          },
        },
      }),
    ),
  );

  renderPortal("invoice-charges-1234567890");

  expect(await screen.findByText("INV-0099")).toBeVisible();
  expect(screen.getByText("Cable tray work")).toBeVisible();
  expect(screen.queryByRole("columnheader", { name: "Qty" })).toBeNull();
  expect(screen.getByRole("columnheader", { name: "Amount" })).toBeVisible();
  expect(screen.getByText("Discount")).toBeVisible();
  expect(screen.getByText("Shipping")).toBeVisible();
  expect(screen.getByText("Adjustment")).toBeVisible();
  expect(screen.getByText("Round off")).toBeVisible();
  expect(screen.getByText(/Retention withheld/i)).toBeVisible();
  expect(screen.getAllByText("Balance due").length).toBeGreaterThanOrEqual(2);
  expect(screen.getByRole("columnheader", { name: "Unit Rate" })).toBeVisible();
});

test("renders custom BOQ tables, payment history, Paid in full banner, logo, and copyable bank card", async () => {
  server.use(
    http.get(`${base}/public/portal/paid-boq-token-12345678`, () =>
      HttpResponse.json({
        entity_type: "document",
        allow_payment: true,
        stripe_enabled: true,
        organization: {
          name: "Gulf Fitout LLC",
          tax_id: "100999888700003",
          registration_number: "CN-441122",
          portal_logo_path: "/api/v1/public/portal/paid-boq-token-12345678/logo",
          brand_color: ["#", "0f766e"].join(""),
          currency: "AED",
          bank_details: "Bank Name: Emirates NBD\nIBAN: AE070331234567890123456",
        },
        document: {
          id: 77,
          kind: "invoice",
          reference: "INV-0077",
          recipient: "Marina Tower LLC",
          project: "Marina Podium MEP",
          status: "paid",
          issue_date: "2026-12-01",
          due_date: "2026-12-30",
          currency: "AED",
          subtotal_minor: 200_000,
          tax_percent: 5,
          tax_amount_minor: 10_000,
          total_minor: 210_000,
          balance_due_minor: 0,
          items_json: JSON.stringify({
            isCustomTable: true,
            headers: ["Item", "Scope", "Amount"],
            rows: [["1", "Chiller piping", "AED 2,000.00"]],
            additionalTables: [
              {
                label: "Variation Schedule",
                headers: ["Ref", "Details"],
                rows: [["VO-1", "Valve relocation"]],
              },
            ],
          }),
        },
        paid_minor: 210_000,
        payments: [
          {
            id: 5,
            amount_minor: 210_000,
            payment_date: "2026-12-05",
            method: "Bank Transfer",
            notes: "WT-8821",
          },
        ],
      }),
    ),
  );

  renderPortal("paid-boq-token-12345678");

  expect(await screen.findByText("INV-0077")).toBeVisible();
  expect(screen.getByAltText("Gulf Fitout LLC logo")).toBeVisible();
  expect(screen.getByText("Reg No: CN-441122")).toBeVisible();
  expect(screen.getByText("Marina Podium MEP")).toBeVisible();
  expect(screen.getByText("Chiller piping")).toBeVisible();
  expect(screen.getAllByText("Variation Schedule")[0]).toBeVisible();
  expect(screen.getByRole("heading", { name: "Payments recorded" })).toBeVisible();
  expect(screen.getByText("WT-8821")).toBeVisible();
  expect(screen.getByText("This invoice has been settled in full.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Copy IBAN" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Print / Save PDF" })).toBeVisible();
});

test("renders Statement portal from backend documents + currency_totals with filters", async () => {
  server.use(
    http.get(`${base}/public/portal/statement-token-12345678`, () =>
      HttpResponse.json({
        entity_type: "statement",
        allow_payment: false,
        stripe_enabled: false,
        organization: {
          name: "Gulf Fitout LLC",
          currency: "AED",
          bank_details: "IBAN: AE070331234567890123456",
        },
        client: {
          id: 9,
          name: "Marina Tower LLC",
          tax_id: "100111222300003",
          email: "ap@marinatower.ae",
        },
        documents: [
          {
            id: 1,
            kind: "invoice",
            reference: "INV-1001",
            project: "Phase 1",
            status: "overdue",
            issue_date: "2026-10-01",
            due_date: "2026-10-31",
            currency: "AED",
            total_minor: 50_000,
            paid_minor: 0,
            balance_due_minor: 50_000,
            retention_amount_minor: 0,
          },
          {
            id: 2,
            kind: "invoice",
            reference: "INV-1002",
            project: "Phase 2",
            status: "paid",
            issue_date: "2026-11-01",
            due_date: "2026-11-30",
            currency: "AED",
            total_minor: 80_000,
            paid_minor: 80_000,
            balance_due_minor: 0,
            retention_amount_minor: 0,
          },
        ],
        payments: [
          {
            id: 11,
            invoice_id: 2,
            invoice_reference: "INV-1002",
            amount_minor: 80_000,
            payment_date: "2026-11-15",
            method: "Bank Transfer",
          },
        ],
        currency_totals: [
          {
            currency: "AED",
            invoiced_minor: 130_000,
            credited_minor: 0,
            paid_minor: 80_000,
            retention_held_minor: 0,
            balance_due_minor: 50_000,
            open_count: 1,
            overdue_count: 1,
          },
        ],
      }),
    ),
  );

  const user = userEvent.setup();
  renderPortal("statement-token-12345678");

  expect(await screen.findByRole("heading", { name: "Marina Tower LLC" })).toBeVisible();
  expect(screen.getAllByText("INV-1001")[0]).toBeVisible();
  expect(screen.getAllByText("INV-1002")[0]).toBeVisible();
  expect(screen.getByText("Total Billed (AED)")).toBeVisible();
  expect(screen.getByRole("heading", { name: "Recent payments received" })).toBeVisible();

  await user.click(screen.getByRole("tab", { name: /Open & Overdue/i }));
  const ledger = screen.getByRole("table", { name: "Account statement ledger" });
  expect(within(ledger).getByText("INV-1001")).toBeVisible();
  expect(within(ledger).queryByText("INV-1002")).toBeNull();
});

test("public portal enforces OTP gate and unlocks document after verification", async () => {
  let otpHeaderSeen = "";
  server.use(
    http.get(`${base}/public/portal/otp-token-1234567890`, ({ request }) => {
      const otpHeader = request.headers.get("X-Portal-Otp-Session") ?? "";
      otpHeaderSeen = otpHeader;
      if (otpHeader !== "verified-otp-session-token") {
        return HttpResponse.json({
          entity_type: "document",
          otp_required: true,
          otp_verified: false,
          allowed_email_hint: "t***@company.com",
          organization: { name: "Acme UAE LLC", currency: "AED" },
        });
      }
      return HttpResponse.json({
        entity_type: "document",
        otp_required: true,
        otp_verified: true,
        allow_payment: false,
        stripe_enabled: false,
        portal_permissions: {
          can_accept: true,
          can_decline: true,
          can_request_changes: true,
          can_download_pdf: true,
        },
        organization: { name: "Acme UAE LLC", currency: "AED" },
        document: {
          id: 14,
          kind: "quote",
          reference: "QUO-0014",
          revision_number: 2,
          recipient: "Emirates Build Co",
          status: "open",
          issue_date: "2026-12-01",
          due_date: "2026-12-30",
          currency: "AED",
          subtotal_minor: 50_000,
          tax_percent: 5,
          tax_amount_minor: 2_500,
          total_minor: 52_500,
          balance_due_minor: 52_500,
          items_json: "[]",
        },
        quote_responses: [],
      });
    }),
    http.post(`${base}/public/portal/otp-token-1234567890/otp/request`, () =>
      HttpResponse.json({ ok: true, expires_at: "2026-12-30T00:00:00Z" }),
    ),
    http.post(`${base}/public/portal/otp-token-1234567890/otp/verify`, () =>
      HttpResponse.json({
        verified: true,
        otp_session_token: "verified-otp-session-token",
        expires_at: "2026-12-30T00:00:00Z",
      }),
    ),
  );

  const user = userEvent.setup();
  renderPortal("otp-token-1234567890");

  expect(
    await screen.findByText("Verify your email to view this document"),
  ).toBeVisible();
  expect(screen.getByText(/t\*\*\*@company\.com/)).toBeVisible();

  await user.type(screen.getByPlaceholderText("buyer@company.com"), "tariq@company.com");
  await user.click(screen.getByRole("button", { name: "Send verification code" }));

  const codeInput = await screen.findByPlaceholderText("123456");
  await user.type(codeInput, "654321");
  await user.click(screen.getByRole("button", { name: /Verify/i }));

  expect(await screen.findByRole("heading", { name: "QUO-0014" })).toBeVisible();
  expect(otpHeaderSeen).toBe("verified-otp-session-token");
});

test("public portal respects permissions, supports Request changes, and renders approval receipt", async () => {
  let decisionPayload: { decision?: string; reason?: string } = {};
  server.use(
    http.get(`${base}/public/portal/perm-token-1234567890`, () =>
      HttpResponse.json({
        entity_type: "document",
        allow_payment: false,
        stripe_enabled: false,
        portal_permissions: {
          can_accept: true,
          can_decline: false,
          can_request_changes: true,
          can_download_pdf: false,
        },
        organization: { name: "Acme UAE LLC", currency: "AED" },
        document: {
          id: 15,
          kind: "quote",
          reference: "QUO-0015",
          revision_number: 2,
          recipient: "Emirates Build Co",
          status: "open",
          issue_date: "2026-12-01",
          due_date: "2026-12-30",
          currency: "AED",
          subtotal_minor: 100_000,
          tax_percent: 5,
          tax_amount_minor: 5_000,
          total_minor: 105_000,
          balance_due_minor: 105_000,
          items_json: "[]",
        },
        quote_responses: [],
      }),
    ),
    http.post(`${base}/public/portal/perm-token-1234567890/respond`, async ({ request }) => {
      decisionPayload = (await request.json()) as { decision?: string; reason?: string };
      return HttpResponse.json({
        decision: decisionPayload.decision,
        status: "changes_requested",
        receipt_number: "ACK-2026-0001",
      });
    }),
  );

  const user = userEvent.setup();
  renderPortal("perm-token-1234567890");

  expect(await screen.findByRole("heading", { name: "QUO-0015" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Decline quote" })).toBeNull();
  expect(screen.getByRole("button", { name: "Accept Quote" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Request Changes" })).toBeVisible();

  await user.click(screen.getByRole("button", { name: "Request Changes" }));
  await user.type(screen.getByPlaceholderText("Full name"), "Tariq");
  await user.type(
    screen.getByPlaceholderText("Describe the revisions you need..."),
    "Please split phase 2",
  );
  await user.click(screen.getByRole("button", { name: "Submit Change Request" }));

  expect(await screen.findByText(/ACK-2026-0001/)).toBeVisible();
  expect(decisionPayload).toMatchObject({
    decision: "changes_requested",
    reason: "Please split phase 2",
  });
});

test("public portal renders approval confirmation receipt on approved quote", async () => {
  server.use(
    http.get(`${base}/public/portal/approved-token-123456`, () =>
      HttpResponse.json({
        entity_type: "document",
        allow_payment: false,
        stripe_enabled: false,
        organization: { name: "Acme UAE LLC", currency: "AED" },
        document: {
          id: 16,
          kind: "quote",
          reference: "QUO-0016",
          revision_number: 2,
          recipient: "Emirates Build Co",
          status: "approved",
          issue_date: "2026-12-01",
          due_date: "2026-12-30",
          currency: "AED",
          subtotal_minor: 100_000,
          tax_percent: 5,
          tax_amount_minor: 5_000,
          total_minor: 105_000,
          balance_due_minor: 105_000,
          items_json: "[]",
        },
        quote_responses: [
          {
            id: 91,
            document_id: 16,
            decision: "accepted",
            responder_name: "Tariq Al Mansoor",
            responder_email: "",
            reason: "",
            revision_number: 2,
            approval_round: 1,
            receipt_number: "ACK-2026-0099",
            otp_verified: false,
            responded_at: "2026-12-02T10:00:00Z",
          },
        ],
      }),
    ),
  );

  renderPortal("approved-token-123456");

  expect(await screen.findByText("Acceptance confirmation")).toBeVisible();
  expect(screen.getAllByText(/ACK-2026-0099/)[0]).toBeVisible();
  expect(screen.getAllByText(/Tariq Al Mansoor/)[0]).toBeVisible();
});

test("renders auto-calculated line amounts for custom invoice tables including zero, fractional, and multiple tables", async () => {
  server.use(
    http.get(`${base}/public/portal/auto-amount-token-1234`, () =>
      HttpResponse.json({
        entity_type: "document",
        allow_payment: false,
        stripe_enabled: false,
        organization: { name: "Acme UAE LLC", currency: "AED" },
        document: {
          id: 88,
          kind: "invoice",
          reference: "INV-0088",
          recipient: "Marina Client",
          status: "open",
          issue_date: "2026-12-01",
          due_date: "2026-12-30",
          currency: "AED",
          subtotal_minor: 58_334,
          tax_percent: 0,
          tax_amount_minor: 0,
          total_minor: 58_334,
          balance_due_minor: 58_334,
          items_json: JSON.stringify({
            isCustomTable: true,
            label: "Primary Works",
            headers: ["#", "Description", "Qty", "Rate", "Amount"],
            amountColumnIndex: 4,
            quantityColumnIndex: 2,
            rateColumnIndex: 3,
            rows: [
              ["1", "Main installation", "2", "150", ""],
              ["2", "Zero-cost warranty", "1", "0", ""],
              ["3", "Fractional labor", "2.5", "33.335", ""],
              ["4", "Blank spacer", "", "", ""],
            ],
            additional_tables: [
              {
                label: "Additional Works",
                headers: ["Description", "Qty", "Rate", "Amount"],
                amount_column_index: 3,
                quantity_column_index: 1,
                rate_column_index: 2,
                rows: [["Site visit", "2", "100", ""]],
              },
            ],
          }),
        },
      }),
    ),
  );

  renderPortal("auto-amount-token-1234");

  expect(await screen.findByText("INV-0088")).toBeVisible();
  expect(screen.getByText("Primary Works")).toBeVisible();
  expect(screen.getByText("Additional Works")).toBeVisible();
  expect(screen.getByText(/300\.00/)).toBeVisible();
  expect(screen.getByText(/0\.00/)).toBeVisible();
  expect(screen.getByText(/83\.34/)).toBeVisible();
  expect(screen.getAllByText(/200\.00/).length).toBeGreaterThanOrEqual(2);
  // Both tables show their own subtotal (including the last table), while document subtotal stays separate.
  expect(screen.getAllByText("Table subtotal:")).toHaveLength(2);
  expect(screen.getByText(/383\.34/)).toBeVisible();
  expect(screen.getAllByText(/583\.34/).length).toBeGreaterThanOrEqual(2);
});

test("suppresses amount column for hidden columns and rates-only quotes in custom tables", async () => {
  server.use(
    http.get(`${base}/public/portal/rates-only-token-1234`, () =>
      HttpResponse.json({
        entity_type: "document",
        allow_payment: false,
        stripe_enabled: false,
        organization: { name: "Acme UAE LLC", currency: "KWD" },
        document: {
          id: 89,
          kind: "quote",
          reference: "QUO-0089",
          recipient: "Rates Client",
          status: "open",
          issue_date: "2026-12-01",
          due_date: "2026-12-30",
          currency: "KWD",
          subtotal_minor: 0,
          tax_percent: 0,
          tax_amount_minor: 0,
          total_minor: 0,
          balance_due_minor: 0,
          meta_json: JSON.stringify({ quote_pricing_mode: "rates_only" }),
          items_json: JSON.stringify({
            isCustomTable: true,
            headers: ["Description", "Qty", "Rate", "Amount"],
            amountColumnIndex: 3,
            quantityColumnIndex: 1,
            rateColumnIndex: 2,
            rows: [["Cable tray", "10", "5.5", ""]],
          }),
        },
      }),
    ),
  );

  renderPortal("rates-only-token-1234");

  expect(await screen.findByText("QUO-0089")).toBeVisible();
  expect(screen.getByText("Cable tray")).toBeVisible();
  expect(screen.queryByRole("columnheader", { name: "Amount" })).toBeNull();
  expect(screen.queryByText(/55\.000/)).toBeNull();
});
