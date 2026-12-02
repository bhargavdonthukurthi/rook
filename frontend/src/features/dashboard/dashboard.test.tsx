import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import { cleanup, screen, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { coreSetup, coreInvoice } from "../../test/core-fixtures";
import { base, server } from "../../test/identity-fixtures";
import { localCalendarDate } from "../../domain/dates";
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  cleanup();
  server.resetHandlers();
});
afterAll(() => server.close());
// The dashboard filters by issue date, so fixtures are dated relative to today instead of a fixed day.
const today = localCalendarDate(new Date());
const previousMonthDay = (() => {
  const now = new Date();
  return localCalendarDate(
    new Date(now.getFullYear(), now.getMonth() - 1, 15, 12),
  );
})();
const lastMonthInvoice = {
  ...coreInvoice,
  id: 9,
  org_id: 21,
  reference: "INV-LAST",
  currency: "KWD",
  status: "open",
  issue_date: previousMonthDay,
  total: 5,
  total_minor: 5000,
  balance_due_minor: 5000,
  retention_amount_minor: 0,
  retention_status: "none",
  created_at: `${previousMonthDay}T09:00:00Z`,
};
const rows = [
  {
    ...coreInvoice,
    org_id: 21,
    currency: "KWD",
    issue_date: today,
    total: 12.345,
    total_minor: 12345,
    balance_due_minor: 345,
    retention_amount_minor: 1000,
    retention_percent: 5,
    retention_release_date: "2020-01-01",
    created_at: new Date().toISOString(),
  },
  {
    ...coreInvoice,
    id: 7,
    org_id: 21,
    reference: "USD-DRAFT",
    currency: "USD",
    status: "draft",
    issue_date: today,
    total_minor: 2000,
    balance_due_minor: 2000,
    created_at: new Date().toISOString(),
  },
  {
    ...coreInvoice,
    id: 8,
    org_id: 21,
    reference: "VOID",
    currency: "USD",
    status: "void",
    issue_date: today,
    total_minor: 9000,
    created_at: new Date().toISOString(),
  },
];
const allRows = [...rows, lastMonthInvoice];
function handlers(serverInvoicedMinor = 12345) {
  server.use(
    http.get(`${base}/organizations/:id/dashboard`, () =>
      HttpResponse.json({
        stats: { employees: 3, quotes: 2, invoices: 3 },
        total_expenses: 1.234,
        total_expenses_minor: 1234,
        total_invoiced: 999999,
        total_outstanding: 999999,
        total_retention_locked: 999999,
        month_billing: 999999,
        by_currency: [
          {
            currency: "KWD",
            total_invoiced_minor: serverInvoicedMinor,
            total_outstanding_minor: 345,
          },
        ],
        upcoming_retentions: [rows[0]],
        recent_documents: allRows,
        invoice_summaries: allRows,
        projects_profitability: [
          {
            id: 5,
            name: "Site",
            status: "Active",
            currency: "KWD",
            contract_value_minor: 50000,
            revenue_minor: 12345,
            cost_minor: 1234,
            profit_minor: 11111,
          },
        ],
      }),
    ),
    http.get(`${base}/organizations/:id/documents`, () =>
      HttpResponse.json(allRows),
    ),
  );
}
// DetailPanel is a plain section (no region name), so panels are found through their heading.
async function findPanel(name: string) {
  const heading = await screen.findByRole("heading", { name });
  return heading.closest("section")!;
}
const ALL_MODULES = [
  "dashboard",
  "invoices",
  "quotes",
  "clients",
  "payments",
  "projects",
  "employees",
  "letters",
  "doc_stamper",
];
test("org landing mounts real dashboard, groups saved money and source periods, links actions and settings", async () => {
  handlers();
  const { user, router } = await coreSetup("/org/21", "owner", ALL_MODULES);
  handlers();
  await user.click(
    await screen.findByRole("button", { name: "Refresh dashboard" }),
  );
  expect(
    await screen.findByRole("heading", { name: "Command Center" }),
  ).toBeVisible();
  // "Updated hh:mm" sits next to Refresh once data has loaded.
  expect(await screen.findByText(/^Updated \d/)).toBeVisible();
  // Default period is This month: only the KWD invoice issued today, not last month's.
  const invoiced = await screen.findByRole("region", { name: "Invoiced KWD" });
  expect(await within(invoiced).findByText(/12\.345/)).toBeVisible();
  expect(screen.queryByText(/999,999/)).not.toBeInTheDocument();
  const period = await findPanel("Invoiced this period");
  // The USD draft is reported separately and the void invoice is not reported at all.
  expect(
    await within(period).findByText(/Not included: 1 draft/),
  ).toBeVisible();
  expect(within(period).getByText(/20\.00/)).toBeVisible();
  expect(within(period).queryByText(/90\.00/)).not.toBeInTheDocument();
  const matured = screen.getByRole("region", { name: "Matured retention" });
  expect(matured).toHaveTextContent("1.000");
  // Matured retention chips open the specific invoice.
  expect(within(matured).getByRole("link", { name: /INV-6/ })).toHaveAttribute(
    "href",
    "/org/21/invoices/6",
  );
  expect(screen.getByRole("link", { name: "INV-6" })).toHaveAttribute(
    "href",
    "/org/21/invoices/6",
  );
  // Quick actions are condensed into one header menu (previously a grid of links).
  expect(
    screen.queryByRole("link", { name: "New invoice" }),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: /Quick actions/ }));
  expect(
    await screen.findByRole("menuitem", { name: "New invoice" }),
  ).toHaveAttribute("href", "/org/21/invoices/new");
  for (const [label, path] of [
    ["Add employee", "employees"],
    ["Generate letter", "letters"],
    ["Stamp & sign", "doc_stamper"],
  ])
    expect(screen.getByRole("menuitem", { name: label })).toHaveAttribute(
      "href",
      `/org/21/${path}`,
    );
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("link", { name: "Edit Org Details" }));
  expect(
    await screen.findByRole("textbox", { name: "Legal company name" }),
  ).toHaveValue("Alpha");
  expect(router.state.location.pathname).toBe("/org/21/settings/profile");
});
test("period selector is real: month hides last month's invoice, all time shows it, and the choice lives in ?period=", async () => {
  handlers(17345);
  const { user, router } = await coreSetup("/org/21/dashboard", "owner", [
    "dashboard",
    "invoices",
    "quotes",
  ]);
  handlers(17345);
  const group = await screen.findByRole("group", { name: "Dashboard period" });
  const pressed = () =>
    within(group)
      .getAllByRole("button")
      .filter((button) => button.getAttribute("aria-pressed") === "true")
      .map((button) => button.textContent);
  expect(pressed()).toEqual(["This month"]);
  const periodPanel = await findPanel("Invoiced this period");
  // Last month's INV-LAST (5.000) is not part of this month's invoiced total or the activity list.
  const kwd = screen.getByRole("region", { name: "Invoiced KWD" });
  expect(await within(kwd).findByText(/12\.345/)).toBeVisible();
  expect(within(kwd).queryByText(/17\.345/)).not.toBeInTheDocument();
  expect(
    await within(periodPanel).findByText(/1 invoice issued/),
  ).toBeVisible();
  expect(screen.queryByRole("link", { name: "INV-LAST" })).toBeNull();
  // Outstanding is a point-in-time all-time balance: unaffected by the period.
  expect(
    within(screen.getByRole("region", { name: "Outstanding KWD" })).getByText(
      /0\.345/,
    ),
  ).toBeVisible();

  await user.click(within(group).getByRole("button", { name: "All time" }));
  expect(router.state.location.search).toBe("?period=all");
  expect(pressed()).toEqual(["All time"]);
  expect(await within(kwd).findByText(/17\.345/)).toBeVisible();
  expect(within(periodPanel).getByText(/2 invoices issued/)).toBeVisible();
  expect(screen.getByRole("link", { name: "INV-LAST" })).toHaveAttribute(
    "href",
    "/org/21/invoices/9",
  );
  expect(
    within(screen.getByRole("region", { name: "Outstanding KWD" })).getByText(
      /0\.345/,
    ),
  ).toBeVisible();

  await user.click(within(group).getByRole("button", { name: "This month" }));
  expect(router.state.location.search).toBe("");
  expect(await within(kwd).findByText(/12\.345/)).toBeVisible();
});
test("period comes from the URL", async () => {
  handlers(17345);
  await coreSetup("/org/21/dashboard?period=year", "owner", [
    "dashboard",
    "invoices",
  ]);
  handlers(17345);
  const group = await screen.findByRole("group", { name: "Dashboard period" });
  expect(
    within(group).getByRole("button", { name: "This year" }),
  ).toHaveAttribute("aria-pressed", "true");
});
test("an unknown period in the URL falls back to this month", async () => {
  handlers(17345);
  await coreSetup("/org/21/dashboard?period=forever", "owner", [
    "dashboard",
    "invoices",
  ]);
  handlers(17345);
  const fallback = await screen.findByRole("group", {
    name: "Dashboard period",
  });
  expect(
    within(fallback).getByRole("button", { name: "This month" }),
  ).toHaveAttribute("aria-pressed", "true");
});
test("invoiced-by-month chart loads lazily with a data table alternative and per-currency series", async () => {
  handlers();
  await coreSetup("/org/21/dashboard", "owner", ["dashboard", "invoices"]);
  handlers();
  const table = await screen.findByRole("table", {
    name: "Invoiced by month in KWD",
  });
  // Six months, oldest first; last month holds INV-LAST (5.000) and this month INV-6 (12.345).
  expect(within(table).getAllByRole("row")).toHaveLength(7);
  expect(within(table).getByText(/5\.000/)).toBeVisible();
  expect(within(table).getByText(/12\.345/)).toBeVisible();
  // Draft and void USD invoices never create a currency series.
  expect(
    screen.queryByRole("table", { name: "Invoiced by month in USD" }),
  ).not.toBeInTheDocument();
});
test("disabled dashboard never requests its API and unknown route never claims migration pending", async () => {
  let requests = 0;
  server.use(
    http.get(`${base}/organizations/:id/dashboard`, () => {
      requests++;
      return HttpResponse.json({});
    }),
  );
  await coreSetup("/org/21/dashboard", "viewer", ["clients"]);
  expect(
    await screen.findByRole("heading", { name: "Page unavailable" }),
  ).toBeVisible();
  expect(requests).toBe(0);
});
test("viewer dashboard hides write shortcuts and disabled module records, with retry on server denial", async () => {
  handlers();
  let failed = true;
  server.use(
    http.get(`${base}/organizations/:id/dashboard`, () =>
      failed
        ? HttpResponse.json({ detail: "Denied" }, { status: 403 })
        : HttpResponse.json({
            stats: { employees: 0, quotes: 0, invoices: 0 },
            total_expenses_minor: 0,
            by_currency: [],
            projects_profitability: [],
            upcoming_retentions: [],
            recent_documents: [],
          }),
    ),
  );
  const { user } = await coreSetup("/org/21/dashboard", "viewer", [
    "dashboard",
  ]);
  expect(await screen.findByText(/permission|access|Denied/i)).toBeVisible();
  failed = false;
  await user.click(screen.getByRole("button", { name: /Retry|Try again/i }));
  expect(
    await screen.findByRole("heading", { name: "Workspace summary" }),
  ).toBeVisible();
  // With no other module enabled the viewer has nothing to quick-start.
  expect(
    screen.queryByRole("button", { name: /Quick actions/ }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("link", { name: "Edit Org Details" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("heading", { name: "Recent activity" }),
  ).not.toBeInTheDocument();
});
test("viewer quick actions never offer writes", async () => {
  handlers();
  const { user } = await coreSetup("/org/21/dashboard", "viewer", [
    "dashboard",
    "invoices",
    "payments",
    "employees",
  ]);
  handlers();
  await user.click(
    await screen.findByRole("button", { name: /Quick actions/ }),
  );
  expect(
    await screen.findByRole("menuitem", { name: "View payments" }),
  ).toBeVisible();
  expect(
    screen.queryByRole("menuitem", { name: "New invoice" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("menuitem", { name: "Add employee" }),
  ).not.toBeInTheDocument();
});

test("corrupt invoice summary leaves authoritative all-time KPIs usable and period/held values unavailable", async () => {
  handlers();
  const { user } = await coreSetup("/org/21/dashboard", "owner", [
    "dashboard",
    "invoices",
  ]);
  server.use(
    http.get(`${base}/organizations/:id/dashboard`, () =>
      HttpResponse.json({
        stats: { employees: 3, quotes: 2, invoices: 3 },
        total_expenses_minor: 1234,
        by_currency: [
          {
            currency: "KWD",
            total_invoiced_minor: 12345,
            total_outstanding_minor: 345,
          },
        ],
        upcoming_retentions: [rows[0]],
        recent_documents: allRows,
        invoice_summaries: [
          {
            id: 99,
            status: "issued",
            issue_date: rows[0]!.issue_date,
            total_minor: null,
            retention_status: "held",
            retention_amount_minor: 0,
            currency: "KWD",
          },
        ],
        projects_profitability: [],
      }),
    ),
  );
  await user.click(
    await screen.findByRole("button", { name: "Refresh dashboard" }),
  );
  const panel = await findPanel("Invoiced this period");
  expect(
    await within(panel).findByRole("alert"),
  ).toBeVisible();
  expect(within(panel).queryByText(/invoices? issued/)).not.toBeInTheDocument();
  // A period total needs valid invoice summaries, so it says so instead of showing a made-up zero.
  expect(
    within(screen.getByRole("region", { name: "Invoiced KWD" })).getByText(
      "Unavailable",
    ),
  ).toBeVisible();
  expect(
    within(
      screen.getByRole("region", { name: "Retention locked KWD" }),
    ).getByText("Unavailable"),
  ).toBeVisible();
  // The server's all-time totals do not depend on the list.
  await user.click(screen.getByRole("button", { name: "All time" }));
  expect(
    within(screen.getByRole("region", { name: "Invoiced KWD" })).getByText(
      /12\.345/,
    ),
  ).toBeVisible();
});
