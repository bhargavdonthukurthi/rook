import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import { chooseOption } from "../../test/select";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  server.resetHandlers();
  localStorage.clear();
});
afterAll(() => server.close());

const modules = ["clients", "projects", "invoices", "payments"];

const clientRow = {
  id: 9,
  org_id: 21,
  name: "Acme Trading",
  display_name: "Acme Trading",
  status: "active",
  is_archived: false,
  meta_json: {},
};

const invUsd = {
  id: 101,
  org_id: 21,
  kind: "invoice",
  client_id: 9,
  reference: "INV-USD-1",
  recipient: "Acme Trading",
  status: "approved",
  issue_date: "2026-10-01",
  due_date: "2026-10-15",
  currency: "USD",
  items_json: "[]",
  total_minor: 10000,
  balance_due_minor: 10000,
  meta_json: {},
  updated_at: "v1",
};

const invKwd = {
  id: 102,
  org_id: 21,
  kind: "invoice",
  client_id: 9,
  reference: "INV-KWD-1",
  recipient: "Acme Trading",
  status: "approved",
  issue_date: "2026-10-02",
  due_date: "2026-10-20",
  currency: "KWD",
  items_json: "[]",
  total_minor: 5000,
  balance_due_minor: 5000,
  meta_json: {},
  updated_at: "v1",
};

function setupHandlers(onAllocate?: (body: unknown) => void) {
  server.use(
    http.get(`${base}/organizations/21/payments`, () => HttpResponse.json([])),
    http.get(`${base}/organizations/21/clients/search`, () =>
      HttpResponse.json({ data: [clientRow], total: 1, limit: 50, offset: 0 }),
    ),
    http.get(`${base}/organizations/21/invoices`, () =>
      HttpResponse.json([invUsd, invKwd]),
    ),
    http.post(`${base}/organizations/21/payments/allocate`, async ({ request }) => {
      onAllocate?.(await request.json());
      return HttpResponse.json({ payment_id: 55, allocations: [] });
    }),
  );
}

async function openDialog(onAllocate?: (body: unknown) => void) {
  setupHandlers(onAllocate);
  const { user } = await coreSetup("/org/21/payments", "owner", modules);
  await user.click(await screen.findByRole("button", { name: "Allocate payment" }));
  const dialog = await screen.findByRole("dialog", { name: "Record & split payment" });
  expect(
    within(dialog).getByText(
      "Record one payment received and apply it across open invoices.",
    ),
  ).toBeVisible();
  const clientCombo = within(dialog).getByRole("combobox", { name: "Client" });
  await user.click(clientCombo);
  await user.click(await screen.findByRole("option", { name: "Acme Trading" }));
  return { user, dialog };
}

test("groups open invoices by selected currency and preserves entries across currency switches", async () => {
  let submitted: unknown;
  const { user, dialog } = await openDialog((body) => {
    submitted = body;
  });

  // Defaults to org currency (KWD) when present among client open invoices.
  expect(await within(dialog).findByText("INV-KWD-1")).toBeVisible();
  expect(within(dialog).queryByText("INV-USD-1")).toBeNull();
  expect(
    within(dialog).getByText(
      "Showing KWD invoices only. Record separate payments for other currencies.",
    ),
  ).toBeVisible();

  await user.type(
    within(dialog).getByLabelText(/Total received \(KWD\)/),
    "3.250",
  );
  await user.type(
    within(dialog).getByLabelText("Allocate to INV-KWD-1"),
    "3.250",
  );

  // Switch to USD — KWD entries are kept and flagged as excluded.
  await chooseOption(
    user,
    within(dialog).getByRole("combobox", { name: "Payment currency" }),
    "USD",
  );
  expect(await within(dialog).findByText("INV-USD-1")).toBeVisible();
  expect(within(dialog).queryByText("INV-KWD-1")).toBeNull();
  expect(
    within(dialog).getByText(
      "Entered amounts for KWD are kept if you switch back and will not be included in this USD payment.",
    ),
  ).toBeVisible();

  await user.type(
    within(dialog).getByLabelText(/Total received \(USD\)/),
    "40.50",
  );
  await user.type(
    within(dialog).getByLabelText("Allocate to INV-USD-1"),
    "40.50",
  );

  // Submit sends only the active USD payment with exact decimal amounts.
  await user.click(within(dialog).getByRole("button", { name: "Save payment" }));
  await waitFor(() =>
    expect(submitted).toMatchObject({
      client_id: 9,
      total_amount: 40.5,
      allocations: [{ invoice_id: 101, amount: 40.5 }],
    }),
  );
});

test("rejects excess decimal places and guards Escape when dirty", async () => {
  const { user, dialog } = await openDialog();
  expect(await within(dialog).findByText("INV-KWD-1")).toBeVisible();

  // Switch to USD (2 decimals) and enter 3 decimals.
  await chooseOption(
    user,
    within(dialog).getByRole("combobox", { name: "Payment currency" }),
    "USD",
  );
  await within(dialog).findByText("INV-USD-1");
  await user.type(
    within(dialog).getByLabelText(/Total received \(USD\)/),
    "10.123",
  );
  expect(
    within(dialog).getByText("USD supports up to 2 decimal places."),
  ).toBeVisible();

  await user.click(within(dialog).getByRole("button", { name: "Save payment" }));
  expect(
    within(dialog).getAllByText("USD supports up to 2 decimal places.").length,
  ).toBeGreaterThanOrEqual(1);

  // Dirty-close guard prompts before discarding unsaved entries.
  await user.keyboard("{Escape}");
  expect(
    await screen.findByRole("alertdialog", { name: "Discard changes?" }),
  ).toBeVisible();
});
