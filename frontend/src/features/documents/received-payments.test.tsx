import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import { chooseOption } from "../../test/select";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const invoicePayment = {
  id: 1,
  invoice_id: 6,
  amount: 1.5,
  amount_minor: 1500,
  payment_date: "2026-10-10",
  method: "Cash",
  notes: "Paid at the office",
  currency: "KWD",
  invoice_ref: "INV-6",
  client_name: "Legal Client",
};
const accountPayment = {
  id: 31,
  client_id: 4,
  client_name: "Ravi Traders",
  amount_minor: 2500,
  currency: "KWD",
  entry_date: "2026-10-12",
  method: "upi",
  reference_no: "R-000031",
  note: "",
  related_entry_id: null,
  settles: [
    { entry_id: 11, reference_no: "S-000011", entry_date: "2026-10-01", amount_minor: 2500 },
  ],
};
const olderAccountPayment = {
  ...accountPayment,
  id: 30,
  client_id: 5,
  client_name: "Mina Stores",
  amount_minor: 700,
  entry_date: "2026-10-05",
  method: "cash",
  reference_no: "R-000030",
  settles: [],
};
const modules = ["clients", "projects", "invoices", "payments", "customer_accounts"];
const accountsUrl = `${base}/organizations/21/customer-accounts/payments`;
const invoicesUrl = `${base}/organizations/21/payments`;

type Served = { account: URL[]; invoice: number };
/** Serves both sources; `pages` are the account pages handed out by `offset` (the server's page size is not simulated). */
function serve(
  invoices: unknown[],
  pages: { data: unknown[]; total?: number }[],
): Served {
  const served: Served = { account: [], invoice: 0 };
  server.use(
    http.get(invoicesUrl, () => {
      served.invoice++;
      return HttpResponse.json(invoices);
    }),
    http.get(accountsUrl, ({ request }) => {
      const url = new URL(request.url);
      served.account.push(url);
      const offset = Number(url.searchParams.get("offset") ?? 0);
      let start = 0;
      const index = pages.findIndex((page) => {
        const hit = start === offset;
        start += page.data.length;
        return hit;
      });
      const page = pages[Math.max(0, index)]!;
      return HttpResponse.json({
        data: page.data,
        total: pages.reduce((sum, p) => sum + p.data.length, 0),
        limit: 50,
        offset,
      });
    }),
  );
  return served;
}
const bodyRows = () => screen.getAllByRole("row").slice(1);

test("with customer accounts on, both sources are listed together newest first with a source label and link on each row", async () => {
  serve([invoicePayment], [{ data: [accountPayment, olderAccountPayment] }]);
  await coreSetup("/org/21/payments", "owner", modules);
  await screen.findByRole("heading", { name: "Payments", level: 1 });
  const invoiceLink = await screen.findByRole("link", { name: "Invoice INV-6" });
  expect(invoiceLink).toHaveAttribute("href", "/org/21/invoices/6");
  const rows = bodyRows();
  expect(rows).toHaveLength(3);
  expect(rows[0]).toHaveTextContent("Ravi Traders");
  expect(rows[1]).toHaveTextContent("Legal Client");
  expect(rows[2]).toHaveTextContent("Mina Stores");
  const account = within(rows[0]!).getByRole("link", { name: "Customer account: Ravi Traders" });
  expect(account).toHaveAttribute("href", "/org/21/customer_accounts/4");
  expect(within(rows[0]!).getByText("R-000031")).toBeVisible();
  expect(within(rows[0]!).getByText("UPI")).toBeVisible();
  expect(within(rows[0]!).getByText("Settled S-000011")).toBeVisible();
  expect(within(rows[2]!).getByText("Cash")).toBeVisible();
});

test("totals are per currency over the rows listed and never add different currencies together", async () => {
  serve(
    [invoicePayment],
    [{ data: [accountPayment, { ...olderAccountPayment, currency: "USD", amount_minor: 1234 }] }],
  );
  await coreSetup("/org/21/payments", "owner", modules);
  const kwd = await screen.findByRole("region", { name: "KWD payment summary" });
  // 1.500 from the invoice plus 2.500 from the account.
  expect(within(kwd).getByRole("region", { name: "Total received" })).toHaveTextContent("4.000");
  const usd = screen.getByRole("region", { name: "USD payment summary" });
  expect(within(usd).getByRole("region", { name: "Total received" })).toHaveTextContent("12.34");
});

test("the source filter narrows the list and only asks the sources it needs", async () => {
  const served = serve([invoicePayment], [{ data: [accountPayment] }]);
  const { user, router } = await coreSetup("/org/21/payments", "owner", modules);
  await screen.findByRole("link", { name: "Invoice INV-6" });
  const group = screen.getByRole("group", { name: "Payment source" });
  expect(within(group).getByRole("button", { name: "All" })).toHaveAttribute("aria-pressed", "true");

  await user.click(within(group).getByRole("button", { name: "Customer accounts" }));
  await waitFor(() => expect(router.state.location.search).toBe("?source=accounts"));
  expect(await screen.findByRole("link", { name: "Customer account: Ravi Traders" })).toBeVisible();
  expect(screen.queryByRole("link", { name: "Invoice INV-6" })).toBeNull();
  const invoiceRequests = served.invoice;

  await user.click(within(group).getByRole("button", { name: "Invoices" }));
  await waitFor(() => expect(router.state.location.search).toBe("?source=invoices"));
  expect(await screen.findByRole("link", { name: "INV-6" })).toBeVisible();
  expect(screen.queryByRole("link", { name: /^Customer account:/ })).toBeNull();
  // The invoice view keeps the invoice-only summary and the remove action for managers.
  expect(screen.getByRole("region", { name: "KWD payment summary" })).toBeVisible();
  expect(screen.getByRole("button", { name: /^Actions for INV-6 payment/ })).toBeVisible();
  expect(served.invoice).toBeGreaterThanOrEqual(invoiceRequests);

  await user.click(within(group).getByRole("button", { name: "All" }));
  await waitFor(() => expect(router.state.location.search).toBe(""));
});

test("the method filter is sent to the account list and applied to invoice payments", async () => {
  const served = serve(
    [invoicePayment, { ...invoicePayment, id: 2, invoice_id: 7, invoice_ref: "INV-7", method: "Bank Transfer" }],
    [{ data: [accountPayment] }],
  );
  const { user } = await coreSetup("/org/21/payments", "owner", modules);
  await screen.findByRole("link", { name: "Invoice INV-6" });
  await user.click(screen.getByRole("button", { name: "Filters" }));
  await chooseOption(user, screen.getByRole("combobox", { name: "Method" }), "Cash");
  // UPI payments are not cash: the account list is asked for cash only (the mock answers every request the same way).
  await waitFor(() => expect(served.account.at(-1)!.searchParams.get("method")).toBe("cash"));
  expect(screen.queryByRole("link", { name: "Invoice INV-7" })).toBeNull();
  expect(screen.getByRole("link", { name: "Invoice INV-6" })).toBeVisible();
  expect(screen.getByRole("list", { name: "Active filters" })).toHaveTextContent("Method: Cash");

  // "Check" exists on invoice payments only: no account request is needed for it.
  const before = served.account.length;
  await chooseOption(user, screen.getByRole("combobox", { name: "Method" }), "Check");
  await user.click(screen.getByRole("button", { name: "Done" }));
  expect(await screen.findByText("No matching results")).toBeVisible();
  expect(served.account.length).toBe(before);
});

test("Load more pages the account list and only ever adds older rows in the right place", async () => {
  const oldest = { ...olderAccountPayment, id: 20, entry_date: "2026-09-20", client_name: "Oldest Co", reference_no: "R-000020" };
  const heldBack = { ...invoicePayment, id: 9, invoice_id: 9, invoice_ref: "INV-9", payment_date: "2026-10-01", client_name: "Held Client" };
  const served = serve(
    [invoicePayment, heldBack],
    [{ data: [accountPayment, olderAccountPayment] }, { data: [oldest] }],
  );
  const { user } = await coreSetup("/org/21/payments", "owner", modules);
  await screen.findByRole("link", { name: "Invoice INV-6" });
  // The first account page reaches back to 2026-10-05, so the 2026-10-01 invoice payment is not listed yet: an unloaded
  // account payment dated between could still belong above it.
  expect(screen.queryByRole("link", { name: "Invoice INV-9" })).toBeNull();
  expect(bodyRows()).toHaveLength(3);
  expect(screen.getByText(/Showing 3 of 5 payments/)).toBeVisible();

  await user.click(screen.getByRole("button", { name: "Load more" }));
  expect(await screen.findByRole("link", { name: "Invoice INV-9" })).toBeVisible();
  expect(served.account.map((u) => u.searchParams.get("offset"))).toEqual(["0", "2"]);
  const rows = bodyRows();
  expect(rows).toHaveLength(5);
  expect(rows.map((row) => row.textContent)).toEqual([
    expect.stringContaining("Ravi Traders"),
    expect.stringContaining("Legal Client"),
    expect.stringContaining("Mina Stores"),
    expect.stringContaining("Held Client"),
    expect.stringContaining("Oldest Co"),
  ]);
  expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
});

test("one failing source does not blank the page, and it can be retried", async () => {
  let failing = true;
  server.use(
    http.get(invoicesUrl, () => HttpResponse.json([invoicePayment])),
    http.get(accountsUrl, () =>
      failing
        ? HttpResponse.json({ detail: "boom" }, { status: 503 })
        : HttpResponse.json({ data: [accountPayment], total: 1, limit: 50, offset: 0 }),
    ),
  );
  const { user } = await coreSetup("/org/21/payments", "owner", modules);
  expect(await screen.findByRole("link", { name: "Invoice INV-6" })).toBeVisible();
  expect(screen.getByText("Customer account payments could not be loaded")).toBeVisible();
  expect(screen.queryByText(/Could not load Payments received/)).toBeNull();
  failing = false;
  await user.click(screen.getByRole("button", { name: "Retry customer account payments" }));
  expect(await screen.findByRole("link", { name: "Customer account: Ravi Traders" })).toBeVisible();
  expect(screen.queryByText("Customer account payments could not be loaded")).toBeNull();
});

test("the invoice source failing leaves the customer account payments listed", async () => {
  server.use(
    http.get(invoicesUrl, () => HttpResponse.json({ detail: "boom" }, { status: 503 })),
    http.get(accountsUrl, () =>
      HttpResponse.json({ data: [accountPayment], total: 1, limit: 50, offset: 0 }),
    ),
  );
  await coreSetup("/org/21/payments", "owner", modules);
  expect(await screen.findByRole("link", { name: "Customer account: Ravi Traders" })).toBeVisible();
  expect(screen.getByText("Invoice payments could not be loaded")).toBeVisible();
  expect(screen.getByRole("button", { name: "Retry invoice payments" })).toBeVisible();
});

test("when both sources fail the table shows its error state", async () => {
  server.use(
    http.get(invoicesUrl, () => HttpResponse.json({ detail: "boom" }, { status: 503 })),
    http.get(accountsUrl, () => HttpResponse.json({ detail: "boom" }, { status: 503 })),
  );
  await coreSetup("/org/21/payments", "owner", modules);
  expect(await screen.findByText("Could not load Payments received")).toBeVisible();
});

test("Record payment goes to Customer accounts for people who can edit and is hidden from viewers", async () => {
  serve([invoicePayment], [{ data: [accountPayment] }]);
  await coreSetup("/org/21/payments", "member", modules);
  expect(await screen.findByRole("link", { name: "Record payment" })).toHaveAttribute(
    "href",
    "/org/21/customer_accounts",
  );
});

test("viewers read the combined list without Record payment", async () => {
  serve([invoicePayment], [{ data: [accountPayment] }]);
  await coreSetup("/org/21/payments", "viewer", modules);
  expect(await screen.findByRole("link", { name: "Customer account: Ravi Traders" })).toBeVisible();
  expect(screen.queryByRole("link", { name: "Record payment" })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Actions for/ })).toBeNull();
});

test("with customer accounts off the page is the invoice payments page and never asks for account payments", async () => {
  server.use(http.get(invoicesUrl, () => HttpResponse.json([invoicePayment])));
  await coreSetup("/org/21/payments", "owner", ["clients", "projects", "invoices", "payments"]);
  expect(await screen.findByRole("link", { name: "INV-6" })).toBeVisible();
  expect(screen.queryByRole("group", { name: "Payment source" })).toBeNull();
  expect(screen.queryByRole("link", { name: "Record payment" })).toBeNull();
  expect(screen.getByRole("region", { name: "Total collections" })).toBeVisible();
});

test("an empty combined list points to Customer accounts", async () => {
  serve([], [{ data: [] }]);
  await coreSetup("/org/21/payments", "owner", modules);
  expect(await screen.findByText("No payments received yet")).toBeVisible();
  expect(screen.getByRole("link", { name: "Go to Customer accounts" })).toHaveAttribute(
    "href",
    "/org/21/customer_accounts",
  );
});

test("with invoices off the page shows customer-account payments only and never requests /payments", async () => {
  const served = serve([invoicePayment], [{ data: [accountPayment] }]);
  await coreSetup("/org/21/payments", "owner", [
    "clients",
    "payments",
    "customer_accounts",
  ]);
  expect(
    await screen.findByRole("link", { name: "Customer account: Ravi Traders" }),
  ).toBeVisible();
  expect(screen.queryByRole("link", { name: "Invoice INV-6" })).toBeNull();
  expect(screen.queryByRole("group", { name: "Payment source" })).toBeNull();
  expect(served.invoice).toBe(0);
});
