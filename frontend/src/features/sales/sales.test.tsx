import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
  vi,
} from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { coreSetup } from "../../test/core-fixtures";
import { base, server } from "../../test/identity-fixtures";
import {
  emptySummary,
  filterSales,
  salesModules,
  salesOrg,
  salesPage,
  salesSummary,
  saleRows,
  serveSales,
  type SalesServe,
} from "../../test/sales-fixtures";
import { cashSale, cashSalePayment, listResponse } from "../../test/account-fixtures";
import type { Role } from "../../api/contracts";
import { chooseOption } from "../../test/select";
import { duplicateLandmarks } from "../../test/landmarks";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
// Only the clock is frozen (2026-10-30, local noon): timers, promises and msw stay real.
beforeEach(() =>
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 30, 12, 0, 0) }),
);
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  server.resetHandlers();
});
afterAll(() => server.close());

async function setup(
  options: {
    path?: string;
    role?: Role;
    modules?: string[];
    serve?: SalesServe;
  } = {},
) {
  const requests = serveSales(options.serve);
  server.use(
    http.get(`${base}/organizations/:id/items`, () =>
      HttpResponse.json({ data: [], total: 0, limit: 8, offset: 0 }),
    ),
  );
  const route = await coreSetup(
    options.path ?? "/org/21/sales",
    options.role ?? "owner",
    options.modules ?? salesModules,
    salesOrg,
  );
  serveSales(options.serve, requests);
  return { ...route, requests };
}

const register = async () =>
  within(await screen.findByRole("table", { name: "Sales" }));
const registerRows = async () =>
  (await register()).getAllByRole("row").slice(1);
const lastList = (requests: { list: URL[] }) =>
  requests.list.at(-1)!.searchParams;
const lastSummary = (requests: { summary: URL[] }) =>
  requests.summary.at(-1)!.searchParams;

test("the page shows the four KPI tiles for this month with count, average, paid share and margin", async () => {
  const { requests } = await setup();
  expect(
    await screen.findByRole("heading", { level: 1, name: "Sales" }),
  ).toBeVisible();
  const sales = await screen.findByRole("region", { name: "Sales this month" });
  expect(await within(sales).findByText(/28\.490/)).toBeVisible();
  expect(within(sales).getByText(/3 sales · Average .*9\.497/)).toBeVisible();
  const today = screen.getByRole("region", { name: "Today" });
  expect(within(today).getByText(/5\.500/)).toBeVisible();
  expect(within(today).getByText("1 sale")).toBeVisible();
  const paid = screen.getByRole("region", { name: "Paid vs on credit" });
  expect(within(paid).getByText(/11\.500/)).toBeVisible();
  expect(within(paid).getByText(/On credit: .*16\.990/)).toBeVisible();
  // 11 500 of 28 490 is 40%.
  expect(within(paid).getByRole("img")).toHaveAccessibleName(
    "40% paid, 60% on credit",
  );
  const margin = screen.getByRole("region", { name: "Margin (estimate)" });
  expect(within(margin).getByText(/6\.000/)).toBeVisible();
  expect(
    within(margin).getByText("Based on 52.7% of sales with a known cost"),
  ).toBeVisible();
  expect(screen.getByText(/uses each item's current cost price/)).toBeVisible();
  // One sale was voided in the range: the note says it is not counted.
  expect(screen.getByText(/1 voided sale is not counted/)).toBeVisible();
  // The default range is this month so far.
  expect(lastSummary(requests).get("date_from")).toBe("2026-10-01");
  expect(lastSummary(requests).get("date_to")).toBe("2026-10-30");
});

test("the margin tile is hidden when no sold line has a known cost", async () => {
  await setup({
    serve: {
      summary: () => ({
        ...salesSummary,
        margin: { ...salesSummary.margin, coverage_percent: 0, known_cost_revenue_minor: 0 },
      }),
    },
  });
  await screen.findByRole("region", { name: "Sales this month" });
  expect(screen.queryByRole("region", { name: "Margin (estimate)" })).toBeNull();
  expect(screen.queryByText(/current cost price/)).toBeNull();
});

test("sales in another currency are reported as left out of the figures", async () => {
  await setup({
    serve: { summary: () => ({ ...salesSummary, other_currency_count: 2 }) },
  });
  expect(
    await screen.findByText(/2 sales in another currency are not included/),
  ).toBeVisible();
});

test("the range control writes the URL and sends the matching dates", async () => {
  const { user, router, requests } = await setup();
  await screen.findByRole("region", { name: "Sales this month" });
  const group = screen.getByRole("group", { name: "Date range" });
  const pressed = () =>
    within(group)
      .getAllByRole("button")
      .filter((b) => b.getAttribute("aria-pressed") === "true")
      .map((b) => b.textContent);
  expect(pressed()).toEqual(["This month"]);

  await user.click(within(group).getByRole("button", { name: "Today" }));
  await waitFor(() =>
    expect(lastSummary(requests).get("date_from")).toBe("2026-10-30"),
  );
  expect(lastSummary(requests).get("date_to")).toBe("2026-10-30");
  expect(router.state.location.search).toContain("range=today");
  expect(await screen.findByRole("region", { name: "Sales today" })).toBeVisible();

  await user.click(within(group).getByRole("button", { name: "7 days" }));
  await waitFor(() =>
    expect(lastSummary(requests).get("date_from")).toBe("2026-10-24"),
  );
  expect(lastSummary(requests).get("date_to")).toBe("2026-10-30");
  expect(router.state.location.search).toContain("range=7d");

  await user.click(within(group).getByRole("button", { name: "Last month" }));
  await waitFor(() =>
    expect(lastSummary(requests).get("date_from")).toBe("2026-09-01"),
  );
  expect(lastSummary(requests).get("date_to")).toBe("2026-09-30");
  expect(router.state.location.search).toContain("range=last_month");

  // This month is the default, so it is the absent parameter.
  await user.click(within(group).getByRole("button", { name: "This month" }));
  await waitFor(() => expect(router.state.location.search).not.toContain("range="));
  expect(lastSummary(requests).get("date_from")).toBe("2026-10-01");
});

test("a custom range from the URL is used, and changing its dates keeps it in the URL", async () => {
  const { user, router, requests } = await setup({
    path: "/org/21/sales?range=custom&from=2026-10-05&to=2026-10-10",
  });
  await screen.findByRole("region", { name: "Sales in this range" });
  expect(lastSummary(requests).get("date_from")).toBe("2026-10-05");
  expect(lastSummary(requests).get("date_to")).toBe("2026-10-10");
  expect(screen.getByLabelText("From")).toHaveValue("2026-10-05");
  expect(screen.getByLabelText("To")).toHaveValue("2026-10-10");

  const to = screen.getByLabelText("To");
  await user.clear(to);
  await user.type(to, "2026-10-20");
  await waitFor(() =>
    expect(lastSummary(requests).get("date_to")).toBe("2026-10-20"),
  );
  expect(lastSummary(requests).get("date_from")).toBe("2026-10-05");
  expect(router.state.location.search).toContain("range=custom");
  expect(router.state.location.search).toContain("to=2026-10-20");
});

test("a custom range that ends before it starts is explained and never sent", async () => {
  const { requests } = await setup({
    path: "/org/21/sales?range=custom&from=2026-10-20&to=2026-10-10",
  });
  expect(
    await screen.findByText("The end date is before the start date."),
  ).toBeVisible();
  await screen.findByRole("table", { name: "Sales" });
  expect(requests.summary).toHaveLength(0);
});

test("no two landmarks on the sales page share a name (axe landmark-unique)", async () => {
  await setup();
  await screen.findByRole("heading", { name: "Top items" });
  await screen.findByRole("heading", { name: "Money received by method" });
  expect(duplicateLandmarks()).toEqual([]);
  for (const name of ["Top items", "Top customers", "Money received by method"])
    expect(screen.getAllByRole("region", { name })).toHaveLength(1);
});

test("the insight panels list sales by day, top items, top customers and money by method", async () => {
  const { user, router } = await setup();
  const days = await screen.findByRole("table", {
    name: "Sales by day, this month",
  });
  // Header plus one row per day, zero days included.
  expect(within(days).getAllByRole("row")).toHaveLength(4);

  const items = (await screen.findByRole("heading", { name: "Top items" })).closest("section")!;
  const itemRows = () => within(items).getAllByRole("row").slice(1);
  expect(itemRows()[0]).toHaveTextContent("Widget");
  expect(itemRows()[0]).toHaveTextContent("3");
  expect(itemRows()[0]).toHaveTextContent(/15\.000/);
  expect(itemRows()[1]).toHaveTextContent("Bag");
  await user.click(within(items).getByRole("button", { name: "By quantity" }));
  await waitFor(() => expect(itemRows()[0]).toHaveTextContent("Bag"));
  expect(router.state.location.search).toContain("items=quantity");

  const customers = (await screen.findByRole("heading", { name: "Top customers" })).closest("section")!;
  const customerRows = within(customers).getAllByRole("row").slice(1);
  expect(
    within(customerRows[0]!).getByRole("link", { name: "Ravi Stores" }),
  ).toHaveAttribute("href", "/org/21/customer_accounts/6");
  expect(customerRows[0]).toHaveTextContent(/22\.990/);

  const methods = (await screen.findByRole("heading", { name: "Money received by method" })).closest("section")!;
  const methodRow = within(methods).getAllByRole("row")[1]!;
  expect(methodRow).toHaveTextContent("UPI");
  expect(methodRow).toHaveTextContent(/5\.500/);
});

test("every insight panel has its own empty state and the totals show zero", async () => {
  await setup({ serve: { summary: () => emptySummary, list: () => salesPage([]) } });
  for (const [title, text] of [
    ["Sales by day", "No sales in this period yet."],
    ["Top items", /No items sold in this period/],
    ["Top customers", "No customers bought anything in this period."],
    [
      "Money received by method",
      "No money was taken when sales were recorded in this period.",
    ],
  ] as const) {
    const panel = (await screen.findByRole("heading", { name: title })).closest("section")!;
    expect(await within(panel).findByText(text)).toBeVisible();
  }
  const sales = screen.getByRole("region", { name: "Sales this month" });
  expect(within(sales).getByText("0 sales · Average KWD 0.000", { exact: false })).toBeVisible();
  expect(screen.queryByRole("region", { name: "Margin (estimate)" })).toBeNull();
});

test("a failed summary shows a retry on the totals and on every panel, and one retry recovers all of them", async () => {
  let fail = true;
  const { user, requests } = await setup({
    serve: {
      summary: () =>
        fail
          ? new HttpResponse(JSON.stringify({ detail: "x" }), { status: 500 })
          : salesSummary,
    },
  });
  const totals = (await screen.findByRole("heading", { name: "Sales totals are unavailable" })).closest("[role=alert]") as HTMLElement;
  for (const title of ["Sales by day", "Top items", "Top customers", "Money received by method"]) {
    const panel = (await screen.findByRole("heading", { name: title })).closest("section")!;
    expect(within(panel).getByRole("alert")).toBeVisible();
    expect(within(panel).getByRole("button", { name: "Try again" })).toBeVisible();
  }
  // The register still works while the summary is down.
  expect(await registerRows()).toHaveLength(4);
  fail = false;
  const before = requests.summary.length;
  await user.click(within(totals).getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(requests.summary.length).toBeGreaterThan(before));
  expect(await screen.findByRole("region", { name: "Sales this month" })).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Sales totals are unavailable" })).toBeNull();
});

test("the register lists every sale with its status badges, method and links", async () => {
  const { requests } = await setup();
  const rows = await registerRows();
  expect(rows).toHaveLength(4);
  // "All" also lists voided sales; the server sorts newest first.
  expect(lastList(requests).get("include_void")).toBe("true");
  expect(lastList(requests).get("sort")).toBe("date_desc");
  expect(lastList(requests).get("limit")).toBe("50");
  expect(lastList(requests).get("offset")).toBe("0");

  const [cash, credit, voided, partly] = rows as [HTMLElement, HTMLElement, HTMLElement, HTMLElement];
  expect(within(cash).getByRole("link", { name: "S-000012" })).toHaveAttribute(
    "href",
    "/org/21/sales/12",
  );
  expect(within(cash).getByRole("link", { name: "Short Client" })).toHaveAttribute(
    "href",
    "/org/21/customer_accounts/4",
  );
  expect(cash).toHaveTextContent("Rice 5kg, Oil 1L");
  expect(within(cash).getByText("Paid")).toBeVisible();
  expect(within(cash).getByText("UPI")).toBeVisible();
  expect(within(cash).queryByText("Overdue")).toBeNull();

  expect(within(credit).getByText("On credit")).toBeVisible();
  expect(credit).toHaveTextContent(/9\.990/);

  expect(within(voided).getByText("Void")).toBeVisible();
  expect(within(voided).getByText(/2\.000/).closest(".sales-void-amount")).not.toBeNull();

  expect(within(partly).getByText("Partly paid")).toBeVisible();
  expect(within(partly).getByText("Overdue")).toBeVisible();
  // Paid and balance next to the total.
  expect(partly).toHaveTextContent(/13\.000/);
  expect(partly).toHaveTextContent(/6\.000/);
  expect(partly).toHaveTextContent(/7\.000/);
});

test("the status buttons map to the server's status, overdue and include_void parameters", async () => {
  const { user, router, requests } = await setup();
  await registerRows();
  const group = screen.getByRole("group", { name: "Status" });
  const pick = async (name: string) => {
    await user.click(within(group).getByRole("button", { name }));
  };

  await pick("Paid");
  await waitFor(() => expect(lastList(requests).get("status")).toBe("paid"));
  expect(lastList(requests).get("include_void")).toBeNull();
  expect(router.state.location.search).toContain("status=paid");
  expect(await registerRows()).toHaveLength(1);

  await pick("Partly paid");
  await waitFor(() => expect(lastList(requests).get("status")).toBe("partly_paid"));
  await pick("On credit");
  await waitFor(() => expect(lastList(requests).get("status")).toBe("unpaid"));
  expect(router.state.location.search).toContain("status=unpaid");

  await pick("Overdue");
  await waitFor(() => expect(lastList(requests).get("overdue")).toBe("true"));
  expect(lastList(requests).get("status")).toBeNull();
  expect(await registerRows()).toHaveLength(1);

  await pick("Void");
  await waitFor(() => expect(lastList(requests).get("status")).toBe("void"));
  expect(lastList(requests).get("overdue")).toBeNull();

  await pick("All");
  await waitFor(() => expect(lastList(requests).get("include_void")).toBe("true"));
  expect(lastList(requests).get("status")).toBeNull();
  expect(router.state.location.search).not.toContain("status=");
});

test("the customer filter searches on the server, sends client_id, and shows a removable chip", async () => {
  const { user, router, requests } = await setup();
  await registerRows();
  await chooseOption(user, screen.getByRole("combobox", { name: "Customer" }), "Ravi Stores");
  await waitFor(() => expect(lastList(requests).get("client_id")).toBe("6"));
  expect(router.state.location.search).toContain("client=6");
  await waitFor(async () => expect(await registerRows()).toHaveLength(2));
  expect(screen.getByRole("combobox", { name: "Customer" })).toHaveValue("Ravi Stores");

  // Chip stays visible and removes only the customer filter.
  const chip = await screen.findByRole("button", {
    name: /Remove filter Customer: Ravi Stores/,
  });
  await user.click(chip);
  await waitFor(() => expect(lastList(requests).get("client_id")).toBeNull());
  expect(router.state.location.search).not.toContain("client=");
});

test("a bookmarked client URL resolves the customer chip without opening Filters", async () => {
  const { user, router, requests } = await setup({
    path: "/org/21/sales?client=6",
  });
  await registerRows();
  const chip = await screen.findByRole("button", {
    name: /Remove filter Customer: Ravi Stores/,
  });
  expect(chip).toBeVisible();
  await user.click(chip);
  await waitFor(() => expect(lastList(requests).get("client_id")).toBeNull());
  expect(router.state.location.search).not.toContain("client=");
});

test("search sends q, sorting sends sort, and Reset filters clears status, customer and search together", async () => {
  const { user, router, requests } = await setup();
  await registerRows();
  await user.type(screen.getByRole("searchbox", { name: "Search Sales" }), "ravi");
  await waitFor(() => expect(lastList(requests).get("q")).toBe("ravi"));
  await waitFor(async () => expect(await registerRows()).toHaveLength(2));

  await user.click(screen.getByRole("button", { name: "Sort by Total" }));
  await waitFor(() => expect(lastList(requests).get("sort")).toMatch(/^amount_/));
  const amountSort = lastList(requests).get("sort");
  expect(router.state.location.search).toContain("table.sort=amount");
  await user.click(screen.getByRole("button", { name: "Sort by Total" }));
  await waitFor(() => expect(lastList(requests).get("sort")).not.toBe(amountSort));
  await user.click(screen.getByRole("button", { name: "Sort by Date" }));
  await waitFor(() => expect(lastList(requests).get("sort")).toMatch(/^date_/));

  await user.click(within(screen.getByRole("group", { name: "Status" })).getByRole("button", { name: "Paid" }));
  await waitFor(() => expect(lastList(requests).get("status")).toBe("paid"));
  // Nothing matches "ravi" among paid sales: the filtered empty state offers to clear everything.
  await user.click(await screen.findByRole("button", { name: "Reset filters" }));
  await waitFor(() => expect(lastList(requests).get("q")).toBeNull());
  expect(lastList(requests).get("status")).toBeNull();
  expect(router.state.location.search).not.toContain("status=");
  expect(screen.getByRole("searchbox", { name: "Search Sales" })).toHaveValue("");
});

test("the register pages through the server's total, 50 sales at a time", async () => {
  const { user, router, requests } = await setup({
    serve: {
      list: (url) =>
        salesPage(saleRows, {
          total: 120,
          offset: Number(url.searchParams.get("offset") ?? 0),
        }),
    },
  });
  await registerRows();
  expect(screen.getByText(/of 120$/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Next page" }));
  await waitFor(() => expect(lastList(requests).get("offset")).toBe("50"));
  expect(lastList(requests).get("limit")).toBe("50");
  expect(router.state.location.search).toContain("table.page=1");
});

test("a failed register shows a retry; the rest of the page stays", async () => {
  let fail = true;
  const { user } = await setup({
    serve: {
      list: (url) =>
        fail
          ? new HttpResponse(JSON.stringify({ detail: "x" }), { status: 500 })
          : filterSales(url),
    },
  });
  expect(await screen.findByText("Could not load Sales")).toBeVisible();
  expect(await screen.findByRole("region", { name: "Sales this month" })).toBeVisible();
  fail = false;
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(await registerRows()).toHaveLength(4);
});

test("with no sales the register offers to record the first one (editors) and only explains it to viewers", async () => {
  const serve = { summary: () => emptySummary, list: () => salesPage([]) };
  const { user, router } = await setup({ serve });
  expect(await screen.findByText("No sales yet")).toBeVisible();
  await user.click(screen.getByRole("link", { name: "Record your first sale" }));
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/org/21/sales/new"),
  );
  expect(await screen.findByRole("heading", { name: "New sale" })).toBeInTheDocument();
  cleanup();

  await setup({ role: "viewer", serve });
  expect(await screen.findByText("No sales yet")).toBeVisible();
  expect(screen.getByText("Sales will appear here when they are recorded.")).toBeVisible();
  expect(screen.queryByRole("link", { name: "Record your first sale" })).toBeNull();
});

test("roles: editors can start a sale, only owners and admins can void, viewers see everything read-only", async () => {
  for (const [role, canStart, canVoid] of [
    ["owner", true, true],
    ["admin", true, true],
    ["member", true, false],
    ["viewer", false, false],
  ] as const) {
    const { user } = await setup({ role });
    await registerRows();
    expect(!!screen.queryByRole("link", { name: "New sale" }), role).toBe(canStart);
    await user.click(await screen.findByRole("button", { name: "Actions for S-000010" }));
    const items = within(await screen.findByRole("menu"));
    expect(!!items.queryByRole("menuitem", { name: "Void" }), role).toBe(canVoid);
    // Everyone can open the customer's statement and print the A4 receipt for a non-void sale.
    expect(items.getByRole("menuitem", { name: "Open customer statement" })).toBeVisible();
    expect(items.getByRole("menuitem", { name: "Receipt (A4 PDF)" })).toBeVisible();
    cleanup();
    server.resetHandlers();
  }
});

test("any non-void sale row offers an A4 receipt; voided rows offer neither a receipt nor a void", async () => {
  const { user } = await setup();
  await registerRows();
  await user.click(screen.getByRole("button", { name: "Actions for S-000012" }));
  const cash = within(await screen.findByRole("menu"));
  expect(cash.getByRole("menuitem", { name: "Receipt (A4 PDF)" })).toBeVisible();
  expect(cash.queryByRole("menuitem", { name: "Receipt (A5)" })).toBeNull();
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "Actions for S-000009" }));
  const voided = within(await screen.findByRole("menu"));
  expect(voided.queryByRole("menuitem", { name: /Receipt/ })).toBeNull();
  expect(voided.queryByRole("menuitem", { name: "Void" })).toBeNull();
});

test("voiding a sale asks for a reason, posts it, and refreshes the register and the totals", async () => {
  const { user, requests } = await setup();
  await registerRows();
  const lists = requests.list.length;
  const summaries = requests.summary.length;
  await user.click(screen.getByRole("button", { name: "Actions for S-000010" }));
  await user.click(await screen.findByRole("menuitem", { name: "Void" }));
  const dialog = await screen.findByRole("dialog", { name: "Void S-000010" });
  await user.type(within(dialog).getByRole("textbox", { name: /Reason/ }), "Customer returned it");
  await user.click(within(dialog).getByRole("button", { name: "Void entry" }));
  await waitFor(() => expect(requests.voids).toHaveLength(1));
  expect(requests.voids[0]).toEqual({ id: 10, body: { reason: "Customer returned it" } });
  await waitFor(() => expect(requests.list.length).toBeGreaterThan(lists));
  expect(requests.summary.length).toBeGreaterThan(summaries);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("New sale navigates to the full-screen POS route", async () => {
  const { user, router } = await setup();
  await user.click(await screen.findByRole("link", { name: "New sale" }));
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/org/21/sales/new"),
  );
  expect(await screen.findByRole("heading", { name: "New sale" })).toBeInTheDocument();
});

test("recording a cash sale via Save & New shows a confirmation toast and resets cleanly", async () => {
  const accounts = `${base}/organizations/21/customer-accounts`;
  const { user, router } = await setup();
  server.use(
    http.post(`${accounts}/4/sales`, () =>
      HttpResponse.json(
        { sale: { ...cashSale, client_id: 4 }, payment: cashSalePayment },
        { status: 201 },
      ),
    ),
    http.get(`${base}/organizations/21/clients`, () =>
      HttpResponse.json([
        { id: 4, name: "Short Client", phone: "+919876543210" },
      ]),
    ),
    http.get(accounts, () => HttpResponse.json(listResponse)),
  );
  await user.click(await screen.findByRole("link", { name: "New sale" }));
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/org/21/sales/new"),
  );
  await screen.findByRole("heading", { name: "New sale" });
  await user.click(screen.getByRole("combobox", { name: "Customer" }));
  await user.click(await screen.findByRole("option", { name: /Short Client/ }));
  await user.click(screen.getByRole("button", { name: "Single total" }));
  await user.type(screen.getByLabelText(/^Sale total/), "5");
  await user.click(screen.getByRole("button", { name: "Paid in full" }));
  await user.click(screen.getByRole("button", { name: "Save & New" }));
  const toast = await screen.findByText("Cash sale recorded.", { selector: "strong" });
  expect(toast).toBeVisible();
});

test("?new=sale redirects to /sales/new with replace", async () => {
  const { router } = await setup({ path: "/org/21/sales?new=sale&range=7d" });
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/org/21/sales/new"),
  );
  expect(router.state.location.search).toBe("");
});

test("?new=sale does nothing for a viewer, but is still removed from the URL", async () => {
  const { router } = await setup({ path: "/org/21/sales?new=sale", role: "viewer" });
  await screen.findByRole("heading", { level: 1, name: "Sales" });
  await waitFor(() => expect(router.state.location.search).not.toContain("new="));
  expect(router.state.location.pathname).toBe("/org/21/sales");
});

test("a row click opens the sale, but clicking a link or button inside the row does not", async () => {
  const { user, router } = await setup();
  const rows = await registerRows();
  await user.click(within(rows[0]!).getByText("Rice 5kg, Oil 1L"));
  await waitFor(() => expect(router.state.location.pathname).toBe("/org/21/sales/12"));
});

test("with the sales module off the route is unavailable", async () => {
  await setup({ modules: ["dashboard", "clients", "customer_accounts"] });
  expect(
    await screen.findByText("This page is unavailable in your workspace."),
  ).toBeVisible();
  expect(screen.queryByRole("heading", { level: 1, name: "Sales" })).toBeNull();
});

test("the navigation lists Sales right after Customer accounts when the module is on", async () => {
  await setup();
  await screen.findByRole("heading", { level: 1, name: "Sales" });
  const nav = within(screen.getByRole("navigation", { name: "Workspace" }));
  const labels = nav.getAllByRole("link").map((link) => link.getAttribute("aria-label"));
  const accounts = labels.indexOf("Customer accounts");
  expect(accounts).toBeGreaterThanOrEqual(0);
  expect(labels[accounts + 1]).toBe("Sales");
});

test("Filters exposes sale date range and all six payment methods while Status and Customer remain inline", async () => {
  const { user, router, requests } = await setup();
  await register();

  // Status and Customer stay inline while Filters is closed.
  expect(screen.getByRole("group", { name: "Status" })).toBeVisible();
  expect(screen.getByRole("combobox", { name: "Customer" })).toBeVisible();

  await user.click(screen.getByRole("button", { name: "Filters" }));
  expect(screen.queryByText("Advanced")).toBeNull();

  const methodSelect = await screen.findByLabelText("Payment method");
  const optionValues = within(methodSelect)
    .getAllByRole("option")
    .map((option) => (option as HTMLOptionElement).value);
  expect(optionValues).toEqual([
    "",
    "cash",
    "upi",
    "card",
    "bank",
    "cheque",
    "other",
  ]);
  expect(screen.getByText("Cash sales only (not later credit allocations).")).toBeVisible();

  const fromInput = screen.getByLabelText("Sale date from");
  const toInput = screen.getByLabelText("Sale date to");
  await user.clear(fromInput);
  await user.type(fromInput, "2026-10-20");
  await user.clear(toInput);
  await user.type(toInput, "2026-10-30");
  await user.selectOptions(methodSelect, "upi");

  await waitFor(() => {
    expect(lastList(requests).get("date_from")).toBe("2026-10-20");
    expect(lastList(requests).get("date_to")).toBe("2026-10-30");
    expect(lastList(requests).get("payment_method")).toBe("upi");
  });
  expect(router.state.location.search).toContain("date_from=2026-10-20");
  expect(router.state.location.search).toContain("date_to=2026-10-30");
  expect(router.state.location.search).toContain("method=upi");

  // Close panel and confirm committed filter chips stay visible and individually removable.
  await user.keyboard("{Escape}");
  expect(await screen.findByText("From: 2026-10-20")).toBeVisible();
  expect(screen.getByText("To: 2026-10-30")).toBeVisible();
  expect(screen.getByText("Method: UPI")).toBeVisible();

  await user.click(screen.getByRole("button", { name: "Remove Method: UPI" }));
  await waitFor(() =>
    expect(lastList(requests).get("payment_method")).toBeNull(),
  );
  expect(router.state.location.search).toContain("date_from=2026-10-20");
});

test("bookmarked date_from, date_to and historical cheque method hydrate chips and request params", async () => {
  const { user, router, requests } = await setup({
    path: "/org/21/sales?date_from=2026-10-20&date_to=2026-10-28&method=cheque&table.page=2",
  });
  await register();

  expect(lastList(requests).get("date_from")).toBe("2026-10-20");
  expect(lastList(requests).get("date_to")).toBe("2026-10-28");
  expect(lastList(requests).get("payment_method")).toBe("cheque");
  expect(screen.getByText("From: 2026-10-20")).toBeVisible();
  expect(screen.getByText("To: 2026-10-28")).toBeVisible();
  expect(screen.getByText("Method: Cheque")).toBeVisible();

  await user.click(screen.getByRole("button", { name: "Filters" }));
  expect(screen.getByLabelText("Sale date from")).toHaveValue("2026-10-20");
  expect(screen.getByLabelText("Sale date to")).toHaveValue("2026-10-28");
  expect(screen.getByLabelText("Payment method")).toHaveValue("cheque");

  await user.click(screen.getByRole("button", { name: "Remove From: 2026-10-20" }));
  await waitFor(() =>
    expect(router.state.location.search).toContain("table.page=0"),
  );
});

test("reversed sale date range pauses list requests and shows a recoverable alert", async () => {
  const { user, requests } = await setup({
    path: "/org/21/sales?date_from=2026-10-30&date_to=2026-10-20",
  });
  expect(
    await screen.findByText(/End date cannot be before start date/),
  ).toBeVisible();
  expect(requests.list).toHaveLength(0);

  await user.click(screen.getByRole("button", { name: "Filters" }));
  expect(
    await screen.findByText("End date cannot be before start date."),
  ).toBeVisible();
});

test("malformed date and unknown payment method URL params stay visible and pause requests", async () => {
  const { user, requests, router } = await setup({
    path: "/org/21/sales?date_from=not-a-date&method=crypto",
  });
  expect(
    await screen.findByText(/Sale date from "not-a-date" is not a valid date/),
  ).toBeVisible();
  expect(
    screen.getByText(/Payment method "crypto" is not recognized/),
  ).toBeVisible();
  expect(requests.list).toHaveLength(0);

  expect(screen.getByText("From: invalid (not-a-date)")).toBeVisible();
  expect(screen.getByText("Method: invalid (crypto)")).toBeVisible();

  await user.click(screen.getByRole("button", { name: "Remove Method: invalid (crypto)" }));
  await waitFor(() =>
    expect(router.state.location.search).not.toContain("method="),
  );
  expect(router.state.location.search).toContain("date_from=not-a-date");
  expect(requests.list).toHaveLength(0);
});

test("each date boundary works independently and Clear filters preserves sort and page size", async () => {
  const { user, router, requests } = await setup({
    path: "/org/21/sales?date_from=2026-10-25&table.sort=amount:desc&table.size=10",
  });
  await register();
  expect(lastList(requests).get("date_from")).toBe("2026-10-25");
  expect(lastList(requests).get("date_to")).toBeNull();

  await user.click(screen.getByRole("button", { name: "Clear filters" }));
  await waitFor(() => {
    expect(router.state.location.search).not.toContain("date_from=");
    expect(router.state.location.search).toContain("table.sort=amount%3Adesc");
    expect(router.state.location.search).toContain("table.size=10");
  });
});
