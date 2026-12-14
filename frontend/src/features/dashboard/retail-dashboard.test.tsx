import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { HttpResponse } from "msw";
import { coreOrg, coreSetup } from "../../test/core-fixtures";
import { server } from "../../test/identity-fixtures";
import {
  emptyOverview,
  overviewResponse,
  retailModules,
  retailOrg,
  serveRetail,
  type RetailServe,
} from "../../test/overview-fixtures";
import type { Role } from "../../api/contracts";
import { duplicateLandmarks } from "../../test/landmarks";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  cleanup();
  server.resetHandlers();
});
afterAll(() => server.close());

/**
 * Mounts the app on the dashboard. `serveRetail` runs before and after `coreSetup` because that helper registers its
 * own handlers (for example the clients list) after the first call; both calls share one request log.
 */
async function setup(
  options: {
    path?: string;
    role?: Role;
    modules?: string[];
    org?: Record<string, unknown>;
    serve?: RetailServe;
  } = {},
) {
  const requests = serveRetail(options.serve);
  const route = await coreSetup(
    options.path ?? "/org/21/dashboard",
    options.role ?? "owner",
    options.modules ?? retailModules,
    options.org ?? retailOrg,
  );
  serveRetail(options.serve, requests);
  return { ...route, requests };
}

const panel = async (name: string) =>
  (await screen.findByRole("heading", { name })).closest("section")!;

test("no two landmarks on the retail dashboard share a name (axe landmark-unique)", async () => {
  await setup();
  await panel("Who owes you");
  await panel("Recent activity");
  await screen.findByRole("table", { name: "Who owes you" });
  expect(duplicateLandmarks()).toEqual([]);
  // The panel keeps the name; its table is named by its scroll region and caption.
  expect(screen.getAllByRole("region", { name: "Who owes you" })).toHaveLength(1);
  expect(screen.getByRole("region", { name: "Who owes you table" })).toBeVisible();
  expect(screen.getByRole("table", { name: "Who owes you" })).toBeVisible();
});

test("retail dashboard shows the four figures, who owes, recent activity and the header actions", async () => {
  await setup();
  expect(
    await screen.findByRole("heading", { level: 1, name: "Dashboard" }),
  ).toBeVisible();
  // The invoice command center is not shown to a retail shop.
  expect(
    screen.queryByRole("heading", { name: "Command Center" }),
  ).not.toBeInTheDocument();

  const owed = await screen.findByRole("region", { name: "Owed by customers" });
  expect(await within(owed).findByText(/17\.000/)).toBeVisible();
  expect(within(owed).getByText("2 customers owing")).toBeVisible();
  const overdue = screen.getByRole("region", { name: "Overdue" });
  expect(within(overdue).getByText(/12\.000/)).toBeVisible();
  expect(within(overdue).getByText("Past the due date")).toBeVisible();
  const sales = screen.getByRole("region", { name: "Sales this month" });
  expect(within(sales).getByText(/250\.000/)).toBeVisible();
  expect(within(sales).getByText(/Today: .*5\.500/)).toBeVisible();
  const received = screen.getByRole("region", { name: "Received this month" });
  expect(within(received).getByText(/180\.500/)).toBeVisible();
  expect(within(received).getByText(/Today: .*1\.250/)).toBeVisible();

  // Top debtors keep the server's order (largest first), link to the statement and flag what is overdue.
  const debtors = await panel("Who owes you");
  const debtorRows = within(debtors).getAllByRole("row").slice(1);
  expect(debtorRows).toHaveLength(2);
  expect(debtorRows[0]).toHaveTextContent("Short Client");
  expect(debtorRows[1]).toHaveTextContent("Ravi Stores");
  expect(
    within(debtorRows[0]!).getByRole("link", { name: "Short Client" }),
  ).toHaveAttribute("href", "/org/21/customer_accounts/4");
  expect(
    within(debtorRows[1]!).getByRole("link", { name: "Ravi Stores" }),
  ).toHaveAttribute("href", "/org/21/customer_accounts/6");
  expect(within(debtorRows[0]!).getByText("40 days overdue")).toBeVisible();
  // The balance and the overdue amount are both 12.000 for this customer.
  expect(within(debtorRows[0]!).getAllByText(/12\.000/)).toHaveLength(2);
  expect(within(debtorRows[1]!).queryByText(/overdue/)).not.toBeInTheDocument();
  expect(
    within(debtors).getByRole("link", { name: /View all customers/ }),
  ).toHaveAttribute("href", "/org/21/customer_accounts?show=owing");

  // Recent activity: type badge, customer link, amount, date and reference; void entries are struck through.
  const recent = await panel("Recent activity");
  const rows = within(recent).getAllByRole("row").slice(1);
  expect(rows).toHaveLength(3);
  expect(within(rows[0]!).getByText("Sale")).toBeVisible();
  expect(within(rows[0]!).getByText("S-000012")).toBeVisible();
  expect(within(rows[0]!).getByText(/5\.500/)).toBeVisible();
  expect(
    within(rows[0]!).getByRole("link", { name: "Short Client" }),
  ).toHaveAttribute("href", "/org/21/customer_accounts/4");
  expect(within(rows[1]!).getByText("Payment")).toBeVisible();
  expect(within(rows[2]!).getByText("Void")).toBeVisible();
  expect(within(rows[2]!).getByText("S-000010")).toHaveClass("line-through");
  expect(within(rows[2]!).getByText(/9\.990/).closest(".line-through")).not.toBeNull();
  expect(within(rows[0]!).getByText("S-000012")).not.toHaveClass("line-through");

  // Header actions: at most three; Record sale opens `/sales/new`, Record payment opens customer accounts.
  expect(screen.getByRole("link", { name: "Record sale" })).toHaveAttribute(
    "href",
    "/org/21/sales/new",
  );
  expect(screen.getByRole("link", { name: "Record payment" })).toHaveAttribute(
    "href",
    "/org/21/customer_accounts?new=payment",
  );
  // Without the sales module there is no "View all sales" link.
  expect(
    screen.queryByRole("link", { name: /View all sales/ }),
  ).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Add item" })).toHaveAttribute(
    "href",
    "/org/21/price_book",
  );
});

test("the chart has a table alternative and the 7/30/90 toggle changes the days sent to the server", async () => {
  const { user, router, requests } = await setup();
  const table = await screen.findByRole("table", {
    name: "Sales and money in, last 30 days",
  });
  // 30 days plus the header row; zeros are included.
  expect(within(table).getAllByRole("row")).toHaveLength(31);
  expect(requests.overview.at(-1)!.searchParams.get("days")).toBe("30");

  const group = screen.getByRole("group", { name: "Chart period" });
  const pressed = () =>
    within(group)
      .getAllByRole("button")
      .filter((button) => button.getAttribute("aria-pressed") === "true")
      .map((button) => button.textContent);
  expect(pressed()).toEqual(["30 days"]);

  await user.click(within(group).getByRole("button", { name: "7 days" }));
  await waitFor(() =>
    expect(requests.overview.at(-1)!.searchParams.get("days")).toBe("7"),
  );
  expect(router.state.location.search).toBe("?days=7");
  expect(pressed()).toEqual(["7 days"]);
  expect(
    await screen.findByRole("table", {
      name: "Sales and money in, last 7 days",
    }),
  ).toBeVisible();
  // The figures above the chart do not blank while the other window loads.
  expect(screen.getByRole("region", { name: "Overdue" })).toHaveTextContent(
    /12\.000/,
  );

  await user.click(within(group).getByRole("button", { name: "90 days" }));
  await waitFor(() =>
    expect(requests.overview.at(-1)!.searchParams.get("days")).toBe("90"),
  );
  await user.click(within(group).getByRole("button", { name: "30 days" }));
  expect(router.state.location.search).toBe("");
});

test("the window comes from the URL and an unknown one falls back to 30 days", async () => {
  const { requests } = await setup({ path: "/org/21/dashboard?days=90" });
  await screen.findByRole("table", { name: "Sales and money in, last 90 days" });
  expect(requests.overview.at(-1)!.searchParams.get("days")).toBe("90");
  cleanup();
  const again = await setup({ path: "/org/21/dashboard?days=12" });
  await screen.findByRole("table", { name: "Sales and money in, last 30 days" });
  expect(again.requests.overview.at(-1)!.searchParams.get("days")).toBe("30");
});

test("an empty shop gets a getting-started checklist instead of an empty page", async () => {
  await setup({ serve: { overview: emptyOverview, clients: [], items: 0 } });
  const card = await panel("Get your business ready");
  expect(within(card).getByText(/0 of 3 steps done/)).toBeVisible();
  expect(
    within(card).getByRole("link", { name: "Add customers" }),
  ).toHaveAttribute("href", "/org/21/clients");
  expect(
    within(card).getByRole("link", { name: "Add or import items" }),
  ).toHaveAttribute("href", "/org/21/price_book");
  expect(
    within(card).getByRole("link", { name: "Record a sale" }),
  ).toHaveAttribute("href", "/org/21/customer_accounts");
  // The figures and lists still render, with friendly empty states.
  expect(
    within(await screen.findByRole("region", { name: "Owed by customers" })).getByText(
      "0 customers owing",
    ),
  ).toBeVisible();
  expect(
    within(screen.getByRole("region", { name: "Overdue" })).getByText(
      "Nothing is overdue",
    ),
  ).toBeVisible();
  expect(screen.getByText("Nobody owes you anything right now.")).toBeVisible();
  expect(
    screen.getByText("No sales or payments yet. Record a sale to see it here."),
  ).toBeVisible();
  expect(
    screen.getByText("No sales or payments in this period yet."),
  ).toBeVisible();
});

test("getting-started steps tick off as customers and items appear, and the card goes once a sale exists", async () => {
  // A customer and items exist, but nothing has been sold yet.
  await setup({ serve: { overview: emptyOverview, items: 12 } });
  const card = await panel("Get your business ready");
  expect(within(card).getByText(/2 of 3 steps done/)).toBeVisible();
  expect(within(card).getAllByText("Done")).toHaveLength(2);
  expect(
    within(card).queryByRole("link", { name: "Add customers" }),
  ).not.toBeInTheDocument();
  expect(
    within(card).queryByRole("link", { name: "Add or import items" }),
  ).not.toBeInTheDocument();
  expect(within(card).getByRole("link", { name: "Record a sale" })).toBeVisible();
});

test("a shop that has started never sees the checklist and does not load the clients list", async () => {
  const { requests } = await setup({ serve: { items: 12 } });
  await screen.findByRole("region", { name: "Owed by customers" });
  await waitFor(() => expect(requests.items).toBeGreaterThan(0));
  expect(
    screen.queryByRole("heading", { name: "Get your business ready" }),
  ).not.toBeInTheDocument();
  expect(requests.clients).toBe(0);
});

test("only the price book step is open when the customers and sales exist but there are no items", async () => {
  await setup({ serve: { items: 0 } });
  const card = await panel("Get your business ready");
  expect(within(card).getByText(/2 of 3 steps done/)).toBeVisible();
  expect(
    within(card).getByRole("link", { name: "Add or import items" }),
  ).toBeVisible();
});

test("without the price book module the checklist has no items step", async () => {
  await setup({
    modules: ["dashboard", "clients", "customer_accounts"],
    serve: { overview: emptyOverview, clients: [] },
  });
  const card = await panel("Get your business ready");
  expect(within(card).getByText(/0 of 2 steps done/)).toBeVisible();
  expect(
    within(card).queryByRole("link", { name: "Add or import items" }),
  ).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Add item" })).not.toBeInTheDocument();
});

test("low stock and goods held cards appear only with their modules", async () => {
  await setup();
  const stock = await panel("Low stock");
  expect(await within(stock).findByText("3 items")).toBeVisible();
  expect(within(stock).getByText("Reorder soon")).toBeVisible();
  expect(within(stock).getByText("1 item")).toBeVisible();
  expect(within(stock).getByText("Check the counts")).toBeVisible();
  expect(within(stock).getByText(/456\.000/)).toBeVisible();
  expect(
    within(stock).getByRole("link", { name: "Open inventory" }),
  ).toHaveAttribute("href", "/org/21/inventory");
  const goods = await panel("Goods held");
  expect(await within(goods).findByText("3")).toBeVisible();
  expect(
    within(goods).getByRole("link", { name: "Open goods held" }),
  ).toHaveAttribute("href", "/org/21/goods_ledger");
  cleanup();

  await setup({ modules: ["dashboard", "clients", "customer_accounts", "inventory"] });
  await screen.findByRole("heading", { name: "Low stock" });
  expect(
    screen.queryByRole("heading", { name: "Goods held" }),
  ).not.toBeInTheDocument();
  cleanup();

  await setup({ modules: ["dashboard", "clients", "customer_accounts"] });
  await screen.findByRole("region", { name: "Owed by customers" });
  expect(screen.queryByRole("heading", { name: "Low stock" })).not.toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Goods held" })).not.toBeInTheDocument();
});

test("a viewer sees the figures and lists but no action buttons or checklist", async () => {
  await setup({
    role: "viewer",
    serve: { overview: emptyOverview, clients: [], items: 0 },
  });
  await screen.findByRole("region", { name: "Owed by customers" });
  expect(
    await screen.findByText("No sales or payments have been recorded yet."),
  ).toBeVisible();
  for (const name of ["Record sale", "Record payment", "Add item"])
    expect(screen.queryByRole("link", { name })).not.toBeInTheDocument();
  expect(
    screen.queryByRole("heading", { name: "Get your business ready" }),
  ).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Record|Add/ })).not.toBeInTheDocument();
});

test("a failing overview shows one retry panel and leaves the other sections alone", async () => {
  let failing = true;
  const { user } = await setup({
    serve: {
      overview: (days) =>
        failing
          ? HttpResponse.json({ detail: "Overview is down" }, { status: 500 })
          : overviewResponse(days),
    },
  });
  expect(
    await screen.findByRole("heading", { name: "Customer accounts are unavailable" }),
  ).toBeVisible();
  // The page, its header and the module cards are still there.
  expect(screen.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Record sale" })).toBeVisible();
  expect(await panel("Low stock")).toBeVisible();
  expect(await panel("Goods held")).toBeVisible();
  failing = false;
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(
    await screen.findByRole("region", { name: "Owed by customers" }),
  ).toBeVisible();
  expect(
    screen.queryByRole("heading", { name: "Customer accounts are unavailable" }),
  ).not.toBeInTheDocument();
});

test("a failing stock summary only affects its own card, which can retry", async () => {
  const { user } = await setup({
    serve: {
      stock: HttpResponse.json({ detail: "Stock is down" }, { status: 503 }),
    },
  });
  const stock = await panel("Low stock");
  expect(
    await within(stock).findByRole("button", { name: "Try again" }),
  ).toBeVisible();
  expect(
    await screen.findByRole("region", { name: "Owed by customers" }),
  ).toBeVisible();
  expect(await panel("Goods held")).toBeVisible();
  // Retry succeeds once the route is served again.
  serveRetail();
  await user.click(within(stock).getByRole("button", { name: "Try again" }));
  expect(await within(await panel("Low stock")).findByText("3 items")).toBeVisible();
});

test("a compact invoices card appears only when the org invoices and invoices exist", async () => {
  await setup({
    modules: [...retailModules, "invoices"],
    serve: { invoices: 4 },
  });
  const card = await panel("Invoices");
  expect(await within(card).findByText("4")).toBeVisible();
  expect(within(card).getByText(/77\.000/)).toBeVisible();
  expect(within(card).getByText(/33\.000/)).toBeVisible();
  expect(
    within(card).getByRole("link", { name: "View invoices" }),
  ).toHaveAttribute("href", "/org/21/invoices");
  // None of the invoice command center widgets leak in.
  expect(screen.queryByText(/Retention/i)).not.toBeInTheDocument();
  expect(
    screen.queryByRole("heading", { name: "Project performance" }),
  ).not.toBeInTheDocument();
  cleanup();

  await setup({
    modules: [...retailModules, "invoices"],
    serve: { invoices: 0 },
  });
  await screen.findByRole("region", { name: "Owed by customers" });
  await waitFor(() =>
    expect(
      screen.queryByRole("heading", { name: "Invoices" }),
    ).not.toBeInTheDocument(),
  );
  cleanup();

  await setup({ serve: { invoices: 4 } });
  await screen.findByRole("region", { name: "Owed by customers" });
  expect(
    screen.queryByRole("heading", { name: "Invoices" }),
  ).not.toBeInTheDocument();
});

test("other business types are unchanged, and only get the retail sections when customer accounts is on", async () => {
  const plain = await setup({
    org: coreOrg,
    modules: ["dashboard", "invoices"],
    serve: { invoices: 1 },
  });
  expect(
    await screen.findByRole("heading", { name: "Command Center" }),
  ).toBeVisible();
  expect(
    screen.queryByRole("region", { name: "Owed by customers" }),
  ).not.toBeInTheDocument();
  expect(plain.requests.overview).toHaveLength(0);
  cleanup();

  const mixed = await setup({
    org: coreOrg,
    modules: ["dashboard", "invoices", "clients", "customer_accounts"],
    serve: { invoices: 1 },
  });
  // The command center stays, with the retail sections above its activity lists.
  expect(
    await screen.findByRole("heading", { name: "Command Center" }),
  ).toBeVisible();
  const owed = await screen.findByRole("region", { name: "Owed by customers" });
  expect(await within(owed).findByText(/17\.000/)).toBeVisible();
  expect(mixed.requests.overview.length).toBeGreaterThan(0);
  const retail = await panel("Who owes you");
  expect(
    retail.compareDocumentPosition(
      screen.getByRole("heading", { name: "Invoiced by month" }),
    ) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  // The retail header actions belong to the retail layout only.
  expect(screen.queryByRole("link", { name: "Record sale" })).not.toBeInTheDocument();
});

test("the retail layout has no fixed widths and collapses to one column with 48px targets", async () => {
  await setup();
  const container = document.body;
  await screen.findByRole("region", { name: "Owed by customers" });
  // No inline pixel widths anywhere (jsdom has no layout, so the guarantees live in the CSS checked below).
  expect(container.querySelectorAll("[style*='px']")).toHaveLength(0);

  const css = readFileSync(
    "src/features/dashboard/retail.css",
    "utf8",
  ).replace(/\/\*[\s\S]*?\*\//g, "");
  // Tokens only: no raw pixel values (1px borders and the breakpoints in media queries are the only exceptions).
  expect(
    css.replace(/@media[^{]*/g, "").replace(/\b1px\b/g, ""),
  ).not.toMatch(/\b\d+px\b/);
  // Every grid is built from minmax() tracks, so nothing forces a fixed width.
  const columns = [...css.matchAll(/grid-template-columns:\s*([^;]+);/g)].map(
    (match) => match[1]!.replace(/\s+/g, " "),
  );
  expect(columns.length).toBeGreaterThan(0);
  for (const value of columns)
    expect(value, value).toMatch(/minmax\(|auto minmax\(|auto\)?$/);
  // The two-column area is single column below the tablet breakpoint.
  expect(css).toMatch(
    /@media \(max-width: 839px\)\s*\{\s*\.retail-main-grid\s*\{\s*grid-template-columns:\s*minmax\(0, 1fr\);/,
  );
  // Coarse pointers get 48px targets.
  expect(css).toMatch(
    /@media \(pointer: coarse\)\s*\{[^}]*min-height:\s*var\(--touch-target\)/,
  );
});

test("with the sales module on, Record sale opens the POS route and Recent activity links to all sales", async () => {
  await setup({ modules: [...retailModules, "sales"] });
  expect(await screen.findByRole("link", { name: "Record sale" })).toHaveAttribute(
    "href",
    "/org/21/sales/new",
  );
  // Payments are still recorded against a customer account.
  expect(screen.getByRole("link", { name: "Record payment" })).toHaveAttribute(
    "href",
    "/org/21/customer_accounts?new=payment",
  );
  const recent = await panel("Recent activity");
  expect(
    await within(recent).findByRole("link", { name: /View all sales/ }),
  ).toHaveAttribute("href", "/org/21/sales");
});

test("retail dashboard surfaces overdue customer balances in Needs attention with overdue filter link", async () => {
  await setup({
    serve: {
      overview: (days) =>
        overviewResponse(days, {
          totals: {
            owed_minor: 25000,
            overdue_minor: 15000,
            overdue_accounts_count: 2,
            customers_over_limit: 1,
            customers_owing: 2,
            sales_today_minor: 0,
            sales_month_minor: 0,
            sales_count_month: 0,
            received_today_minor: 0,
            received_month_minor: 0,
            payments_count_month: 0,
          },
        }),
    },
  });

  const attention = await screen.findByRole("region", { name: "Needs attention" });
  expect(attention).toHaveTextContent(/15\.000 overdue/i);
  expect(attention).toHaveTextContent(/2 customers/i);
  expect(attention).toHaveTextContent(/1 account over credit limit/i);
  expect(
    within(attention).getByRole("link", { name: "Review overdue accounts" }),
  ).toHaveAttribute("href", "/org/21/customer_accounts?show=overdue");
});
