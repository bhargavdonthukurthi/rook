import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import { cleanup, screen, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { coreSetup, coreInvoice } from "../../test/core-fixtures";
import { base, server } from "../../test/identity-fixtures";
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  cleanup();
  server.resetHandlers();
});
afterAll(() => server.close());
const rows = [
  {
    ...coreInvoice,
    org_id: 21,
    currency: "KWD",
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
    total_minor: 9000,
    created_at: new Date().toISOString(),
  },
];
function handlers() {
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
            total_invoiced_minor: 12345,
            total_outstanding_minor: 345,
          },
        ],
        upcoming_retentions: [rows[0]],
        recent_documents: rows,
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
      HttpResponse.json(rows),
    ),
  );
}
test("org landing mounts real dashboard, groups saved money and source monthly predicates, links actions and settings", async () => {
  handlers();
  const { user, router } = await coreSetup("/org/21", "owner", [
    "dashboard",
    "invoices",
    "quotes",
    "clients",
    "payments",
    "projects",
    "employees",
    "letters",
    "doc_stamper",
  ]);
  handlers();
  await user.click(
    await screen.findByRole("button", { name: "Refresh dashboard" }),
  );
  expect(
    await screen.findByRole("heading", { name: "Command Center" }),
  ).toBeVisible();
  const invoiced = await screen.findByRole("region", {
    name: "Invoiced and outstanding",
  });
  expect(within(invoiced).getByText(/12\.345/)).toBeVisible();
  expect(screen.queryByText(/999,999/)).not.toBeInTheDocument();
  const goal = screen.getByRole("region", { name: "Monthly billing goal" });
  expect(await within(goal).findByText(/12\.345/)).toBeVisible();
  expect(within(goal).getByText(/20\.00/)).toBeVisible();
  expect(within(goal).queryByText(/90\.00/)).not.toBeInTheDocument();
  expect(
    screen.getByRole("region", { name: "Matured retention" }),
  ).toHaveTextContent("1.000");
  expect(screen.getByRole("link", { name: "INV-6" })).toHaveAttribute(
    "href",
    "/org/21/invoices/6",
  );
  expect(screen.getByRole("link", { name: "New invoice" })).toHaveAttribute(
    "href",
    "/org/21/invoices/new",
  );
  for (const [label, path] of [
    ["Add employee", "employees"],
    ["Generate letter", "letters"],
    ["Stamp & sign", "doc_stamper"],
  ])
    expect(screen.getByRole("link", { name: label })).toHaveAttribute(
      "href",
      `/org/21/${path}`,
    );
  await user.click(screen.getByRole("link", { name: "Edit Org Details" }));
  expect(
    await screen.findByRole("textbox", { name: "Legal company name" }),
  ).toHaveValue("Alpha");
  expect(router.state.location.pathname).toBe("/org/21/settings/profile");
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
  expect(
    screen.queryByRole("link", { name: "New invoice" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("link", { name: "Edit Org Details" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("region", { name: "Recent activity" }),
  ).not.toBeInTheDocument();
});

test("failed full invoice load leaves authoritative currency KPIs usable and monthly/held values unavailable", async () => {
  handlers();
  const { user } = await coreSetup("/org/21/dashboard", "owner", [
    "dashboard",
    "invoices",
  ]);
  server.use(
    http.get(`${base}/organizations/:id/documents`, () =>
      HttpResponse.json({ detail: "Offline" }, { status: 503 }),
    ),
  );
  await user.click(
    await screen.findByRole("button", { name: "Refresh dashboard" }),
  );
  const goal = await screen.findByRole("region", {
    name: "Monthly billing goal",
  });
  expect(
    await within(goal).findByRole("button", { name: /Try again|Retry/i }),
  ).toBeVisible();
  expect(within(goal).queryByText(/Month billing:/)).not.toBeInTheDocument();
  expect(
    within(
      screen.getByRole("region", { name: "Invoiced and outstanding" }),
    ).getByText(/12\.345/),
  ).toBeVisible();
});
