import { beforeAll, afterAll, afterEach, test, expect } from "vitest";
import { screen, waitFor, within, act } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { DraftStore } from "../../domain/draft-store";
import { toDraft, documentRowSchema } from "./model";
import { coreOrg, coreSetup } from "../../test/core-fixtures";
import { chooseOption, optionLabels } from "../../test/select";
export const doc = {
  id: 8,
  org_id: 21,
  client_id: 4,
  project_id: 5,
  kind: "invoice",
  reference: "INV8",
  recipient: "Legal Client",
  status: "draft",
  issue_date: "2026-10-10",
  due_date: "2026-10-25",
  currency: "KWD",
  items_json: JSON.stringify([
    { description: "Work", quantity: 2, unitPrice: 3.123, type: "standard" },
  ]),
  total_minor: 6246,
  balance_due_minor: 6246,
  meta_json: { unknown: "keep" },
  updated_at: "v1",
};
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  server.resetHandlers();
  localStorage.clear();
});
afterAll(() => server.close());
function handlers(role = "owner") {
  server.use(
    http.get(`${base}/organizations/21/documents/8`, () =>
      HttpResponse.json(doc),
    ),
    http.get(`${base}/organizations/21/documents/8/transitions`, () =>
      HttpResponse.json({
        kind: "invoice",
        status: "draft",
        allowed:
          role === "member"
            ? ["open", "pending_approval"]
            : ["open", "pending_approval", "approved"],
        money_locked: false,
        can_record_payment: false,
      }),
    ),
    http.get(`${base}/organizations/21/tax-rates`, () =>
      HttpResponse.json([{ id: 1, name: "Tax", percent: 5, is_default: 1 }]),
    ),
  );
}
test("member submits directly with concurrency and pending status, adopts reference, resets baseline; disabled modules do not mount", async () => {
  handlers("member");
  let writes = 0,
    payload: Record<string, unknown> | undefined;
  const { user, router } = await coreSetup("/org/21/invoices/8/edit", "member");
  server.use(
    http.put(`${base}/organizations/21/documents/8`, async ({ request }) => {
      writes++;
      payload = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({
        ...doc,
        ...payload,
        reference: "INV8",
        updated_at: "v2",
      });
    }),
  );
  await screen.findByLabelText(/^Client name/);
  await user.click(screen.getByRole("button", { name: "Submit for approval" }));
  await user.click(screen.getByRole("button", { name: "Confirm submission" }));
  await waitFor(() =>
    expect(payload).toMatchObject({
      status: "pending_approval",
      expected_updated_at: "v1",
      currency: "KWD",
      meta_json: { unknown: "keep" },
    }),
  );
  expect(writes).toBe(1);
  await screen.findByText("Document saved.");
  expect(screen.queryByText("Unsaved changes")).toBeNull();
  await act(() => router.navigate("/org/22/invoices"));
  expect(screen.queryByDisplayValue("Legal Client")).toBeNull();
});
test("real draft create retains raw decimal payload, optional project/client, tax and metadata; adopts server id without repeat create", async () => {
  handlers();
  let posts = 0,
    puts = 0,
    payload: Record<string, unknown> | undefined;
  const { user } = await coreSetup("/org/21/invoices/new?clientId=4");
  server.use(
    http.post(`${base}/organizations/21/documents`, async ({ request }) => {
      posts++;
      payload = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({
        ...doc,
        ...payload,
        reference: "INV9",
        updated_at: "v2",
      });
    }),
    http.put(`${base}/organizations/21/documents/8`, async ({ request }) => {
      puts++;
      return HttpResponse.json({
        ...doc,
        ...((await request.json()) as object),
        updated_at: "v3",
      });
    }),
  );
  await waitFor(() =>
    expect(screen.getByLabelText(/^Client name/)).toHaveValue("Legal Client"),
  );
  await user.type(screen.getByLabelText("Item 1 description"), "Precision");
  await user.clear(screen.getByLabelText("Item 1 rate"));
  await user.type(screen.getByLabelText("Item 1 rate"), "1.2345");
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Document saved.");
  expect(payload).toMatchObject({
    client_id: 4,
    status: "draft",
    tax_percent: 5,
    items: [{ description: "Precision", unit_price: 1.2345 }],
  });
  await user.type(screen.getByLabelText("Notes"), "x");
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(puts).toBe(1));
  expect(posts).toBe(1);
});
test("corrupt local draft can be discarded and conflict retains entered values", async () => {
  handlers();
  localStorage.setItem("solohq.draft.v1:7:21:invoice:8", "bad");
  const { user } = await coreSetup("/org/21/invoices/8/edit");
  server.use(
    http.put(`${base}/organizations/21/documents/8`, () =>
      HttpResponse.json(
        {
          detail:
            "This document was changed by someone else. Reload it and try again.",
        },
        { status: 409 },
      ),
    ),
  );
  await screen.findByText(/local draft could not be read/);
  await user.click(
    screen.getByRole("button", { name: "Discard unreadable draft" }),
  );
  await screen.findByLabelText("Notes");
  await user.type(screen.getByLabelText("Notes"), "Keep work");
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText(/changed by someone else/);
  expect(screen.getByLabelText("Notes")).toHaveValue("Keep work");
  expect(
    screen.getByRole("button", { name: "Reload latest document" }),
  ).toBeVisible();
});
test("module boundary blocks document queries before feature mounting", async () => {
  let reads = 0;
  server.use(
    http.get(`${base}/organizations/21/documents`, () => {
      reads++;
      return HttpResponse.json([]);
    }),
  );
  await coreSetup("/org/21/invoices", "owner", ["clients"]);
  await screen.findByText("This page is unavailable in your workspace.");
  expect(reads).toBe(0);
});
test("invoice detail payments round to currency minor units; refresh server balance and removal without optimistic updates", async () => {
  let invoice = { ...doc, status: "approved" },
    payments: object[] = [],
    body: Record<string, unknown> | undefined;
  server.use(
    http.get(`${base}/organizations/21/documents/8`, () =>
      HttpResponse.json(invoice),
    ),
    http.get(`${base}/organizations/21/documents/8/transitions`, () =>
      HttpResponse.json({
        kind: "invoice",
        status: "approved",
        allowed: ["overdue", "void"],
        money_locked: true,
        can_record_payment: true,
      }),
    ),
    http.get(`${base}/organizations/21/invoices/8/payments`, () =>
      HttpResponse.json(payments),
    ),
    http.post(
      `${base}/organizations/21/invoices/8/payments`,
      async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        payments = [
          {
            id: 1,
            invoice_id: 8,
            amount: 1.235,
            amount_minor: 1235,
            payment_date: "2026-10-10",
            method: "Cash",
          },
        ];
        invoice = { ...invoice, balance_due_minor: 5011 };
        return HttpResponse.json(payments[0]);
      },
    ),
    http.delete(`${base}/organizations/21/payments/1`, () => {
      payments = [];
      invoice = { ...invoice, balance_due_minor: 6246 };
      return new HttpResponse(null, { status: 204 });
    }),
  );
  // The payment history is a related list; ?tab=related opens it directly.
  const { user } = await coreSetup("/org/21/invoices/8?tab=related", "owner", [
    "invoices",
    "payments",
    "clients",
    "projects",
  ]);
  await user.click(
    await screen.findByRole("button", { name: "Record payment" }),
  );
  expect(screen.getByLabelText(/^Payment amount/)).toHaveValue("6.246");
  await user.clear(screen.getByLabelText(/^Payment amount/));
  await user.type(screen.getByLabelText(/^Payment amount/), "1.2345");
  await chooseOption(user, screen.getByLabelText("Payment method"), "Cash");
  await user.click(screen.getByRole("button", { name: "Save payment" }));
  await waitFor(() =>
    expect(body).toMatchObject({ amount: 1.235, method: "Cash" }),
  );
  // Payment rows use the shared RowActions kebab; "Remove payment" is now a menu item.
  await user.click(
    await screen.findByRole("button", { name: /^Actions for .* payment/ }),
  );
  await user.click(screen.getByRole("menuitem", { name: "Remove payment" }));
  await user.click(
    within(screen.getByRole("alertdialog")).getByRole("button", {
      name: "Confirm removal",
    }),
  );
  await waitFor(() => expect(screen.queryByText("Cash")).toBeNull());
});
test("failed update after a successful save keeps newly entered values and persisted identity", async () => {
  handlers();
  let writes = 0;
  const { user } = await coreSetup("/org/21/invoices/8/edit");
  server.use(
    http.put(`${base}/organizations/21/documents/8`, async ({ request }) => {
      writes++;
      if (writes === 2)
        return HttpResponse.json({ detail: "failure" }, { status: 503 });
      return HttpResponse.json({
        ...doc,
        ...((await request.json()) as object),
        updated_at: "v2",
      });
    }),
  );
  await screen.findByLabelText("Notes");
  await user.type(screen.getByLabelText("Notes"), "First");
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Document saved.");
  await user.type(screen.getByLabelText("Notes"), " second unsaved");
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText(/temporarily unavailable/);
  expect(screen.getByLabelText("Notes")).toHaveValue("First second unsaved");
  expect(writes).toBe(2);
});
test("issued invoice has locked financial controls and detail status contains current plus server choices", async () => {
  handlers();
  server.use(
    http.get(`${base}/organizations/21/documents/8`, () =>
      HttpResponse.json({ ...doc, status: "approved" }),
    ),
    http.get(`${base}/organizations/21/documents/8/transitions`, () =>
      HttpResponse.json({
        kind: "invoice",
        status: "approved",
        allowed: ["overdue", "void"],
        money_locked: true,
        can_record_payment: true,
      }),
    ),
  );
  const { user } = await coreSetup("/org/21/invoices/8/edit");
  expect(await screen.findByLabelText(/^Client name/)).toBeDisabled();
  expect(screen.getByLabelText("Item 1 rate")).toBeDisabled();
  expect(screen.getByLabelText("Notes")).toBeEnabled();
  const status = screen.getByLabelText("Document status");
  await waitFor(() => expect(status).toBeEnabled());
  // The status is a searchable combobox: the allowed transitions are its listbox options.
  await waitFor(async () =>
    expect(await optionLabels(user, status)).toEqual([
      "approved",
      "overdue",
      "void",
    ]),
  );
  await user.type(screen.getByLabelText("Notes"), "draft changes");
  expect(status).toBeDisabled();
});
test("duplicate starts a new draft with original nested settings and fresh dates/reference and leaves original query intact", async () => {
  handlers();
  const { user } = await coreSetup("/org/21/invoices/8/edit?duplicate=1");
  await screen.findByLabelText(/^Client name/);
  expect(screen.getByLabelText("Reference")).toHaveValue("");
  expect(screen.getByLabelText("Item 1 rate")).toHaveValue("3.123");
  expect(screen.getByRole("button", { name: "Save draft" })).toBeEnabled();
  await user.clear(screen.getByLabelText("Item 1 rate"));
  await user.type(screen.getByLabelText("Item 1 rate"), "9");
  expect(doc.items_json).toContain("3.123");
});
test("selecting a saved client immediately fills source recipient and display metadata", async () => {
  handlers();
  const { user } = await coreSetup("/org/21/quotes/new");
  let payload: Record<string, unknown> | undefined;
  server.use(
    http.post(`${base}/organizations/21/documents`, async ({ request }) => {
      payload = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ ...doc, ...payload, kind: "quote" });
    }),
  );
  // The saved-client filter box + native select became one searchable combobox.
  await user.click(await screen.findByRole("combobox", { name: "Saved client" }));
  await user.click(await screen.findByRole("option", { name: /^Legal Client/ }));
  expect(screen.getByLabelText(/^Client name/)).toHaveValue("Legal Client");
  expect(screen.getByLabelText("Client email")).toHaveValue(
    "client@example.test",
  );
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() =>
    expect(payload).toMatchObject({
      client_id: 4,
      recipient: "Legal Client",
      meta_json: { client_display_name: "Short Client" },
    }),
  );
});

test("server validation maps a safe field error to the editable recipient", async () => {
  handlers();
  const { user } = await coreSetup("/org/21/invoices/8/edit");
  server.use(
    http.put(`${base}/organizations/21/documents/8`, () =>
      HttpResponse.json(
        {
          detail: [
            {
              loc: ["body", "recipient"],
              type: "string_too_short",
              msg: "secret backend text",
              input: "secret",
            },
          ],
        },
        { status: 422 },
      ),
    ),
  );
  await screen.findByLabelText(/^Client name/);
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Enter a longer value.");
  expect(screen.getByLabelText(/^Client name/)).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  expect(screen.queryByText("secret backend text")).toBeNull();
});

test("stale draft restoration retains the original concurrency version and does not overwrite the server automatically", async () => {
  handlers();
  const local = toDraft(documentRowSchema.parse(doc), "USD");
  local.notes = "Recovered work";
  new DraftStore(
    localStorage,
    { userId: 7, orgId: 21, kind: "invoice", documentId: 8 },
    () => true,
  ).save(local, "older-version");
  let payload: Record<string, unknown> | undefined;
  const { user } = await coreSetup("/org/21/invoices/8/edit");
  server.use(
    http.put(`${base}/organizations/21/documents/8`, async ({ request }) => {
      payload = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ detail: "Conflict" }, { status: 409 });
    }),
  );
  await screen.findByText(/original version is retained/);
  expect(screen.getByLabelText("Notes")).toHaveValue("");
  expect(payload).toBeUndefined();
  await user.click(screen.getByRole("button", { name: "Restore local draft" }));
  expect(screen.getByLabelText("Notes")).toHaveValue("Recovered work");
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() =>
    expect(payload).toMatchObject({
      notes: "Recovered work",
      expected_updated_at: "older-version",
    }),
  );
  await screen.findByText(/changed by someone else/);
  expect(screen.getByLabelText("Notes")).toHaveValue("Recovered work");
});
test("saving one item mode preserves the inactive editor data for deliberate switching", async () => {
  handlers();
  const { user } = await coreSetup(
    "/org/21/invoices/8/edit",
    "owner",
    ["clients", "projects", "invoices", "quotes"],
    { ...coreOrg, meta_json: { ...coreOrg.meta_json, features: { milestone_billing: true } } },
  );
  server.use(
    http.put(`${base}/organizations/21/documents/8`, async ({ request }) => {
      const payload = (await request.json()) as Record<string, unknown>;
      const table = payload.custom_table as Record<string, unknown>;
      return HttpResponse.json({
        ...doc,
        ...payload,
        items_json: JSON.stringify({
          isCustomTable: true,
          ...Object.fromEntries(
            Object.entries(table).map(([k, v]) => [
              k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()),
              v,
            ]),
          ),
        }),
        updated_at: "v2",
      });
    }),
  );
  await screen.findByLabelText("Item 1 rate");
  // The hidden "Use custom tables" checkbox was removed; the visible format toggle is the control.
  await user.click(screen.getByRole("button", { name: "Multi-Column BOQ" }));
  await user.type(
    screen.getByLabelText("Row 1 Item description"),
    "Custom work",
  );
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Document saved.");
  await user.click(screen.getByRole("button", { name: "Simple Items" }));
  expect(screen.getByLabelText("Item 1 rate")).toHaveValue("3.123");
  await user.click(screen.getByRole("button", { name: "Multi-Column BOQ" }));
  expect(screen.getByLabelText("Row 1 Item description")).toHaveValue(
    "Custom work",
  );
});
test("quote validity presets preserve entered payment wording and positive retention supplies a release date", async () => {
  handlers();
  const { user } = await coreSetup(
    "/org/21/quotes/new",
    "owner",
    ["clients", "projects", "invoices", "quotes"],
    { ...coreOrg, meta_json: { ...coreOrg.meta_json, features: { milestone_billing: true } } },
  );
  await screen.findByLabelText("Payment terms");
  await user.clear(screen.getByLabelText("Payment terms"));
  await user.type(
    screen.getByLabelText("Payment terms"),
    "Agreed quote wording",
  );
  // The validity pills became a "Validity period" preset select (document-editor redesign).
  await chooseOption(
    user,
    screen.getByRole("combobox", { name: "Validity period" }),
    "7 days",
  );
  expect(screen.getByLabelText("Payment terms")).toHaveValue(
    "Agreed quote wording",
  );
  // Progressive billing unlocks retention on quotes; clear the release date and confirm positive percent refills it.
  await user.clear(screen.getByLabelText("Retention release date"));
  await user.clear(screen.getByLabelText("Retention percent"));
  await user.type(screen.getByLabelText("Retention percent"), "5");
  expect(screen.getByLabelText("Retention release date")).not.toHaveValue("");
});

test("quotes hide retention controls and Multi-Column BOQ when progressive billing is disabled", async () => {
  handlers();
  await coreSetup("/org/21/quotes/new", "owner", ["clients", "quotes"]);
  await screen.findByLabelText("Payment terms");
  expect(screen.queryByLabelText("Retention percent")).toBeNull();
  expect(screen.queryByRole("button", { name: "Add retention" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Multi-Column BOQ" })).toBeNull();
});
test("viewer custom grid disables keyboard resize along with form controls", async () => {
  handlers();
  server.use(
    http.get(`${base}/organizations/21/documents/8`, () =>
      HttpResponse.json({
        ...doc,
        items_json: JSON.stringify({
          isCustomTable: true,
          headers: ["Description", "Amount"],
          rows: [["Work", "2"]],
          amountColumnIndex: 1,
        }),
      }),
    ),
  );
  await coreSetup("/org/21/invoices/8/edit", "viewer");
  const slider = await screen.findByRole("slider", { name: "Resize column 1" });
  expect(slider).toHaveAttribute("tabindex", "-1");
});
test("preview failure does not replace an unfinished saved-PDF retry step", async () => {
  handlers();
  server.use(
    http.get(
      "*/fonts/documents/Inter.ttf",
      () => new HttpResponse(new Uint8Array([0, 1, 2])),
    ),
    http.put(`${base}/organizations/21/documents/8`, async ({ request }) =>
      HttpResponse.json({
        ...doc,
        ...((await request.json()) as object),
        updated_at: "v2",
      }),
    ),
    http.patch(`${base}/organizations/21/documents/8/status`, () =>
      HttpResponse.json({ ...doc, status: "approved", updated_at: "v3" }),
    ),
  );
  const { user } = await coreSetup("/org/21/invoices/8/edit");
  await screen.findByLabelText(/^Client name/);
  await user.click(screen.getByRole("button", { name: "Save & issue" }));
  await user.click(screen.getByRole("button", { name: "Confirm issue" }));
  await screen.findByRole("button", { name: "Retry PDF creation and upload" });
  await user.click(screen.getByRole("button", { name: "Preview PDF" }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Preview PDF" })).toBeEnabled(),
  );
  expect(
    screen.getByRole("button", { name: "Retry PDF creation and upload" }),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
});
test("editor duplication copies current notes into a fresh persisted identity", async () => {
  handlers();
  server.use(
    http.get(`${base}/organizations/21/documents/8`, () =>
      HttpResponse.json({ ...doc, status: "approved" }),
    ),
    http.get(`${base}/organizations/21/documents/8/transitions`, () =>
      HttpResponse.json({
        kind: "invoice",
        status: "approved",
        allowed: ["void"],
        money_locked: true,
        can_record_payment: true,
      }),
    ),
  );
  let payload: Record<string, unknown> | undefined;
  const { user } = await coreSetup("/org/21/invoices/8/edit");
  server.use(
    http.post(`${base}/organizations/21/documents`, async ({ request }) => {
      payload = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({
        ...doc,
        ...payload,
        id: 10,
        reference: "INV10",
        updated_at: "v2",
      });
    }),
  );
  await screen.findByLabelText("Notes");
  await user.type(screen.getByLabelText("Notes"), "Copy current notes");
  await user.click(
    screen.getByRole("button", { name: "Duplicate as new draft" }),
  );
  expect(screen.getByLabelText("Reference")).toHaveValue("");
  expect(screen.getByLabelText("Notes")).toHaveValue("Copy current notes");
  expect(screen.getByLabelText("Item 1 rate")).toBeEnabled();
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() =>
    expect(payload).toMatchObject({
      notes: "Copy current notes",
      status: "draft",
      reference: "",
      expected_updated_at: null,
    }),
  );
});
test("document list search retains legal-name matching while displaying the saved short name", async () => {
  handlers();
  const { user, queryClient } = await coreSetup("/org/21/invoices");
  server.use(
    http.get(`${base}/organizations/21/documents`, () =>
      HttpResponse.json([
        { ...doc, meta_json: { client_display_name: "Short Client" } },
      ]),
    ),
  );
  await queryClient.invalidateQueries();
  // The name is also an option of the client filter, so look inside the table.
  const table = await screen.findByRole("table");
  await within(table).findByText("Short Client");
  await user.type(
    screen.getByRole("searchbox", { name: "Search Invoices" }),
    "Legal Client",
  );
  expect(within(table).getByText("Short Client")).toBeVisible();
});
test("viewer keyboard save and direct form submission never send a document write", async () => {
  handlers();
  let writes = 0;
  server.use(
    http.put(`${base}/organizations/21/documents/8`, () => {
      writes++;
      return HttpResponse.json({ ...doc, updated_at: "v2" });
    }),
  );
  const { user } = await coreSetup("/org/21/invoices/8/edit", "viewer");
  const input = await screen.findByLabelText(/^Client name/);
  await user.keyboard("{Control>}s{/Control}");
  await act(async () => {
    input
      .closest("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  expect(writes).toBe(0);
  expect(screen.queryByText("Document saved.")).toBeNull();
});

test("explicit Flutter draft import never previews before attestation, preserves legacy storage and recovers scoped local work without server save", async () => {
  handlers();
  const legacy = {
    ...toDraft(documentRowSchema.parse(doc), "KWD"),
    notes: "Private Flutter work",
  };
  const rawDoc = (await import("../../domain/document")).draftToJson(legacy);
  rawDoc.issue_date = "2026-10-10T00:00:00.000";
  rawDoc.due_date = "2026-10-25T00:00:00.000";
  const key = "flutter.invoice_draft:21:8",
    raw = JSON.stringify(
      JSON.stringify({
        saved_at: "2026-10-11T00:00:00.000Z",
        base_updated_at: "v1",
        doc: rawDoc,
      }),
    );
  localStorage.setItem(key, raw);
  let writes = 0;
  server.use(
    http.put(`${base}/organizations/21/documents/8`, () => {
      writes++;
      return HttpResponse.json(doc);
    }),
  );
  const { user } = await coreSetup("/org/21/invoices/8/edit");
  await screen.findByLabelText("Notes");
  expect(screen.getByLabelText("Notes")).toHaveValue("");
  await user.click(
    screen.getByRole("button", { name: "More document actions" }),
  );
  await user.click(screen.getByRole("menuitem", { name: /^Import Flutter draft/ }));
  expect(await screen.findByRole("alertdialog")).not.toHaveTextContent(
    "Private Flutter work",
  );
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.getByLabelText("Notes")).toHaveValue("");
  expect(localStorage.getItem(key)).toBe(raw);
  expect(localStorage.getItem("solohq.draft.v1:7:21:invoice:8")).toBeNull();
  await user.click(
    screen.getByRole("button", { name: "More document actions" }),
  );
  await user.click(screen.getByRole("menuitem", { name: /^Import Flutter draft/ }));
  await user.click(
    screen.getByRole("button", { name: "This draft belongs to me — import" }),
  );
  await user.click(
    await screen.findByRole("button", { name: "Restore local draft" }),
  );
  expect(screen.getByLabelText("Notes")).toHaveValue("Private Flutter work");
  expect(writes).toBe(0);
  expect(localStorage.getItem(key)).toBe(raw);
});

test("Flutter import waits while current editor has unsaved changes, preserving the active local draft", async () => {
  handlers();
  const { user } = await coreSetup("/org/21/invoices/8/edit");
  await user.type(await screen.findByLabelText("Notes"), "Active edits");
  // The import now lives in the "More document actions" menu; unsaved edits disable it and say why.
  await user.click(
    screen.getByRole("button", { name: "More document actions" }),
  );
  const item = screen.getByRole("menuitem", { name: /^Import Flutter draft/ });
  expect(item).toHaveAttribute("aria-disabled", "true");
  expect(item).toHaveTextContent("Save or discard your current changes first.");
});

test("document page displays linked payment application origin badge when meta_json has payment_application_id", async () => {
  const payAppDoc = {
    ...doc,
    id: 99,
    reference: "INV-99",
    meta_json: {
      payment_application_id: 12,
      payment_application_ref: "APP-001",
    },
  };

  server.use(
    http.get(`${base}/organizations/21/documents/99`, () =>
      HttpResponse.json(payAppDoc),
    ),
    http.get(`${base}/organizations/21/documents/99/transitions`, () =>
      HttpResponse.json({
        kind: "invoice",
        status: "draft",
        allowed: ["open", "pending_approval", "approved"],
        money_locked: false,
        can_record_payment: false,
      }),
    ),
  );

  await coreSetup(
    "/org/21/invoices/99",
    "member",
    ["clients", "projects", "invoices", "quotes", "payment_applications"],
  );

  const badge = await screen.findByText(/Generated from Payment Application #12/i);
  expect(badge).toBeVisible();

  const link = screen.getByRole("link", {
    name: /Generated from Payment Application #12/i,
  });
  expect(link).toHaveAttribute("href", "/org/21/payment-applications/12");
});

test("historical payment application origin badge stays visible as read-only text when payment_applications is disabled", async () => {
  const payAppDoc = {
    ...doc,
    id: 99,
    kind: "invoice",
    reference: "INV-PA-12",
    status: "draft",
    meta_json: {
      payment_application_id: 12,
      payment_application_ref: "APP-001",
    },
  };

  server.use(
    http.get(`${base}/organizations/21/documents/99`, () =>
      HttpResponse.json(payAppDoc),
    ),
    http.get(`${base}/organizations/21/documents/99/transitions`, () =>
      HttpResponse.json({
        kind: "invoice",
        status: "draft",
        allowed: ["open"],
        money_locked: false,
        can_record_payment: false,
      }),
    ),
  );

  await coreSetup("/org/21/invoices/99", "member", ["clients", "invoices"]);

  expect(
    await screen.findByText(/Generated from Payment Application #12/i),
  ).toBeVisible();
  expect(
    screen.queryByRole("link", { name: /Generated from Payment Application #12/i }),
  ).toBeNull();
});

