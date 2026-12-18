import { beforeAll, afterAll, afterEach, test, expect, vi } from "vitest";
import { screen, waitFor, act, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server, gate } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import { documentsApi } from "../../api/documents";
const record = (id: number) => ({
  id,
  org_id: 21,
  kind: "invoice",
  reference: `INV${id}`,
  recipient: "Client",
  status: "approved",
  issue_date: "2026-10-10",
  currency: "KWD",
  items_json: "[]",
  total_minor: id === 8 ? 6246 : 10000,
  balance_due_minor: id === 8 ? 6246 : 10000,
  storage_key: `invoice-${id}.pdf`,
  meta_json: {},
  updated_at: "v1",
});
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  server.resetHandlers();
  localStorage.clear();
  vi.restoreAllMocks();
});
afterAll(() => server.close());
function handlers() {
  server.use(
    http.get(`${base}/organizations/21/documents/:id`, ({ params }) =>
      HttpResponse.json(record(Number(params.id))),
    ),
    http.get(`${base}/organizations/21/documents/:id/transitions`, () =>
      HttpResponse.json({
        kind: "invoice",
        status: "approved",
        allowed: ["void"],
        money_locked: true,
        can_record_payment: true,
      }),
    ),
    http.get(`${base}/organizations/21/invoices/:id/payments`, () =>
      HttpResponse.json([]),
    ),
  );
}
test("cached invoice navigation closes a pristine payment dialog and resets defaults on B and back to A", async () => {
  handlers();
  let payment: { id: string; body: unknown } | undefined;
  server.use(
    http.post(
      `${base}/organizations/21/invoices/:id/payments`,
      async ({ params, request }) => {
        payment = { id: String(params.id), body: await request.json() };
        return HttpResponse.json({
          id: 1,
          invoice_id: Number(params.id),
          amount: 10,
          amount_minor: 10000,
          payment_date: "2026-10-10",
          method: "Bank Transfer",
          notes: "",
        });
      },
    ),
  );
  const { user, router } = await coreSetup("/org/21/invoices/9", "owner", [
    "invoices",
    "payments",
  ]);
  await screen.findByRole("heading", { name: "INV9" });
  await act(() => router.navigate("/org/21/invoices/8"));
  await user.click(
    await screen.findByRole("button", { name: "Record payment" }),
  );
  expect(screen.getByLabelText("Payment amount")).toHaveValue("6.246");
  await act(() => router.navigate("/org/21/invoices/9"));
  await screen.findByRole("heading", {
    name: "INV9",
    hidden: true,
  });
  expect(screen.queryByRole("dialog", { name: "Record payment" })).toBeNull();
  await act(() => router.navigate(-1));
  await user.click(
    await screen.findByRole("button", { name: "Record payment" }),
  );
  expect(screen.getByLabelText("Payment amount")).toHaveValue("6.246");
  await user.click(screen.getByRole("button", { name: "Close dialog" }));
  await act(() => router.navigate("/org/21/invoices/9"));
  await user.click(
    await screen.findByRole("button", { name: "Record payment" }),
  );
  expect(screen.getByLabelText("Payment amount")).toHaveValue("10.000");
  expect(screen.getByLabelText("Payment notes")).toHaveValue("");
  await user.click(screen.getByRole("button", { name: "Save payment" }));
  await waitFor(() =>
    expect(payment).toMatchObject({ id: "9", body: { amount: 10, notes: "" } }),
  );
});
test("a stored PDF for A resolving after cached navigation to B cannot open under B", async () => {
  handlers();
  const release = gate<void>(),
    finished = gate<void>();
  let requested = false;
  server.use(
    http.get(`${base}/organizations/21/documents/8/pdf`, async () => {
      requested = true;
      await release.promise;
      return new HttpResponse("%PDF-fixture", {
        headers: { "Content-Type": "application/pdf" },
      });
    }),
  );
  const original = documentsApi.downloadPdf;
  vi.spyOn(documentsApi, "downloadPdf").mockImplementation(async (...args) => {
    try {
      return await original(...args);
    } finally {
      finished.resolve();
    }
  });
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:old-invoice");
  const { user, router } = await coreSetup("/org/21/invoices/9", "owner", [
    "invoices",
    "payments",
  ]);
  await screen.findByRole("heading", { name: "INV9" });
  await act(() => router.navigate("/org/21/invoices/8"));
  await user.click(await screen.findByRole("button", { name: "View PDF" }));
  await waitFor(() => expect(requested).toBe(true));
  await act(() => router.navigate("/org/21/invoices/9"));
  await screen.findByRole("heading", { name: "INV9" });
  await act(async () => {
    release.resolve();
    await finished.promise;
  });
  expect(screen.queryByRole("dialog", { name: "Saved PDF" })).toBeNull();
  expect(screen.queryByTitle("Document PDF")).toBeNull();
  expect(screen.getByRole("button", { name: "View PDF" })).toBeEnabled();
});

test("quotation lifecycle supports issuing, creating revisions, and comparing revisions", async () => {
  let issuedCalled = false;
  let revisionCreated = false;
  const quoteDoc = (status: string, rev: number) => ({
    id: 30,
    org_id: 21,
    kind: "quote",
    reference: "QUO-0030",
    quote_family_id: 30,
    revision_number: rev,
    is_latest_revision: true,
    recipient: "Client Co",
    status,
    issue_date: "2026-12-01",
    due_date: "2026-12-30",
    currency: "AED",
    items_json: "[]",
    total_minor: 10000,
    balance_due_minor: 10000,
    meta_json: {},
    updated_at: "v1",
  });

  server.use(
    http.get(`${base}/organizations/21/tax-rates`, () =>
      HttpResponse.json([]),
    ),
    http.get(`${base}/organizations/21/documents/30`, () =>
      HttpResponse.json(quoteDoc(issuedCalled ? "changes_requested" : "draft", 1)),
    ),
    http.get(`${base}/organizations/21/documents/30/transitions`, () =>
      HttpResponse.json({
        kind: "quote",
        status: issuedCalled ? "changes_requested" : "draft",
        allowed: issuedCalled ? ["open"] : ["open"],
        money_locked: issuedCalled,
        can_record_payment: false,
      }),
    ),
    http.get(`${base}/organizations/21/documents/30/communications`, () =>
      HttpResponse.json({
        share_links: [],
        deliveries: [],
        quote_responses: [],
      }),
    ),
    http.get(`${base}/organizations/21/documents/30/activity`, () =>
      HttpResponse.json({ entries: [] }),
    ),
    http.post(`${base}/organizations/21/quotes/30/issue`, () => {
      issuedCalled = true;
      return HttpResponse.json(quoteDoc("open", 1));
    }),
    http.post(`${base}/organizations/21/quotes/30/revisions`, () => {
      revisionCreated = true;
      return HttpResponse.json({ ...quoteDoc("draft", 2), id: 31 }, { status: 201 });
    }),
    http.get(`${base}/organizations/21/quotes/:id/revisions`, () =>
      HttpResponse.json({
        quote_family_id: 30,
        revisions: [
          {
            ...quoteDoc("superseded", 1),
            id: 30,
            is_latest_revision: false,
            total_minor: 10000,
            issued_at: "2026-12-01T10:00:00Z",
          },
          {
            ...quoteDoc("changes_requested", 2),
            id: 31,
            is_latest_revision: true,
            total_minor: 12000,
            issued_at: "2026-12-02T10:00:00Z",
          },
        ],
        responses: [
          {
            id: 5,
            document_id: 30,
            revision_number: 1,
            approval_round: 1,
            decision: "changes_requested",
            responder_name: "Tariq",
            reason: "Add training day",
            receipt_number: "ACK-2026-0005",
            otp_verified: false,
            responded_at: "2026-12-01T12:00:00Z",
          },
        ],
      }),
    ),
    http.get(`${base}/organizations/21/quotes/:id/revisions/compare`, () =>
      HttpResponse.json({
        from_revision: 1,
        to_revision: 2,
        from_document: { ...quoteDoc("superseded", 1), id: 30, total_minor: 10000 },
        to_document: { ...quoteDoc("changes_requested", 2), id: 31, total_minor: 12000 },
        subtotal_delta_minor: 2000,
        tax_delta_minor: 0,
        total_delta_minor: 2000,
        items: [
          {
            index: 0,
            change: "added",
            from: null,
            to: { description: "On-site training", total: 20 },
          },
        ],
      }),
    ),
    http.get(`${base}/organizations/21/documents/31`, () =>
      HttpResponse.json({ ...quoteDoc("draft", 2), id: 31 }),
    ),
    http.get(`${base}/organizations/21/documents/31/transitions`, () =>
      HttpResponse.json({
        kind: "quote",
        status: "draft",
        allowed: ["open"],
        money_locked: false,
        can_record_payment: false,
      }),
    ),
    http.get(`${base}/organizations/21/documents/31/communications`, () =>
      HttpResponse.json({ share_links: [], deliveries: [], quote_responses: [] }),
    ),
    http.get(`${base}/organizations/21/documents/31/activity`, () =>
      HttpResponse.json({ entries: [] }),
    ),
  );

  const { user } = await coreSetup("/org/21/quotes/30", "owner", ["quotes", "invoices"]);
  expect(await screen.findByRole("heading", { name: "QUO-0030" })).toBeVisible();

  await user.click(screen.getByRole("button", { name: "Issue quotation" }));
  await waitFor(() => expect(issuedCalled).toBe(true));

  await user.click(screen.getByRole("tab", { name: "Revisions" }));
  expect(await screen.findByText("Revision History")).toBeVisible();
  expect(await screen.findByText("On-site training")).toBeVisible();
  expect(screen.getByText(/Add training day/)).toBeVisible();

  await user.click(await screen.findByRole("button", { name: "Create revision" }));
  await waitFor(() => expect(revisionCreated).toBe(true));
});

test("quotation supports manual customer decision recording and commercial ownership updates", async () => {
  let manualPayload: Record<string, unknown> = {};
  let commercialPayload: Record<string, unknown> = {};
  server.use(
    http.get(`${base}/organizations/21/tax-rates`, () => HttpResponse.json([])),
    http.get(`${base}/organizations/21/members`, () =>
      HttpResponse.json([{ user_id: 7, email: "owner@test", display_name: "Amina", role: "owner" }]),
    ),
    http.get(`${base}/organizations/21/documents/40`, () =>
      HttpResponse.json({
        ...record(40),
        kind: "quote",
        reference: "QUO-0040",
        status: "open",
        revision_number: 1,
        is_latest_revision: true,
      }),
    ),
    http.get(`${base}/organizations/21/documents/40/transitions`, () =>
      HttpResponse.json({
        kind: "quote",
        status: "open",
        allowed: ["approved", "rejected", "changes_requested", "withdrawn"],
        money_locked: true,
        can_record_payment: false,
      }),
    ),
    http.get(`${base}/organizations/21/documents/40/communications`, () =>
      HttpResponse.json({ share_links: [], deliveries: [], quote_responses: [] }),
    ),
    http.get(`${base}/organizations/21/documents/40/activity`, () =>
      HttpResponse.json({ entries: [] }),
    ),
    http.post(`${base}/organizations/21/quotes/40/manual-decision`, async ({ request }) => {
      manualPayload = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({
        ...record(40),
        kind: "quote",
        reference: "QUO-0040",
        status: "approved",
      });
    }),
    http.patch(`${base}/organizations/21/quotes/40/commercial`, async ({ request }) => {
      commercialPayload = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({
        ...record(40),
        kind: "quote",
        reference: "QUO-0040",
        status: "open",
        commercial_stage: "under_negotiation",
      });
    }),
  );

  const { user } = await coreSetup("/org/21/quotes/40", "owner", ["quotes", "invoices"]);
  expect(await screen.findByRole("heading", { name: "QUO-0040" })).toBeVisible();

  await user.click(screen.getByRole("button", { name: "Save commercial details" }));
  await waitFor(() => expect(commercialPayload).toHaveProperty("commercial_stage"));

  await user.click(screen.getByRole("button", { name: "Record decision" }));
  const dialog = await screen.findByRole("dialog", {
    name: "Record manual customer decision",
  });
  await user.type(
    dialog.querySelector('input[placeholder="Tariq Al Mansoor"]') as HTMLInputElement,
    "Tariq",
  );
  await user.click(within(dialog).getByRole("button", { name: "Record decision" }));
  await waitFor(() => expect(manualPayload).toMatchObject({ responder_name: "Tariq" }));
});
