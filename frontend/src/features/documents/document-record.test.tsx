import { beforeAll, afterAll, afterEach, test, expect } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";

// Record page (design-standard 4.2 / 5): highlights, Path and header actions come from the loaded
// document and the server transitions endpoint. Activity is omitted because no history source is loaded.
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  server.resetHandlers();
  localStorage.clear();
});
afterAll(() => server.close());

type Kind = "quote" | "invoice";
const record = (kind: Kind, fields: Record<string, unknown> = {}) => ({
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
});
function handlers(
  kind: Kind,
  fields: Record<string, unknown> = {},
  allowed: string[] = [],
) {
  const row = record(kind, fields);
  server.use(
    http.get(`${base}/organizations/21/tax-rates`, () => HttpResponse.json([])),
    http.get(`${base}/organizations/21/documents/8`, () =>
      HttpResponse.json(row),
    ),
    http.get(`${base}/organizations/21/documents/8/transitions`, () =>
      HttpResponse.json({
        kind,
        status: row.status,
        allowed,
        money_locked: row.status !== "draft",
        can_record_payment: false,
      }),
    ),
    http.get(`${base}/organizations/21/invoices/8/payments`, () =>
      HttpResponse.json([]),
    ),
  );
  return row;
}

test("highlights list the key fields with a readable status and breadcrumb back to the list", async () => {
  handlers("invoice", {
    status: "pending_approval",
    project: "Office fit-out",
    due_date: "2026-10-25",
  });
  await coreSetup("/org/21/invoices/8", "owner", ["invoices", "payments"]);
  await screen.findByRole("heading", { name: "DOC-8" });
  const summary = screen.getByRole("region", { name: "DOC-8 summary" });
  for (const label of [
    "Client",
    "Project",
    "Issue date",
    "Due date",
    "Total",
    "Balance due",
    "Retention",
  ])
    expect(within(summary).getByText(label)).toBeVisible();
  expect(within(summary).getByText("Pending approval")).toBeVisible();
  expect(within(summary).getByText("Client Eight")).toBeVisible();
  expect(within(summary).getByText("KWD 12.345")).toBeVisible();
  expect(
    within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByRole(
      "link",
      { name: "Invoices" },
    ),
  ).toHaveAttribute("href", "/org/21/invoices");
});

test("quote highlights say Valid until and omit invoice-only balance fields", async () => {
  handlers("quote", { due_date: "2026-11-30" });
  await coreSetup("/org/21/quotes/8");
  const summary = await screen.findByRole("region", { name: "DOC-8 summary" });
  expect(within(summary).getByText("Valid until")).toBeVisible();
  expect(within(summary).queryByText("Balance due")).toBeNull();
  expect(within(summary).queryByText("Retention")).toBeNull();
});

test("header offers the server's next move as primary, the rest in the overflow menu, and the Path follows the status", async () => {
  handlers("invoice", { status: "draft" }, [
    "open",
    "pending_approval",
    "approved",
  ]);
  let patched: unknown;
  server.use(
    http.patch(
      `${base}/organizations/21/documents/8/status`,
      async ({ request }) => {
        patched = await request.json();
        return HttpResponse.json(
          record("invoice", { status: "pending_approval" }),
        );
      },
    ),
  );
  const { user } = await coreSetup("/org/21/invoices/8", "owner", [
    "invoices",
    "payments",
  ]);
  const primary = await screen.findByRole("button", {
    name: "Submit for approval",
  });
  // The status Select at the bottom of the page is gone.
  expect(screen.queryByLabelText("Document status")).toBeNull();
  const steps = within(
    screen.getByRole("list", { name: "Invoice progress" }),
  ).getAllByRole("listitem");
  expect(
    steps.map((s) => s.querySelector(".path-step-label")?.textContent),
  ).toEqual(["Draft", "Pending approval", "Issued", "Partially paid", "Paid"]);
  expect(steps[0]).toHaveAttribute("aria-current", "step");
  await user.click(screen.getByRole("button", { name: "Actions for DOC-8" }));
  expect(
    screen.getAllByRole("menuitem").map((item) => item.textContent),
  ).toEqual(["Archive", "Duplicate as draft", "Mark open", "Issue invoice"]);
  await user.keyboard("{Escape}");
  await user.click(primary);
  const dialog = await screen.findByRole("alertdialog");
  expect(
    within(dialog).getByText(/Move DOC-8 to Pending approval\?/),
  ).toBeVisible();
  await user.click(
    within(dialog).getByRole("button", { name: "Confirm status change" }),
  );
  await waitFor(() => expect(patched).toEqual({ status: "pending_approval" }));
});

test("void is the last, destructive overflow item and asks for explicit confirmation", async () => {
  handlers("invoice", { status: "approved" }, ["overdue", "void"]);
  const { user } = await coreSetup("/org/21/invoices/8", "owner", ["invoices"]);
  await screen.findByRole("heading", { name: "DOC-8" });
  // Issued invoices have no forward move, so nothing is primary.
  await user.click(screen.getByRole("button", { name: "Actions for DOC-8" }));
  expect(
    screen.getAllByRole("menuitem").map((item) => item.textContent),
  ).toEqual(["Archive", "Duplicate as draft", "Mark overdue", "Void invoice"]);
  await user.click(screen.getByRole("menuitem", { name: "Void invoice" }));
  const dialog = await screen.findByRole("alertdialog");
  expect(within(dialog).getByText("Void invoice")).toBeVisible();
  expect(within(dialog).getByText(/DOC-8 to Void\?/)).toBeVisible();
});

test("a rejected transition keeps the dialog open with the safe server message", async () => {
  handlers("invoice", { status: "approved" }, ["overdue", "void"]);
  server.use(
    http.patch(`${base}/organizations/21/documents/8/status`, () =>
      HttpResponse.json(
        { detail: "Invoice cannot be voided" },
        { status: 422 },
      ),
    ),
  );
  const { user } = await coreSetup("/org/21/invoices/8", "owner", ["invoices"]);
  await screen.findByRole("heading", { name: "DOC-8" });
  await user.click(screen.getByRole("button", { name: "Actions for DOC-8" }));
  await user.click(screen.getByRole("menuitem", { name: "Void invoice" }));
  const dialog = await screen.findByRole("alertdialog");
  await user.click(
    within(dialog).getByRole("button", { name: "Confirm status change" }),
  );
  expect(
    await within(dialog).findByText(/Check the highlighted information/),
  ).toBeVisible();
});

test("viewers get no status, edit or overflow actions even when the server lists moves", async () => {
  handlers("invoice", { status: "draft" }, ["open", "pending_approval"]);
  await coreSetup("/org/21/invoices/8", "viewer", ["invoices"]);
  await screen.findByRole("heading", { name: "DOC-8" });
  expect(
    screen.queryByRole("button", { name: "Submit for approval" }),
  ).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Actions for DOC-8" }),
  ).toBeNull();
  expect(screen.queryByRole("link", { name: "Edit invoice" })).toBeNull();
  expect(screen.getByRole("button", { name: "View PDF" })).toBeVisible();
});

test("tab state lives in the URL; line items and payments sit in the Related tab", async () => {
  handlers("invoice");
  const { user, router } = await coreSetup("/org/21/invoices/8", "owner", [
    "invoices",
    "payments",
  ]);
  await screen.findByRole("heading", { name: "DOC-8" });
  expect(screen.getByRole("tab", { name: "Details" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  // Activity needs a history source; none is loaded, so there is no such tab.
  expect(screen.queryByRole("tab", { name: "Activity" })).toBeNull();
  expect(screen.queryByText("Professional services")).toBeNull();
  await user.click(screen.getByRole("tab", { name: "Related" }));
  expect(router.state.location.search).toBe("?tab=related");
  expect(screen.getByText("Professional services")).toBeVisible();
  expect(screen.getByRole("region", { name: /^Line items/ })).toBeVisible();
  expect(screen.getByRole("region", { name: /^Payment history/ })).toBeVisible();
  await user.click(screen.getByRole("tab", { name: "Details" }));
  expect(router.state.location.search).toBe("");
});

test("a disabled payments module is an info alert inside the related card", async () => {
  handlers("invoice");
  await coreSetup("/org/21/invoices/8?tab=related", "owner", ["invoices"]);
  const card = await screen.findByRole("region", { name: /^Payment history/ });
  expect(within(card).getByText("Payments module is disabled.")).toBeVisible();
});

test("a missing document shows not found with a way back to the list", async () => {
  server.use(
    http.get(`${base}/organizations/21/documents/8`, () =>
      HttpResponse.json({ detail: "Document not found" }, { status: 404 }),
    ),
    http.get(`${base}/organizations/21/documents/8/transitions`, () =>
      HttpResponse.json({ detail: "Document not found" }, { status: 404 }),
    ),
  );
  await coreSetup("/org/21/invoices/8");
  expect(await screen.findByText("Invoice not found")).toBeVisible();
  expect(screen.getByRole("link", { name: "Back to Invoices" })).toHaveAttribute(
    "href",
    "/org/21/invoices",
  );
});
