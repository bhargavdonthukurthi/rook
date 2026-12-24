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

test("status tabs omit counts, use registry labels and persist in the URL", async () => {
  const { user, router } = await open();
  await screen.findByRole("tab", { name: "All" });
  expect(tab(/^Unpaid$/)).toBeVisible();
  expect(tab(/^Overdue$/)).toBeVisible();
  expect(tab(/^Draft$/)).toBeVisible();
  expect(screen.queryByRole("tab", { name: /^Issued/ })).toBeNull();
  expect(screen.queryByRole("tab", { name: /^Pending approval/ })).toBeNull();
  expect(screen.queryByRole("tab", { name: /^Retention held/ })).toBeNull();
  expect(screen.queryByText("pending_approval")).toBeNull();
  expect(screen.queryByText(/pending approval$/)).toBeNull();
  expect(tab(/^All$/)).toHaveAttribute("aria-selected", "true");
  const activeTab = tab(/^All$/);
  const panelId = activeTab.getAttribute("aria-controls");
  expect(panelId).toBeTruthy();
  const panel = document.getElementById(panelId!);
  expect(panel).toHaveAttribute("role", "tabpanel");
  expect(panel).toHaveAttribute("aria-labelledby", activeTab.id);

  await user.click(tab(/^Draft$/));
  expect(router.state.location.search).toContain("status=draft");
  const table = screen.getByRole("table");
  expect(within(table).getByText("INV-1")).toBeVisible();
  expect(within(table).queryByText("INV-2")).toBeNull();
  expect(tab(/^Draft$/)).toHaveAttribute("aria-selected", "true");
  // The status also shows as a removable chip.
  expect(
    screen.getByRole("button", { name: "Remove filter Status: Draft" }),
  ).toBeVisible();

  await user.click(tab(/^All$/));
  expect(router.state.location.search).not.toContain("status=");
  expect(within(screen.getByRole("table")).getByText("INV-2")).toBeVisible();
});

test("a non-quick status in the URL keeps records visible with valid ARIA and filters work inside Filters", async () => {
  const { user, router } = await open("/org/21/invoices?status=approved");
  await screen.findByRole("tab", { name: "All" });
  // No quick tab is falsely selected; panel switches to a labeled region with no dangling aria-labelledby.
  for (const t of screen.getAllByRole("tab")) {
    expect(t).toHaveAttribute("aria-selected", "false");
    const targetId = t.getAttribute("aria-controls");
    expect(targetId && document.getElementById(targetId)).toBeTruthy();
  }
  const region = screen.getByRole("region", { name: "Invoices list" });
  expect(region).not.toHaveAttribute("aria-labelledby");
  expect(within(screen.getByRole("table")).queryByText("INV-1")).toBeNull();
  expect(within(screen.getByRole("table")).getByText("INV-2")).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Remove filter Status: Issued" }),
  ).toBeVisible();

  // Client and full Status selectors are inline for invoices; Filters holds date/archive controls without a duplicate Status selector.
  await chooseOption(
    user,
    screen.getByRole("combobox", { name: "Client" }),
    "Beta Ltd",
  );
  expect(router.state.location.search).toContain("client=Beta+Ltd");
  expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue("approved");

  await user.click(screen.getByRole("button", { name: "Filters" }));
  expect(screen.getAllByRole("combobox", { name: "Status" })).toHaveLength(1);
  fireEvent.change(screen.getByLabelText("Issued from"), {
    target: { value: "2026-03-01" },
  });
  expect(router.state.location.search).toContain("from=2026-03-01");
  fireEvent.change(screen.getByLabelText("Issued to"), {
    target: { value: "2026-06-30" },
  });
  expect(router.state.location.search).toContain("to=2026-06-30");
  await user.click(screen.getByRole("button", { name: "Done" }));

  // Changing quick view updates the inline Status selector.
  await user.click(tab(/^Draft$/));
  expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue("draft");
  await user.click(tab(/^All$/));
  expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue("all");

  await user.click(
    screen.getByRole("button", { name: "Remove filter Client: Beta Ltd" }),
  );
  expect(router.state.location.search).not.toContain("client=");
});

test("filters that match nothing show the filtered-empty state and Clear filters restores the list", async () => {
  const { user, router } = await open();
  await screen.findByRole("tab", { name: "All" });
  await chooseOption(
    user,
    screen.getByRole("combobox", { name: "Client" }),
    "Beta Ltd",
  );
  await user.click(tab(/^Draft$/));
  expect(screen.getByText("No matching results")).toBeVisible();
  expect(screen.queryByText("No invoices yet")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(router.state.location.search).not.toMatch(/status=|client=/);
  expect(within(screen.getByRole("table")).getByText("INV-1")).toBeVisible();
  expect(tab(/^All$/)).toHaveAttribute("aria-selected", "true");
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
  await screen.findByRole("tab", { name: "All" });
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
  await screen.findByRole("tab", { name: "All" });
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
  await screen.findByRole("tab", { name: "All" });
  expect(tab(/^Draft$/)).toBeVisible();
  expect(tab(/^Open$/)).toBeVisible();
  expect(tab(/^Approved$/)).toBeVisible();
  expect(screen.queryByRole("tab", { name: /^Pending approval/ })).toBeNull();
  expect(screen.queryByRole("tab", { name: /^Unpaid/ })).toBeNull();
  expect(screen.getByRole("link", { name: "New quote" })).toHaveAttribute(
    "href",
    "/org/21/quotes/new",
  );
  // Quotes also keep the full Status selector inline while Filters is closed.
  await chooseOption(
    user,
    screen.getByRole("combobox", { name: "Status" }),
    "Pending approval",
  );
  expect(router.state.location.search).toContain("status=pending_approval");
  expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue(
    "pending_approval",
  );
  const table = screen.getByRole("table");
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

test("quick-view tabs support LTR arrow keys, Home/End, and keep the content node stable across quick and non-quick statuses", async () => {
  const { user } = await open();
  const allTab = await screen.findByRole("tab", { name: "All" });
  const unpaidTab = tab(/^Unpaid$/);
  const draftTab = tab(/^Draft$/);
  const panelNode = document.getElementById(allTab.getAttribute("aria-controls")!)!;

  allTab.focus();
  await user.keyboard("{ArrowRight}");
  expect(unpaidTab).toHaveFocus();
  expect(unpaidTab).toHaveAttribute("aria-selected", "true");
  expect(unpaidTab).toHaveAttribute("tabindex", "0");
  expect(allTab).toHaveAttribute("tabindex", "-1");

  await user.keyboard("{End}");
  expect(draftTab).toHaveFocus();
  expect(draftTab).toHaveAttribute("aria-selected", "true");

  // Wrapping past the end returns to All.
  await user.keyboard("{ArrowRight}");
  expect(allTab).toHaveFocus();
  expect(allTab).toHaveAttribute("aria-selected", "true");

  await user.keyboard("{Home}");
  expect(allTab).toHaveFocus();

  // Switching to a non-quick status via the inline Status selector keeps the exact same DOM node mounted.
  await chooseOption(user, screen.getByRole("combobox", { name: "Status" }), "Issued");
  expect(panelNode).toHaveAttribute("role", "region");
  expect(panelNode).not.toHaveAttribute("aria-labelledby");
  expect(document.getElementById(allTab.getAttribute("aria-controls")!)).toBe(panelNode);
  expect(allTab).toHaveAttribute("tabindex", "0");
  for (const t of screen.getAllByRole("tab")) {
    expect(t).toHaveAttribute("aria-selected", "false");
  }
});

test("quick-view tabs reverse horizontal arrow navigation in RTL", async () => {
  document.documentElement.setAttribute("dir", "rtl");
  try {
    const { user } = await open();
    const allTab = await screen.findByRole("tab", { name: "All" });
    const unpaidTab = tab(/^Unpaid$/);
    const draftTab = tab(/^Draft$/);

    allTab.focus();
    // In RTL, ArrowLeft advances visually to the next item (Unpaid).
    await user.keyboard("{ArrowLeft}");
    expect(unpaidTab).toHaveFocus();
    expect(unpaidTab).toHaveAttribute("aria-selected", "true");

    // ArrowRight moves back to All, then wraps to Draft.
    await user.keyboard("{ArrowRight}");
    expect(allTab).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(draftTab).toHaveFocus();
    expect(draftTab).toHaveAttribute("aria-selected", "true");
  } finally {
    document.documentElement.removeAttribute("dir");
  }
});

test("invoice advanced filters convert amounts in minor units, hide invoice-only fields on quotes, and pause invalid requests", async () => {
  const requests: URL[] = [];
  await open("/org/21/invoices");
  server.use(
    http.get(`${base}/organizations/21/documents`, ({ request }) => {
      const url = new URL(request.url);
      requests.push(url);
      if (url.searchParams.get("paged") === "true") {
        const limit = Number(url.searchParams.get("limit") ?? 20);
        const offset = Number(url.searchParams.get("offset") ?? 0);
        return HttpResponse.json({
          data: invoices.slice(offset, offset + limit),
          total: invoices.length,
          limit,
          offset,
        });
      }
      return HttpResponse.json(invoices);
    }),
  );

  // Amount range without currency pauses requests and shows warning alert.
  const { user, router } = await open(
    "/org/21/invoices?total_min=10&table.size=10",
  );
  expect(
    await screen.findByText(
      /Select a currency before filtering by amount or balance range/,
    ),
  ).toBeVisible();
  expect(requests).toHaveLength(0);

  // Supplying KWD (3 decimals) sends exact integer minor units (12.500 -> 12500).
  const beforeValid = requests.length;
  await user.click(screen.getByRole("button", { name: "Filters" }));
  const adv = await screen.findByText("Advanced");
  await user.click(adv);
  await user.type(screen.getByLabelText("Currency"), "KWD");
  await user.clear(screen.getByLabelText("Total minimum"));
  await user.type(screen.getByLabelText("Total minimum"), "12.500");
  await user.type(screen.getByLabelText("Overdue at least days"), "30");
  await waitFor(() => expect(requests.length).toBeGreaterThan(beforeValid));
  const last = requests.at(-1)!.searchParams;
  expect(last.get("paged")).toBe("true");
  expect(last.get("currency")).toBe("KWD");
  expect(last.get("total_min_minor")).toBe("12500");
  expect(last.get("overdue_min_days")).toBe("30");

  // Invoice-only controls are visible on Invoices.
  expect(screen.getByLabelText("Outstanding minimum")).toBeVisible();
  expect(screen.getByLabelText("Retention status")).toBeVisible();

  await user.keyboard("{Escape}");
  expect(screen.getByText("Currency: KWD")).toBeVisible();
  expect(screen.getByText("Overdue ≥ 30d")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Clear filters" }));
  await waitFor(() => {
    expect(router.state.location.search).not.toContain("currency=");
    expect(router.state.location.search).not.toContain("total_min=");
    expect(router.state.location.search).toContain("table.size=10");
  });

  // Quotes hide invoice-only advanced controls.
  const quoteCtx = await open("/org/21/quotes");
  await quoteCtx.user.click(
    screen.getByRole("button", { name: "Filters" }),
  );
  await quoteCtx.user.click(await screen.findByText("Advanced"));
  expect(screen.getByLabelText("Currency")).toBeVisible();
  expect(screen.getByLabelText("PO number")).toBeVisible();
  expect(screen.queryByLabelText("Outstanding minimum")).toBeNull();
  expect(screen.queryByLabelText("Retention status")).toBeNull();
  expect(screen.queryByLabelText("Overdue at least days")).toBeNull();
});

test("Documents list uses server pagination/totals, forwards quick views, and Kanban stays unpaginated", async () => {
  const requests: URL[] = [];
  await open("/org/21/invoices");
  server.use(
    http.get(`${base}/organizations/21/documents`, ({ request }) => {
      const url = new URL(request.url);
      requests.push(url);
      if (url.searchParams.get("paged") === "true") {
        const limit = Number(url.searchParams.get("limit") ?? 10);
        const offset = Number(url.searchParams.get("offset") ?? 0);
        const status = url.searchParams.get("status");
        if (status === "unpaid") {
          return HttpResponse.json({
            data: [invoices[1]],
            total: 1,
            limit,
            offset,
          });
        }
        return HttpResponse.json({
          data: offset > 0 ? [invoices[2]] : [invoices[0]],
          total: 25,
          limit,
          offset,
        });
      }
      return HttpResponse.json(invoices);
    }),
  );

  // Page 2 sends limit=10&offset=10 and renders server record beyond page 1.
  await open("/org/21/invoices?table.size=10&table.page=1");
  await waitFor(() => expect(requests.length).toBeGreaterThan(0));
  const pagedReq = requests.at(-1)!.searchParams;
  expect(pagedReq.get("paged")).toBe("true");
  expect(pagedReq.get("limit")).toBe("10");
  expect(pagedReq.get("offset")).toBe("10");
  expect(await screen.findByText("INV-3")).toBeVisible();

  // Quick view sends status=unpaid and client URL param sends client_name to the server before pagination.
  const { user } = await open("/org/21/invoices?table.size=10&client=Beta+Ltd");
  await waitFor(() =>
    expect(requests.at(-1)!.searchParams.get("client_name")).toBe("Beta Ltd"),
  );
  await user.click(await screen.findByRole("tab", { name: "Unpaid" }));
  await waitFor(() =>
    expect(requests.at(-1)!.searchParams.get("status")).toBe("unpaid"),
  );
  expect(await screen.findByText("INV-2")).toBeVisible();

  // Quote Kanban keeps the unpaginated path (paged param omitted).
  requests.length = 0;
  await open("/org/21/quotes?view=kanban");
  await waitFor(() => expect(requests.length).toBeGreaterThan(0));
  expect(requests.at(-1)!.searchParams.get("paged")).toBeNull();
});
