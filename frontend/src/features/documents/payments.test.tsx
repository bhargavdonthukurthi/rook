import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const payment = {
  id: 1,
  invoice_id: 6,
  amount: 1.5,
  amount_minor: 1500,
  payment_date: "2026-10-10",
  method: "Cash",
  notes: "Paid in person at the site office after the final inspection",
  currency: "KWD",
  invoice_ref: "INV-6",
  client_name: "Legal Client",
};
const transfer = {
  ...payment,
  id: 2,
  method: "Bank Transfer",
  notes: "",
  invoice_ref: "INV-7",
  invoice_id: 7,
};
const modules = ["clients", "projects", "invoices", "payments"];

function listPayments(rows: unknown[]) {
  server.use(
    http.get(`${base}/organizations/21/payments`, () =>
      HttpResponse.json(rows),
    ),
  );
}

test("payments list shows summary cards, the full note in a title and a kebab with an accessible name", async () => {
  listPayments([payment, transfer]);
  await coreSetup("/org/21/payments", "owner", modules);
  await screen.findByRole("heading", { name: "Payments", level: 1 });
  const summary = await screen.findByRole("region", {
    name: "KWD payment summary",
  });
  expect(
    within(summary).getByRole("region", { name: "Total collections" }),
  ).toHaveTextContent("3.000");
  const row = await screen.findByRole("row", { name: /INV-6/ });
  expect(within(row).getByText(/Paid in person/)).toHaveAttribute(
    "title",
    payment.notes,
  );
  expect(
    within(row).getByRole("button", {
      name: "Actions for INV-6 payment dated 2026-10-10",
    }),
  ).toBeVisible();
  expect(screen.getByText("2 payments")).toBeVisible();
});

test("method filter lives in the URL, shows a chip and a filtered empty state with Clear filters", async () => {
  listPayments([payment]);
  const { user, router } = await coreSetup(
    "/org/21/payments?method=Card",
    "owner",
    modules,
  );
  expect(await screen.findByText("No matching results")).toBeVisible();
  expect(
    screen.getByRole("list", { name: "Active filters" }),
  ).toHaveTextContent("Method: Card");
  // First-use copy must not appear while a filter hides every row.
  expect(screen.queryByText("No payments recorded yet")).toBeNull();
  await user.click(
    screen.getAllByRole("button", { name: "Clear filters" })[0]!,
  );
  await waitFor(() => expect(router.state.location.search).toBe(""));
  expect(await screen.findByText("INV-6")).toBeVisible();
});

test("an empty payments list points to invoices when that module is enabled", async () => {
  listPayments([]);
  await coreSetup("/org/21/payments", "owner", modules);
  const cta = await screen.findByRole("link", {
    name: "Record a payment from an invoice",
  });
  expect(cta).toHaveAttribute("href", "/org/21/invoices");
});

test("removing a payment goes through the kebab and shows the server message when it fails", async () => {
  listPayments([payment]);
  server.use(
    http.delete(`${base}/organizations/21/payments/1`, () =>
      HttpResponse.json({ detail: "boom" }, { status: 503 }),
    ),
  );
  const { user } = await coreSetup("/org/21/payments", "owner", modules);
  await user.click(
    await screen.findByRole("button", { name: /^Actions for INV-6 payment/ }),
  );
  await user.click(screen.getByRole("menuitem", { name: "Remove payment" }));
  await user.click(
    within(screen.getByRole("alertdialog")).getByRole("button", {
      name: "Confirm removal",
    }),
  );
  // Scoped to the dialog: the shell may also announce the failure elsewhere.
  const dialog = screen.getByRole("alertdialog");
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "The service is temporarily unavailable. Try again later.",
  );
});

test("viewers see payments without row actions", async () => {
  listPayments([payment]);
  await coreSetup("/org/21/payments", "viewer", modules);
  await screen.findByRole("row", { name: /INV-6/ });
  expect(screen.queryByRole("button", { name: /^Actions for/ })).toBeNull();
});
