import { beforeAll, afterAll, afterEach, test, expect } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import { chooseOption } from "../../test/select";

// List page of /invoices and /quotes (design-standard 4.1 / 5): status tabs with counts, URL filters,
// filtered-empty and first-use states, RowActions and per-currency metrics.
const row = (id: number, fields: Record<string, unknown>) => ({
  id,
  org_id: 21,
  kind: "invoice",
  reference: `INV-${id}`,
  recipient: "Alpha Co",
  status: "draft",
  issue_date: "2026-01-05",
  due_date: "2020-01-01",
  currency: "KWD",
  items_json: "[]",
  total_minor: 10000,
  balance_due_minor: 10000,
  meta_json: {},
  updated_at: "v1",
  ...fields,
});
const invoices = [
  row(1, {}),
  row(2, {
    status: "approved",
    recipient: "Beta Ltd",
    issue_date: "2026-03-10",
    balance_due_minor: 5000,
  }),
  row(3, {
    status: "paid",
    issue_date: "2026-06-01",
    balance_due_minor: 0,
  }),
  // A second currency must never be summed into the KWD cards.
  row(4, {
    status: "approved",
    recipient: "Gamma Inc",
    issue_date: "2026-07-01",
    currency: "USD",
    total_minor: 2500,
    balance_due_minor: 2500,
  }),
];

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  server.resetHandlers();
  localStorage.clear();
});
afterAll(() => server.close());

async function open(
  path = "/org/21/invoices",
  role: "owner" | "viewer" = "owner",
  data: unknown[] = invoices,
) {
  const setup = await coreSetup(path, role, ["invoices", "quotes"]);
  server.use(
    http.get(`${base}/organizations/21/documents`, ({ request }) =>
      HttpResponse.json(
        data.filter(
          (d) =>
            (d as { kind: string }).kind ===
            new URL(request.url).searchParams.get("kind"),
        ),
      ),
    ),
  );
  await setup.queryClient.invalidateQueries();
  return setup;
}
const tab = (name: RegExp) => screen.getByRole("tab", { name });

test("status tabs show counts from the loaded list, use registry labels and persist in the URL", async () => {
  const { user, router } = await open();
  await screen.findByRole("tab", { name: "All 4" });
  expect(tab(/^Unpaid/)).toHaveAccessibleName("Unpaid 2");
  expect(tab(/^Draft/)).toHaveAccessibleName("Draft 1");
  // approved invoices read "Issued" and statuses are never shown as raw keys.
  expect(tab(/^Issued/)).toHaveAccessibleName("Issued 2");
  expect(tab(/^Pending approval/)).toHaveAccessibleName("Pending approval 0");
  expect(screen.queryByRole("tab", { name: /^Retention held/ })).toBeNull();
  expect(screen.queryByText("pending_approval")).toBeNull();
  expect(screen.queryByText(/pending approval$/)).toBeNull();
  expect(tab(/^All/)).toHaveAttribute("aria-selected", "true");

  await user.click(tab(/^Draft/));
  expect(router.state.location.search).toContain("status=draft");
  const table = screen.getByRole("table");
  expect(within(table).getByText("INV-1")).toBeVisible();
  expect(within(table).queryByText("INV-2")).toBeNull();
  expect(tab(/^Draft/)).toHaveAttribute("aria-selected", "true");
  // The status also shows as a removable chip.
  expect(
    screen.getByRole("button", { name: "Remove filter Status: Draft" }),
  ).toBeVisible();

  await user.click(tab(/^All/));
  expect(router.state.location.search).not.toContain("status=");
  expect(within(screen.getByRole("table")).getByText("INV-2")).toBeVisible();
});

test("a status in the URL is restored after reload and tab counts follow the client and issue-date filters", async () => {
  const { user, router } = await open("/org/21/invoices?status=approved");
  await screen.findByRole("tab", { name: "All 4" });
  expect(tab(/^Issued/)).toHaveAttribute("aria-selected", "true");
  expect(within(screen.getByRole("table")).queryByText("INV-1")).toBeNull();

  // The client filter is a FilterField: its visible label "Client" is the accessible name.
  await chooseOption(
    user,
    screen.getByRole("combobox", { name: "Client" }),
    "Beta Ltd",
  );
  expect(router.state.location.search).toContain("client=Beta+Ltd");
  expect(tab(/^All/)).toHaveAccessibleName("All 1");
  expect(tab(/^Issued/)).toHaveAccessibleName("Issued 1");

  await user.click(
    screen.getByRole("button", { name: "Remove filter Client: Beta Ltd" }),
  );
  expect(tab(/^All/)).toHaveAccessibleName("All 4");

  // Issue-date range (client-side only).
  fireEvent.change(screen.getByLabelText("Issued from"), {
    target: { value: "2026-03-01" },
  });
  expect(router.state.location.search).toContain("from=2026-03-01");
  expect(tab(/^All/)).toHaveAccessibleName("All 3");
  fireEvent.change(screen.getByLabelText("Issued to"), {
    target: { value: "2026-06-30" },
  });
  expect(tab(/^All/)).toHaveAccessibleName("All 2");
});

test("filters that match nothing show the filtered-empty state and Clear filters restores the list", async () => {
  const { user, router } = await open();
  await screen.findByRole("tab", { name: "All 4" });
  // The client filter is a FilterField: its visible label "Client" is the accessible name.
  await chooseOption(
    user,
    screen.getByRole("combobox", { name: "Client" }),
    "Beta Ltd",
  );
  await user.click(tab(/^Draft/));
  expect(screen.getByText("No matching results")).toBeVisible();
  expect(screen.queryByText("No invoices yet")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(router.state.location.search).not.toMatch(/status=|client=/);
  expect(within(screen.getByRole("table")).getByText("INV-1")).toBeVisible();
  expect(tab(/^All/)).toHaveAttribute("aria-selected", "true");
});

test("first use shows an empty state with a New invoice call to action", async () => {
  await open("/org/21/invoices", "owner", []);
  expect(await screen.findByText("No invoices yet")).toBeVisible();
  const create = screen.getAllByRole("link", { name: "New invoice" });
  // Header action and the empty-state action share one destination.
  expect(create.length).toBeGreaterThan(0);
  for (const link of create)
    expect(link).toHaveAttribute("href", "/org/21/invoices/new");
});

test("row actions name the record: inline View plus a kebab with Edit and Duplicate as draft", async () => {
  const { user } = await open();
  await screen.findByRole("tab", { name: "All 4" });
  expect(screen.getByRole("link", { name: "View INV-1" })).toHaveAttribute(
    "href",
    "/org/21/invoices/1",
  );
  await user.click(screen.getByRole("button", { name: "Actions for INV-1" }));
  expect(screen.getByRole("menuitem", { name: "Edit invoice" })).toHaveAttribute(
    "href",
    "/org/21/invoices/1/edit",
  );
  expect(
    screen.getByRole("menuitem", { name: "Duplicate as draft" }),
  ).toHaveAttribute("href", "/org/21/invoices/1/edit?duplicate=1");
  // No title-only icon controls remain.
  expect(screen.queryByTitle("View details")).toBeNull();
  expect(screen.queryByTitle("More actions")).toBeNull();
});

test("viewers can view rows but get no create or edit entry points", async () => {
  await open("/org/21/invoices", "viewer");
  await screen.findByRole("tab", { name: "All 4" });
  expect(screen.getByRole("link", { name: "View INV-1" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Actions for INV-1" })).toBeNull();
  expect(screen.queryByRole("link", { name: "New invoice" })).toBeNull();
});

test("summary cards stay per currency and never combine KWD with USD", async () => {
  await open();
  const kwd = await screen.findByRole("region", { name: "KWD summary" });
  const usd = screen.getByRole("region", { name: "USD summary" });
  // KWD outstanding: INV-2 only (draft and paid excluded); USD has its own card set.
  expect(
    within(within(kwd).getByRole("region", { name: "Outstanding" })).getByText(
      "KWD 5.000",
    ),
  ).toBeVisible();
  expect(
    within(within(usd).getByRole("region", { name: "Outstanding" })).getByText(
      "$25.00",
    ),
  ).toBeVisible();
  expect(within(kwd).queryByText(/USD/)).toBeNull();
});

test("quotes use the quote status groups with a New quote action", async () => {
  const quote = (id: number, status: string) =>
    row(id, { kind: "quote", reference: `Q-${id}`, status });
  const { user, router } = await open("/org/21/quotes", "owner", [
    quote(1, "draft"),
    quote(2, "open"),
    quote(3, "pending_approval"),
    quote(4, "approved"),
  ]);
  await screen.findByRole("tab", { name: "All 4" });
  expect(tab(/^Draft/)).toHaveAccessibleName("Draft 1");
  // The quote "Pending" group keeps its existing meaning: open plus pending approval.
  expect(tab(/^Pending/)).toHaveAccessibleName("Pending 2");
  expect(tab(/^Approved/)).toHaveAccessibleName("Approved 1");
  expect(tab(/^Declined/)).toHaveAccessibleName("Declined 0");
  expect(screen.queryByRole("tab", { name: /^Unpaid/ })).toBeNull();
  expect(screen.getByRole("link", { name: "New quote" })).toHaveAttribute(
    "href",
    "/org/21/quotes/new",
  );
  await user.click(tab(/^Pending/));
  expect(router.state.location.search).toContain("status=pending");
  const table = screen.getByRole("table");
  expect(within(table).getByText("Q-2")).toBeVisible();
  expect(within(table).getByText("Q-3")).toBeVisible();
  expect(within(table).queryByText("Q-1")).toBeNull();
});

test("quotes Kanban pipeline renders columns and invokes backend issue command", async () => {
  let issuedId: number | null = null;
  server.use(
    http.post(`${base}/organizations/21/quotes/:id/issue`, ({ params }) => {
      issuedId = Number(params.id);
      return HttpResponse.json(row(issuedId, { kind: "quote", reference: "Q-1", status: "open" }));
    }),
  );
  const { user } = await open("/org/21/quotes", "owner", [
    row(1, { kind: "quote", reference: "Q-1", status: "draft" }),
    row(2, { kind: "quote", reference: "Q-2", status: "open", commercial_stage: "under_negotiation" }),
  ]);

  await user.click(await screen.findByRole("button", { name: "Kanban pipeline" }));
  const board = await screen.findByTestId("quote-kanban-board");
  expect(within(board).getByText("Q-1")).toBeVisible();
  expect(within(board).getByText("Q-2")).toBeVisible();

  await user.click(within(board).getByRole("button", { name: "Issue" }));
  await waitFor(() => expect(issuedId).toBe(1));
});
