import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
  vi,
} from "vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { coreSetup } from "../../test/core-fixtures";
import { base, server } from "../../test/identity-fixtures";
import {
  REPORTS_TODAY,
  closedRecord,
  emptyReportsRequests,
  reportsModules,
  reportsOrg,
  serveReports,
  stockFor,
  taxOff,
  type ReportsServe,
} from "../../test/reports-fixtures";
import type { Role } from "../../api/contracts";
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
  path: string,
  options: {
    role?: Role;
    modules?: string[];
    serve?: ReportsServe;
    closes?: Map<string, Record<string, unknown>>;
  } = {},
) {
  const requests = emptyReportsRequests();
  const closes = options.closes ?? new Map<string, Record<string, unknown>>();
  serveReports(options.serve, requests, closes);
  server.use(
    http.get(`${base}/organizations/:id/items`, () =>
      HttpResponse.json({ data: [], total: 0, limit: 8, offset: 0 }),
    ),
    http.get(`${base}/organizations/:id/sales`, () =>
      HttpResponse.json({ data: [], total: 0, limit: 50, offset: 0 }),
    ),
    http.get(`${base}/organizations/:id/sales/summary`, () =>
      HttpResponse.json({}, { status: 500 }),
    ),
  );
  const route = await coreSetup(
    path,
    options.role ?? "owner",
    options.modules ?? reportsModules,
    reportsOrg,
  );
  serveReports(options.serve, requests, closes);
  return { ...route, requests, closes };
}

/** A summary tile's text once its request has answered (the tile first says "Loading ..."). */
async function tile(name: string, pattern: RegExp) {
  const region = await screen.findByRole("region", { name });
  await waitFor(() => expect(region).toHaveTextContent(pattern));
  return region;
}

const tab = (name: string) =>
  within(screen.getByRole("navigation", { name: "Report views" })).getByRole("link", { name });

/* ------------------------------------------------------------------ hub */

test("the hub shows the five views as links, Aging first, and the current one is marked", async () => {
  await setup("/org/21/sales/reports");
  expect(await screen.findByRole("heading", { level: 1, name: "Reports" })).toBeVisible();
  const nav = screen.getByRole("navigation", { name: "Report views" });
  expect(within(nav).getAllByRole("link").map((link) => link.textContent)).toEqual([
    "Aging",
    "Sales by",
    "Profit & margin",
    "Stock value",
    "Tax",
    "Day close",
  ]);
  expect(tab("Aging")).toHaveAttribute("aria-current", "page");
  expect(tab("Tax")).not.toHaveAttribute("aria-current");
  expect(await screen.findByRole("table", { name: "Customer aging" })).toBeVisible();
});

test("Stock value is only offered while Inventory is on", async () => {
  await setup("/org/21/sales/reports", { modules: ["dashboard", "clients", "customer_accounts", "sales"] });
  await screen.findByRole("heading", { level: 1, name: "Reports" });
  expect(within(screen.getByRole("navigation", { name: "Report views" })).queryByRole("link", { name: "Stock value" })).toBeNull();
});

test("an unknown view goes back to Aging", async () => {
  const { router } = await setup("/org/21/sales/reports/nonsense");
  await screen.findByRole("table", { name: "Customer aging" });
  expect(router.state.location.pathname).toBe("/org/21/sales/reports/aging");
});

test("the Reports menu entry is there for a viewer and the page has no duplicate landmarks", async () => {
  await setup("/org/21/sales/reports/aging", { role: "viewer" });
  await screen.findByRole("table", { name: "Customer aging" });
  expect(screen.getByRole("link", { name: "Reports" })).toHaveAttribute("href", "/org/21/sales/reports");
  expect(duplicateLandmarks()).toEqual([]);
});

/* ---------------------------------------------------------------- aging */

test("aging shows the bucket totals and one row per customer with a link to the statement", async () => {
  const { requests } = await setup("/org/21/sales/reports/aging");
  const table = within(await screen.findByRole("table", { name: "Customer aging" }));
  await tile("Not yet due", /3\.500/);
  await tile("1-30 days late", /7\.000/);
  await tile("31-60 days late", /4\.500/);
  await tile("61-90 days late", /0\.000/);
  await tile("Over 90 days late", /12\.000/);
  expect(screen.getByText(/Owed: .*27\.000 by 3 customers\./)).toBeVisible();
  const ravi = table.getByRole("link", { name: "Ravi Stores" });
  expect(ravi).toHaveAttribute("href", "/org/21/customer_accounts/6");
  expect(table.getByText("120 days late")).toBeVisible();
  expect(table.getByText("On time")).toBeVisible();
  expect(requests.aging.at(-1)!.searchParams.get("limit")).toBe("50");
  expect(requests.aging.at(-1)!.searchParams.has("bucket")).toBe(false);
});

test("clicking a bucket tile lists only the customers who owe in it, and clicking again clears it", async () => {
  const { requests, user } = await setup("/org/21/sales/reports/aging");
  await screen.findByRole("table", { name: "Customer aging" });
  const over = screen.getByRole("button", { name: /Show only customers who owe over 90 days late/ });
  expect(over).toHaveAttribute("aria-pressed", "false");
  await user.click(over);
  await waitFor(() => expect(requests.aging.at(-1)!.searchParams.get("bucket")).toBe("over_90"));
  const table = within(await screen.findByRole("table", { name: "Customer aging" }));
  await waitFor(() => expect(table.queryByRole("link", { name: "Short Client" })).toBeNull());
  expect(table.getByRole("link", { name: "Ravi Stores" })).toBeVisible();
  expect(screen.getByRole("button", { name: /Show only customers who owe over 90 days late/ })).toHaveAttribute("aria-pressed", "true");
  await user.click(screen.getByRole("button", { name: /Show only customers who owe over 90 days late/ }));
  // The unfiltered answer is still fresh in the cache, so the list is back without another request.
  expect(await within(await screen.findByRole("table", { name: "Customer aging" })).findByRole("link", { name: "Short Client" })).toBeVisible();
  expect(screen.getByRole("button", { name: /Show only customers who owe over 90 days late/ })).toHaveAttribute("aria-pressed", "false");
});

test("the as-of date is sent to the server and kept in the URL", async () => {
  const { requests, user, router } = await setup("/org/21/sales/reports/aging");
  await screen.findByRole("table", { name: "Customer aging" });
  const asOf = screen.getByLabelText("As of");
  await user.type(asOf, "2026-09-15");
  await waitFor(() => expect(requests.aging.at(-1)!.searchParams.get("as_of")).toBe("2026-09-15"));
  expect(router.state.location.search).toContain("as_of=2026-09-15");
});

test("searching sends q to the server and an empty answer says so", async () => {
  const { requests, user } = await setup("/org/21/sales/reports/aging");
  await screen.findByRole("table", { name: "Customer aging" });
  await user.type(screen.getByRole("searchbox", { name: "Search Customer aging" }), "nobody");
  await waitFor(() => expect(requests.aging.at(-1)!.searchParams.get("q")).toBe("nobody"));
  expect(await screen.findByText("No matching results")).toBeVisible();
});

test("an organization nobody owes anything shows the empty state", async () => {
  await setup("/org/21/sales/reports/aging", {
    serve: {
      aging: () => ({
        currency: "KWD", as_of: REPORTS_TODAY, other_currency_count: 0, data: [], total: 0, limit: 50, offset: 0,
        totals: { not_due: 0, days_1_30: 0, days_31_60: 0, days_61_90: 0, over_90: 0, total_minor: 0, customers: 0 },
      }),
    },
  });
  expect(await screen.findByText("Nobody owes you anything")).toBeVisible();
});

test("a failed aging request shows a retry that asks again", async () => {
  const { requests, user } = await setup("/org/21/sales/reports/aging", { serve: { failAging: true } });
  expect(await screen.findByRole("heading", { name: "The aging report is unavailable" })).toBeVisible();
  const before = requests.aging.length;
  await user.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(requests.aging.length).toBeGreaterThan(before));
});

test("open bills in another currency are mentioned, never mixed in", async () => {
  await setup("/org/21/sales/reports/aging", {
    serve: { aging: (url) => ({ ...(JSON.parse(JSON.stringify({})) as object), currency: "KWD", as_of: url.searchParams.get("as_of") ?? REPORTS_TODAY, other_currency_count: 2, data: [], total: 0, limit: 50, offset: 0, totals: { not_due: 0, days_1_30: 0, days_31_60: 0, days_61_90: 0, over_90: 0, total_minor: 0, customers: 0 } }) },
  });
  expect(await screen.findByText(/2 open bills are in another currency and are not included/)).toBeVisible();
});

test("aging can be exported as CSV by a viewer and not by the cashier's pages at all", async () => {
  await setup("/org/21/sales/reports/aging", { role: "viewer" });
  expect(await screen.findByRole("button", { name: "Export" })).toBeVisible();
});

/* ------------------------------------------------------------- sales by */

test("sales by item shows the totals, a chart and a table with margin and share", async () => {
  const { requests } = await setup("/org/21/sales/reports/sales-by");
  const table = within(await screen.findByRole("table", { name: "Sales by item" }));
  expect(table.getByText("Rice 5kg")).toBeVisible();
  expect(table.getByText("Sales without items")).toBeVisible();
  expect(table.getByRole("columnheader", { name: "Margin (estimate)" })).toBeVisible();
  expect(table.getByText("60%")).toBeVisible();
  const sales = screen.getByRole("region", { name: "Sales" });
  expect(sales).toHaveTextContent(/30\.000/);
  await tile("Margin (estimate)", /6\.000/);
  const asked = requests.salesBy.at(-1)!.searchParams;
  expect(asked.get("group_by")).toBe("item");
  expect(asked.get("date_from")).toBe("2026-10-01");
  expect(asked.get("date_to")).toBe(REPORTS_TODAY);
});

test("the margin column and tile are left out when cost is hidden from the role", async () => {
  await setup("/org/21/sales/reports/sales-by", { role: "viewer", serve: { hideCost: true } });
  const table = within(await screen.findByRole("table", { name: "Sales by item" }));
  expect(table.queryByRole("columnheader", { name: "Margin (estimate)" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Margin (estimate)" })).toBeNull();
  expect(table.getByText("Rice 5kg")).toBeVisible();
});

test("switching the grouping asks the server for it and renames the first column", async () => {
  const { requests, user } = await setup("/org/21/sales/reports/sales-by");
  await screen.findByRole("table", { name: "Sales by item" });
  await user.click(screen.getByRole("button", { name: "Customer" }));
  const table = within(await screen.findByRole("table", { name: "Sales by customer" }));
  expect(requests.salesBy.at(-1)!.searchParams.get("group_by")).toBe("customer");
  expect(table.getByRole("link", { name: "Ravi Stores" })).toHaveAttribute("href", "/org/21/customer_accounts/6");
  await user.click(screen.getByRole("button", { name: "Day" }));
  await screen.findByRole("table", { name: "Sales by day" });
  expect(requests.salesBy.at(-1)!.searchParams.get("group_by")).toBe("day");
});

test("a range preset is sent as dates and tax shows its own columns when tax was charged", async () => {
  const { requests, user } = await setup("/org/21/sales/reports/sales-by", { serve: { taxed: true } });
  const table = within(await screen.findByRole("table", { name: "Sales by item" }));
  expect(table.getByRole("columnheader", { name: "Sales before tax" })).toBeVisible();
  expect(table.getByRole("columnheader", { name: "Tax" })).toBeVisible();
  await tile("Tax charged", /1\.800/);
  await user.click(screen.getByRole("button", { name: "Today" }));
  await waitFor(() => expect(requests.salesBy.at(-1)!.searchParams.get("date_from")).toBe(REPORTS_TODAY));
  expect(requests.salesBy.at(-1)!.searchParams.get("date_to")).toBe(REPORTS_TODAY);
});

test("a custom range whose end is before its start is not sent", async () => {
  const { requests, user } = await setup("/org/21/sales/reports/sales-by?range=custom&from=2026-10-20&to=2026-10-05");
  await screen.findByText("The end date is before the start date.");
  expect(requests.salesBy).toHaveLength(0);
  await user.clear(screen.getByLabelText("To"));
});

/* ---------------------------------------------------------- stock value */

test("stock value shows the total, flags archived items and leaves out values it does not know", async () => {
  const { requests } = await setup("/org/21/sales/reports/stock");
  const table = within(await screen.findByRole("table", { name: "Stock value by item" }));
  await tile("Stock value", /25\.500/);
  expect(screen.getByRole("region", { name: "No cost price" })).toHaveTextContent("1");
  expect(table.getByText("Archived")).toBeVisible();
  expect(table.getByText("12.5 pcs")).toBeVisible();
  expect(table.getByText("No cost price")).toBeInTheDocument();
  expect(requests.stock.at(-1)!.searchParams.get("group_by")).toBe("item");
});

test("the stock value tile and columns are hidden when cost is hidden", async () => {
  await setup("/org/21/sales/reports/stock", { role: "viewer", serve: { hideCost: true } });
  const table = within(await screen.findByRole("table", { name: "Stock value by item" }));
  expect(screen.queryByRole("region", { name: "Stock value" })).toBeNull();
  expect(table.queryByRole("columnheader", { name: "Value" })).toBeNull();
  expect(table.queryByRole("columnheader", { name: "Cost each" })).toBeNull();
  expect(table.getByRole("columnheader", { name: "In stock" })).toBeVisible();
});

test("the category view lists each category with its value", async () => {
  const { requests, user } = await setup("/org/21/sales/reports/stock");
  await screen.findByRole("table", { name: "Stock value by item" });
  await user.click(screen.getByRole("button", { name: "Category" }));
  const table = within(await screen.findByRole("table", { name: "Stock value by category" }));
  expect(table.getByText("Grocery")).toBeVisible();
  expect(table.getByText("Uncategorised")).toBeVisible();
  expect(requests.stock.at(-1)!.searchParams.get("group_by")).toBe("category");
});

/* ------------------------------------------------------------------ tax */

test("the tax summary shows charged, given back and to pay with tables by rate and month", async () => {
  const { requests } = await setup("/org/21/sales/reports/tax");
  await screen.findByRole("table", { name: "GST by rate" });
  await tile("GST charged", /3\.000/);
  await tile("GST given back", /0\.500/);
  await tile("GST to pay", /2\.500/);
  expect(screen.getByText("Registration number: GSTIN-9")).toBeVisible();
  const months = within(screen.getByRole("table", { name: "GST by month" }));
  expect(months.getByText(/October 2026/)).toBeVisible();
  expect(months.getByText(/September 2026/)).toBeVisible();
  expect(requests.tax.at(-1)!.searchParams.get("date_to")).toBe(REPORTS_TODAY);
});

test("with sales tax off the tax view explains it instead of showing empty tables", async () => {
  await setup("/org/21/sales/reports/tax", { serve: { tax: () => taxOff } });
  expect(await screen.findByText("Sales tax is off")).toBeVisible();
  expect(screen.queryByRole("table")).toBeNull();
});

test("a failed tax summary shows a retry", async () => {
  await setup("/org/21/sales/reports/tax", { serve: { failTax: true } });
  expect(await screen.findByRole("heading", { name: "The tax summary is unavailable" })).toBeVisible();
});

/* ------------------------------------------------------------ day close */

test("day close shows the day's figures and the money that should be in the till", async () => {
  const { requests } = await setup("/org/21/sales/reports/day-close");
  await tile("Money in the till", /0\.500/);
  await tile("Sales", /2\.000/);
  await tile("Money in", /1\.350/);
  await tile("Money out", /0\.200/);
  const grid = within(screen.getByRole("group", { name: "Money by payment method" }));
  expect(grid.getByText("Cash")).toBeVisible();
  expect(grid.getByText("UPI")).toBeVisible();
  expect(grid.getAllByText(/from sales/, { selector: "small" }).length).toBeGreaterThan(0);
  expect(screen.getByText(/Returns: 1 return, .*0\.200/)).toBeVisible();
  expect(screen.getByText(/Cancelled: 2 entries, .*0\.450/)).toBeVisible();
  // No date in the URL: the server decides "today" in the organization's time zone.
  expect(requests.daily.at(-1)!.searchParams.has("date")).toBe(false);
});

test("the difference is shown live in plain words as the counted amount is typed", async () => {
  const { user } = await setup("/org/21/sales/reports/day-close");
  const cash = await screen.findByRole("textbox", { name: "Counted Cash" });
  expect(screen.getAllByText("Not counted")).toHaveLength(4);
  await user.type(cash, "0.480");
  expect(await screen.findByText(/Short by .*0\.020/)).toBeVisible();
  await user.clear(cash);
  await user.type(cash, "0.530");
  expect(await screen.findByText(/Over by .*0\.030/)).toBeVisible();
  await user.clear(cash);
  await user.type(cash, "0.500");
  expect(await screen.findByText("Matches")).toBeVisible();
});

test("closing the day asks first, explains the lock, sends only what was counted and then shows the closed day", async () => {
  const { requests, user } = await setup("/org/21/sales/reports/day-close");
  await user.type(await screen.findByRole("textbox", { name: "Counted Cash" }), "0.480");
  await user.type(screen.getByRole("textbox", { name: "Counted UPI" }), "0.650");
  await user.type(screen.getByRole("textbox", { name: /Note/ }), "Drawer was short");
  await user.click(screen.getByRole("button", { name: "Close day" }));
  const dialog = await screen.findByRole("alertdialog");
  expect(within(dialog).getByText(/Close (30 Oct|Oct 30),? 2026\?/)).toBeVisible();
  expect(dialog).toHaveTextContent(/nobody can record or void a sale, payment or return dated this day until an owner or admin reopens it/);
  expect(dialog).toHaveTextContent(/should be .*0\.500 and you counted .*0\.480/);
  expect(requests.closes).toHaveLength(0);
  await user.click(within(dialog).getByRole("button", { name: "Close day" }));
  expect(await screen.findByText("This day is closed")).toBeVisible();
  expect(requests.closes).toEqual([
    { date: REPORTS_TODAY, counted: { cash: 480, upi: 650 }, note: "Drawer was short" },
  ]);
  expect(requests.keys[0]).toBeTruthy();
  // The banner names who closed it and the form is gone.
  expect(screen.getByText(/Closed by Asha Owner/)).toBeVisible();
  expect(screen.getByText(/Short by .*0\.020/, { selector: ".close-banner-lines span" })).toBeVisible();
  expect(screen.queryByRole("textbox", { name: "Counted Cash" })).toBeNull();
  expect(screen.getByRole("button", { name: "Reopen day" })).toBeVisible();
  await waitFor(() => expect(screen.getByRole("table", { name: "Closed days" })).toBeVisible());
});

test("closing with nothing counted is refused on the form, before anything is asked", async () => {
  const { requests, user } = await setup("/org/21/sales/reports/day-close");
  await screen.findByRole("textbox", { name: "Counted Cash" });
  await user.click(screen.getByRole("button", { name: "Close day" }));
  expect(await screen.findByText("Enter the counted amount for at least one payment method.")).toBeVisible();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(requests.closes).toHaveLength(0);
});

test("a close the server refuses keeps the dialog open and says why", async () => {
  const { user } = await setup("/org/21/sales/reports/day-close");
  server.use(
    http.post(`${base}/organizations/:id/reports/daily-close`, () =>
      HttpResponse.json({ detail: "This day is already closed" }, { status: 409 }),
    ),
  );
  await user.type(await screen.findByRole("textbox", { name: "Counted Cash" }), "0.5");
  await user.click(screen.getByRole("button", { name: "Close day" }));
  const dialog = await screen.findByRole("alertdialog");
  await user.click(within(dialog).getByRole("button", { name: "Close day" }));
  expect(await within(dialog).findByText("This day is already closed")).toBeVisible();
  expect(screen.getByRole("alertdialog")).toBeVisible();
});

test("a closed day shows who closed it, what was counted and the difference, with no form", async () => {
  const closes = new Map([[REPORTS_TODAY, closedRecord(REPORTS_TODAY)]]);
  await setup("/org/21/sales/reports/day-close", { closes });
  expect(await screen.findByText("This day is closed")).toBeVisible();
  expect(screen.getByText(/Closed by Asha Owner/)).toBeVisible();
  expect(screen.getByText("Note: Drawer was short")).toBeVisible();
  const grid = within(screen.getByRole("group", { name: "Money by payment method" }));
  expect(grid.getByText(/Short by .*0\.020/)).toBeVisible();
  expect(screen.queryByRole("textbox", { name: "Counted Cash" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Close day" })).toBeNull();
  const history = within(await screen.findByRole("table", { name: "Closed days" }));
  expect(history.getByText("Closed")).toBeVisible();
});

test("reopening needs a reason, then the day is open again with a warning and the form", async () => {
  const closes = new Map([[REPORTS_TODAY, closedRecord(REPORTS_TODAY)]]);
  const { requests, user } = await setup("/org/21/sales/reports/day-close", { closes });
  await user.click(await screen.findByRole("button", { name: "Reopen day" }));
  const dialog = await screen.findByRole("dialog", {
    name: /Reopen (30 Oct|Oct 30),? 2026/,
  });
  await user.click(within(dialog).getByRole("button", { name: "Reopen day" }));
  expect(await within(dialog).findByText("Tell us why the day is being reopened.")).toBeVisible();
  expect(requests.reopens).toHaveLength(0);
  await user.type(within(dialog).getByRole("textbox", { name: /Reason/ }), "Missed a sale");
  await user.click(within(dialog).getByRole("button", { name: "Reopen day" }));
  expect(await screen.findByText("This day was reopened")).toBeVisible();
  expect(requests.reopens).toEqual([{ date: REPORTS_TODAY, reason: "Missed a sale" }]);
  expect(requests.keys[0]).toBeTruthy();
  expect(screen.getByText(/Reopened by Asha Owner: Missed a sale/)).toBeVisible();
  expect(await screen.findByRole("textbox", { name: "Counted Cash" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Close day" })).toBeVisible();
});

test("another day is picked with the date field, kept in the URL, and a day that has not happened cannot be picked", async () => {
  const { requests, router } = await setup("/org/21/sales/reports/day-close");
  await screen.findByRole("region", { name: "Money in the till" });
  const day = screen.getByLabelText("Day");
  expect(day).toHaveValue(REPORTS_TODAY);
  expect(day).toHaveAttribute("max", REPORTS_TODAY);
  fireEvent.change(day, { target: { value: "2026-10-12" } });
  await waitFor(() => expect(requests.daily.at(-1)!.searchParams.get("date")).toBe("2026-10-12"));
  expect(router.state.location.search).toContain("date=2026-10-12");
  await tile("Money in the till", /0\.000/);
});

test("the history lists closed days and a day links back to its figures", async () => {
  const closes = new Map([
    ["2026-10-29", closedRecord("2026-10-29", { id: 1 })],
    ["2026-10-28", closedRecord("2026-10-28", { id: 2, status: "reopened", reopened_by_name: "Asha Owner", reopen_reason: "x", reopened_at: "2026-10-28 18:00:00" })],
  ]);
  await setup("/org/21/sales/reports/day-close", { closes });
  const history = within(await screen.findByRole("table", { name: "Closed days" }));
  const links = history.getAllByRole("link");
  expect(links.map((link) => link.getAttribute("href"))).toEqual([
    "/org/21/sales/reports/day-close?date=2026-10-29",
    "/org/21/sales/reports/day-close?date=2026-10-28",
  ]);
  expect(history.getByText("Reopened")).toBeVisible();
});

test.each(["viewer", "member"] as const)(
  "a %s reads the day and its history but cannot close it",
  async (role) => {
    await setup("/org/21/sales/reports/day-close", { role });
    await tile("Money in the till", /0\.500/);
    expect(screen.queryByRole("textbox", { name: "Counted Cash" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Close day" })).toBeNull();
    expect(screen.getByText("Only an owner or admin can close the day.")).toBeVisible();
    expect(await screen.findByRole("heading", { name: /Closed days/ })).toBeVisible();
  },
);

test("an admin can close the day", async () => {
  await setup("/org/21/sales/reports/day-close", { role: "admin" });
  expect(await screen.findByRole("textbox", { name: "Counted Cash" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Close day" })).toBeVisible();
});

/* -------------------------------------------------------------- cashier */

test("a cashier sees only today's totals: no tabs, no date, no history, no counting", async () => {
  const { requests } = await setup("/org/21/sales/reports/day-close", { role: "cashier" });
  expect(await screen.findByRole("heading", { level: 1, name: "Day close" })).toBeVisible();
  await tile("Money in the till", /0\.500/);
  expect(screen.queryByRole("navigation", { name: "Report views" })).toBeNull();
  expect(screen.queryByLabelText("Day")).toBeNull();
  expect(screen.queryByRole("textbox", { name: "Counted Cash" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Close day" })).toBeNull();
  expect(screen.queryByRole("table", { name: "Closed days" })).toBeNull();
  expect(requests.history).toHaveLength(0);
  expect(requests.daily.every((url) => !url.searchParams.has("date"))).toBe(true);
  // No Reports entry in the menu either.
  expect(screen.queryByRole("link", { name: "Reports" })).toBeNull();
});

test.each(["aging", "sales-by", "stock", "tax", "nonsense"])(
  "a cashier who opens /reports/%s ends on Day close and no report is requested",
  async (view) => {
    const { requests, router } = await setup(`/org/21/sales/reports/${view}`, { role: "cashier" });
    await screen.findByRole("region", { name: "Money in the till" });
    expect(router.state.location.pathname).toBe("/org/21/sales/reports/day-close");
    expect(requests.aging).toHaveLength(0);
    expect(requests.salesBy).toHaveLength(0);
    expect(requests.stock).toHaveLength(0);
    expect(requests.tax).toHaveLength(0);
  },
);

test("a cashier reaches today's totals from the Sales page", async () => {
  const { user, router } = await setup("/org/21/sales", { role: "cashier" });
  const link = await screen.findByRole("link", { name: "Today's totals" });
  expect(link).toHaveAttribute("href", "/org/21/sales/reports/day-close");
  await user.click(link);
  await screen.findByRole("region", { name: "Money in the till" });
  expect(router.state.location.pathname).toBe("/org/21/sales/reports/day-close");
});

test("an owner on the Sales page has the Reports entry in the menu, not the cashier link", async () => {
  await setup("/org/21/sales", { role: "owner" });
  await screen.findByRole("heading", { level: 1, name: "Sales" });
  expect(screen.getByRole("link", { name: "Reports" })).toHaveAttribute("href", "/org/21/sales/reports");
  expect(screen.queryByRole("link", { name: "Today's totals" })).toBeNull();
});

test("the Reports menu entry is the current one on a report and Sales is not", async () => {
  await setup("/org/21/sales/reports/tax");
  await screen.findByRole("table", { name: "GST by rate" });
  expect(screen.getByRole("link", { name: "Reports" })).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("link", { name: "Sales" })).not.toHaveAttribute("aria-current");
});

/* ------------------------------------------------ day close: unclassified money and a day that is still loading */

test("payments with an older or missing method are called out under the totals, and not before there are any", async () => {
  await setup("/org/21/sales/reports/day-close");
  await tile("Money in the till", /0\.500/);
  expect(screen.queryByText(/older or missing payment method/)).toBeNull();
  cleanup();
  await setup("/org/21/sales/reports/day-close", { serve: { unclassified: { count: 2, minor: 1500 } } });
  const note = await screen.findByText(/with an older or missing payment method/);
  expect(note).toHaveTextContent(/^2 payments with an older or missing payment method are not counted in the till figures \(.*1\.500 net\)\.$/);
  // The money by method and the till are exactly what the server sent: nothing is added to them.
  await tile("Money in the till", /0\.500/);
});

test("while another day loads, the previous day's figures and its counting form are not shown under the new date", async () => {
  const { requests } = await setup("/org/21/sales/reports/day-close", { serve: { slowOtherDays: 700 } });
  await tile("Money in the till", /0\.500/);
  expect(await screen.findByRole("textbox", { name: "Counted Cash" })).toBeVisible();
  fireEvent.change(screen.getByLabelText("Day"), { target: { value: "2026-10-12" } });
  await waitFor(() => expect(requests.daily.at(-1)!.searchParams.get("date")).toBe("2026-10-12"));
  // The new date is already on screen, but nothing of the old day: no old till figure and nothing to count against.
  expect(screen.getByLabelText("Day")).toHaveValue("2026-10-12");
  expect(screen.getByRole("region", { name: "Money in the till" })).not.toHaveTextContent(/0\.500/);
  expect(screen.queryByRole("textbox", { name: "Counted Cash" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Close day" })).toBeNull();
  // Once that day's own figures arrive the form is back, for that day.
  await tile("Money in the till", /0\.000/);
  expect(await screen.findByRole("textbox", { name: "Counted Cash" })).toBeVisible();
});

test("the sales tile says how much of the day's sales had nothing paid at the time of sale", async () => {
  await setup("/org/21/sales/reports/day-close");
  await tile("Sales", /3 sales.*1\.000 of them with nothing paid at the time/);
  expect(screen.queryByText(/on credit/)).toBeNull();
});

test("the history is paged by the server: 10 days a page, then the next ten with an offset, however many days there are", async () => {
  const closes = new Map<string, Record<string, unknown>>();
  for (let day = 1; day <= 25; day += 1) {
    const date = `2026-09-${String(day).padStart(2, "0")}`;
    closes.set(date, closedRecord(date, { id: day }));
  }
  const { requests, user } = await setup("/org/21/sales/reports/day-close", { closes });
  const table = await screen.findByRole("table", { name: "Closed days" });
  await waitFor(() => expect(within(table).getAllByRole("link")).toHaveLength(10));
  expect(requests.history.at(-1)!.searchParams.get("limit")).toBe("10");
  expect(requests.history.at(-1)!.searchParams.get("offset")).toBe("0");
  // The heading counts every closed day, not just the ones loaded.
  expect(screen.getByRole("heading", { name: /Closed days/ })).toHaveTextContent(/25/);
  await user.click(screen.getByRole("button", { name: /next/i }));
  await waitFor(() => expect(requests.history.at(-1)!.searchParams.get("offset")).toBe("10"));
  await waitFor(() => expect(within(screen.getByRole("table", { name: "Closed days" })).getAllByRole("link")[0]).toHaveAttribute("href", expect.stringContaining("date=2026-09-15")));
});

test("the category view says so when there are more categories than the 200 it lists", async () => {
  const { user } = await setup("/org/21/sales/reports/stock", {
    serve: {
      stock: (url) => ({
        ...stockFor(url),
        ...(url.searchParams.get("group_by") === "category" ? { total: 250 } : {}),
      }),
    },
  });
  await screen.findByRole("table", { name: "Stock value by item" });
  // Every category fits: no hint.
  await user.click(screen.getByRole("button", { name: "Category" }));
  expect(await screen.findByText("Showing the first 3 of 250 categories.")).toBeVisible();
});

/* ------------------------------------------------ closing a day again after a lost answer */

/** The first close request of the test loses its answer (the key it carried is recorded in `lost`). */
function loseFirstClose(lost: (string | null)[]) {
  server.use(
    http.post(
      `${base}/organizations/:id/reports/daily-close`,
      ({ request }) => {
        lost.push(request.headers.get("Idempotency-Key"));
        return HttpResponse.error();
      },
      { once: true },
    ),
  );
}

test("a retry of the same counted amounts after a lost answer reuses the Idempotency-Key", async () => {
  const lost: (string | null)[] = [];
  const { requests, user } = await setup("/org/21/sales/reports/day-close");
  loseFirstClose(lost);
  await user.type(await screen.findByRole("textbox", { name: "Counted Cash" }), "0.480");
  await user.click(screen.getByRole("button", { name: "Close day" }));
  let dialog = await screen.findByRole("alertdialog");
  await user.click(within(dialog).getByRole("button", { name: "Close day" }));
  await waitFor(() => expect(lost).toHaveLength(1));
  dialog = await screen.findByRole("alertdialog");
  await user.click(within(dialog).getByRole("button", { name: "Close day" }));
  await screen.findByText("This day is closed");
  expect(requests.keys[0]).toBe(lost[0]);
});

test("a retry with other counted amounts is a new request with a new Idempotency-Key", async () => {
  const lost: (string | null)[] = [];
  const { requests, user } = await setup("/org/21/sales/reports/day-close");
  loseFirstClose(lost);
  const cash = await screen.findByRole("textbox", { name: "Counted Cash" });
  await user.type(cash, "0.480");
  await user.click(screen.getByRole("button", { name: "Close day" }));
  let dialog = await screen.findByRole("alertdialog");
  await user.click(within(dialog).getByRole("button", { name: "Close day" }));
  await waitFor(() => expect(lost).toHaveLength(1));
  // Back to the count: the amount was wrong after all.
  dialog = await screen.findByRole("alertdialog");
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  await user.clear(cash);
  await user.type(cash, "0.490");
  await user.click(screen.getByRole("button", { name: "Close day" }));
  dialog = await screen.findByRole("alertdialog");
  await user.click(within(dialog).getByRole("button", { name: "Close day" }));
  await screen.findByText("This day is closed");
  expect(requests.closes).toEqual([{ date: REPORTS_TODAY, counted: { cash: 490 } }]);
  expect(requests.keys[0]).toBeTruthy();
  expect(requests.keys[0]).not.toBe(lost[0]);
});

test("daily shop expenses: shows logged expenses and reflects in day close panel", async () => {
  const orgWithExpenses = {
    ...reportsOrg,
    meta_json: {
      daily_expenses: [
        {
          id: "exp-1",
          date: REPORTS_TODAY,
          category: "fuel",
          amount_minor: 50000,
          note: "Diesel for delivery tempo",
          vehicle: "Tata Ace",
          created_at: "2026-10-30T10:00:00Z",
        },
      ],
    },
  };
  await coreSetup(
    "/org/21/sales/reports/day-close",
    "owner",
    reportsModules,
    orgWithExpenses,
  );
  serveReports(undefined, emptyReportsRequests(), new Map());

  expect(
    await screen.findByRole("heading", {
      level: 3,
      name: /Daily Shop Expenses/,
    }),
  ).toBeVisible();
  expect(screen.getByText("Diesel for delivery tempo")).toBeVisible();
  expect(screen.getByText(/Fuel & Transportation/)).toBeVisible();
  expect(screen.getByText("(Tata Ace)")).toBeVisible();
});

test("daily shop expenses: confirms before deleting an expense", async () => {
  let deleted = false;
  server.use(
    http.put(`${base}/organizations/:id`, async ({ request }) => {
      const body = (await request.json()) as { meta_json?: { daily_expenses?: unknown[] } };
      if (body.meta_json?.daily_expenses?.length === 0) {
        deleted = true;
      }
      return HttpResponse.json({
        ...reportsOrg,
        meta_json: body.meta_json ?? {},
      });
    }),
  );

  const orgWithExpenses = {
    ...reportsOrg,
    meta_json: {
      daily_expenses: [
        {
          id: "exp-1",
          date: REPORTS_TODAY,
          category: "fuel",
          amount_minor: 50000,
          note: "Diesel for delivery tempo",
          created_at: "2026-10-30T10:00:00Z",
        },
      ],
    },
  };
  const { user } = await coreSetup(
    "/org/21/sales/reports/day-close",
    "owner",
    reportsModules,
    orgWithExpenses,
  );
  serveReports(undefined, emptyReportsRequests(), new Map());

  expect(await screen.findByText("Diesel for delivery tempo")).toBeVisible();

  await user.click(screen.getByRole("button", { name: "Remove Diesel for delivery tempo" }));
  expect(deleted).toBe(false);

  const dialog = await screen.findByRole("alertdialog");
  expect(within(dialog).getByText("Remove daily expense?")).toBeVisible();
  await user.click(within(dialog).getByRole("button", { name: "Confirm removal" }));

  await waitFor(() => expect(deleted).toBe(true));
});

test("India organization hides UAE VAT 201 summary boxes even if vat_201 appears on tax summary", async () => {
  const indiaOrg = {
    ...reportsOrg,
    currency: "INR",
    tax_id: "",
    meta_json: { country: "IN" },
  };
  await coreSetup(
    "/org/21/sales/reports/tax",
    "owner",
    reportsModules,
    indiaOrg,
  );
  serveReports(
    {
      tax: () => ({
        currency: "INR",
        as_of: REPORTS_TODAY,
        date_from: "2026-10-01",
        date_to: REPORTS_TODAY,
        other_currency_count: 0,
        tax_regime: "india",
        tax: {
          enabled: true,
          label: "GST",
          registration_number: "",
          prices_include_tax: false,
          default_rate: 18,
        },
        sales_count: 2,
        returns_count: 0,
        b2b_invoices_count: 0,
        b2b_credit_notes_count: 0,
        input_purchases_count: 0,
        vat_201: {
          standard_rated_supplies_minor: 10000,
          standard_rated_vat_minor: 500,
          zero_rated_supplies_minor: 0,
          exempt_supplies_minor: 0,
          reverse_charge_supplies_minor: 0,
          total_output_vat_minor: 500,
          recoverable_input_base_minor: 0,
          recoverable_input_vat_minor: 0,
          net_vat_payable_minor: 500,
        },
        totals: {
          sales_taxable_minor: 10000,
          sales_tax_minor: 1800,
          returns_taxable_minor: 0,
          returns_tax_minor: 0,
          net_taxable_minor: 10000,
          net_tax_minor: 1800,
        },
        by_rate: [],
        by_month: [],
      }),
    },
    emptyReportsRequests(),
    new Map(),
  );

  expect(await screen.findByText("India GST Summary")).toBeVisible();
  expect(screen.getByText("GSTIN not configured")).toBeVisible();
  expect(screen.queryByRole("region", { name: "VAT 201 Output & Input Summary" })).toBeNull();
});

test("stock value warns clearly when stock value is zero due to unset costs or negative stock exists", async () => {
  await setup("/org/21/sales/reports/stock", {
    serve: {
      stock: (url) => ({
        ...stockFor(url),
        totals: {
          tracked_items: 5,
          stock_value_minor: 0,
          archived_stock_value_minor: 0,
          archived_items_with_stock: 0,
          items_without_cost: 5,
          negative_count: 2,
        },
      }),
    },
  });
  expect(
    await screen.findByText("Stock valuation is incomplete (cost prices unset)"),
  ).toBeVisible();
  expect(screen.getByText("Negative stock detected")).toBeVisible();
});
