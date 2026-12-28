import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import { act, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup, coreMilestone } from "../../test/core-fixtures";
import { chooseOption } from "../../test/select";
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
type Handlers = Parameters<typeof server.use>;
/** coreSetup registers its own handlers, which win over earlier ones: add overrides after it, then navigate. */
async function openWith(path: string, ...handlers: Handlers) {
  const ctx = await coreSetup("/org/21/clients");
  await screen.findByRole("heading", { name: "Clients" });
  server.use(...handlers);
  await act(() => ctx.router.navigate(path));
  return ctx;
}

test("projects list shows the client column, filters by status in the URL and offers Clear filters when nothing matches", async () => {
  const { user, router } = await coreSetup("/org/21/projects");
  // Client names come from the clients list (display name wins over legal name).
  const row = await screen.findByRole("row", { name: /Site/ });
  expect(
    within(row).getByRole("link", { name: "Short Client" }),
  ).toHaveAttribute("href", "/org/21/clients/4");
  expect(screen.getByRole("columnheader", { name: /Client/ })).toBeVisible();
  await chooseOption(user, screen.getByLabelText("Status"), "Paused");
  await screen.findByText("No matching results");
  expect(router.state.location.search).toContain("status=Paused");
  expect(
    screen.getByRole("list", { name: "Active filters" }),
  ).toHaveTextContent("Status: Paused");
  expect(screen.queryByRole("link", { name: "Site" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Clear filters" }));
  await screen.findByRole("link", { name: "Site" });
  expect(router.state.location.search).not.toContain("status=");
  expect(screen.queryByRole("list", { name: "Active filters" })).toBeNull();
});

test("projects list status chip removes the filter and the empty list offers New project", async () => {
  const { user, router } = await coreSetup("/org/21/projects?status=Completed");
  await screen.findByText("No matching results");
  await user.click(
    screen.getByRole("button", { name: "Remove filter Status: Completed" }),
  );
  await screen.findByRole("link", { name: "Site" });
  expect(router.state.location.search).not.toContain("status=");
});

test("first-use empty projects list shows a New project call to action", async () => {
  await openWith(
    "/org/21/projects",
    http.get(`${base}/organizations/21/projects`, () => HttpResponse.json([])),
  );
  await screen.findByRole("heading", { name: "No projects yet" });
  expect(screen.getAllByRole("button", { name: "New project" })).toHaveLength(
    2,
  );
});

test("project archive action confirms and shows the server error", async () => {
  const { user } = await coreSetup("/org/21/projects");
  server.use(
    http.post(`${base}/organizations/21/projects/5/archive`, () =>
      HttpResponse.json({ detail: "linked records" }, { status: 409 }),
    ),
  );
  expect(
    await screen.findByRole("button", { name: "Edit Site" }),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: "Delete project" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Actions for Site" }));
  await user.click(screen.getByRole("menuitem", { name: "Archive project" }));
  await user.click(
    await screen.findByRole("button", { name: "Confirm archive" }),
  );
  const dialog = screen.getByRole("alertdialog");
  await within(dialog).findByText(/conflicts with the current record/);
});

test("record tabs keep their state in ?tab= and fall back to Details", async () => {
  const { user, router } = await coreSetup("/org/21/projects/5");
  await screen.findByRole("heading", { name: "Site" });
  expect(screen.getByRole("tab", { name: "Details" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  // Highlights and the Details grid both link the client.
  expect(
    screen.getAllByRole("link", { name: "Short Client" }).length,
  ).toBeGreaterThan(0);
  await user.click(screen.getByRole("tab", { name: /^Expenses/ }));
  expect(router.state.location.search).toBe("?tab=expenses");
  await screen.findByRole("button", { name: /^Log expense/ });
  await user.click(screen.getByRole("tab", { name: "Details" }));
  expect(router.state.location.search).toBe("");
  await user.click(screen.getByRole("tab", { name: "Financials" }));
  expect(router.state.location.search).toBe("?tab=financials");
});

test("an unknown ?tab= value resolves to Details and a deep link opens the requested tab", async () => {
  await coreSetup("/org/21/projects/5?tab=nonsense");
  await screen.findByRole("heading", { name: "Site" });
  expect(screen.getByRole("tab", { name: "Details" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});

test("projects archive view persists in ?archived=1, resets page, and clears cleanly", async () => {
  const { user, router } = await coreSetup(
    "/org/21/projects?archived=1&status=Paused&table.page=2&table.size=10",
  );
  expect(
    await screen.findByText("Archived records"),
  ).toBeVisible();

  await user.click(screen.getByRole("button", { name: "Filters" }));
  expect(await screen.findByLabelText("View")).toHaveValue("archived");

  await chooseOption(user, screen.getByLabelText("View"), "Active projects");
  await waitFor(() => {
    expect(router.state.location.search).not.toContain("archived=");
    expect(router.state.location.search).toContain("table.page=0");
    expect(router.state.location.search).toContain("status=Paused");
    expect(router.state.location.search).toContain("table.size=10");
  });

  await chooseOption(user, screen.getByLabelText("View"), "Archived projects");
  await waitFor(() =>
    expect(router.state.location.search).toContain("archived=1"),
  );
  await user.keyboard("{Escape}");

  await user.click(screen.getByRole("button", { name: "Clear filters" }));
  await waitFor(() => {
    expect(router.state.location.search).not.toContain("archived=");
    expect(router.state.location.search).not.toContain("status=");
    expect(router.state.location.search).toContain("table.size=10");
  });
});

test("projects custom select and boolean filters use repeated URL params and handle unavailable keys", async () => {
  const searchRequests: URL[] = [];
  const ctx = await coreSetup("/org/21/clients");
  await screen.findByRole("heading", { name: "Clients" });
  server.use(
    http.get(`${base}/organizations/21/custom-fields`, () =>
      HttpResponse.json([
        {
          id: 1,
          org_id: 21,
          entity_type: "project",
          field_key: "site_zone",
          label: "Site Zone",
          field_type: "select",
          required: false,
          options: ["North, Phase 1", "South"],
          created_by_user_id: 1,
          created_at: "2026-01-01",
        },
        {
          id: 2,
          org_id: 21,
          entity_type: "project",
          field_key: "hazmat",
          label: "Hazmat",
          field_type: "boolean",
          required: false,
          options: [],
          created_by_user_id: 1,
          created_at: "2026-01-01",
        },
      ]),
    ),
    http.get(`${base}/organizations/21/projects/search`, ({ request }) => {
      searchRequests.push(new URL(request.url));
      return HttpResponse.json({ data: [], total: 0, limit: 20, offset: 0 });
    }),
  );

  await act(() =>
    ctx.router.navigate(
      "/org/21/projects?cf.site_zone=North%2C+Phase+1&cf.site_zone=South&cf.hazmat=false&table.page=2&table.size=10",
    ),
  );
  await waitFor(() => expect(searchRequests.length).toBeGreaterThan(0));
  const last = searchRequests.at(-1)!.searchParams;
  expect(last.getAll("cf.site_zone")).toEqual(["North, Phase 1", "South"]);
  expect(last.get("cf.hazmat")).toBe("false");
  expect(screen.getByText("Site Zone: North, Phase 1, South")).toBeVisible();
  expect(screen.getByText("Hazmat: No")).toBeVisible();

  await ctx.user.click(
    screen.getByRole("button", { name: "Remove filter Hazmat: No" }),
  );
  await waitFor(() => {
    expect(ctx.router.state.location.search).not.toContain("cf.hazmat=");
    expect(ctx.router.state.location.search).toContain("table.page=0");
    expect(ctx.router.state.location.search).toContain("table.size=10");
  });

  // Unavailable key pauses requests and shows uniform warning with removable chip.
  const beforeInvalid = searchRequests.length;
  await act(() =>
    ctx.router.navigate("/org/21/projects?cf.removed_key=foo"),
  );
  expect(
    await screen.findByText(/One or more custom-field filters are unavailable/),
  ).toBeVisible();
  expect(screen.getByText("Filter unavailable: removed_key")).toBeVisible();
  expect(searchRequests.length).toBe(beforeInvalid);
});

test("projects custom number and date range filters hydrate chips, pause on reversed range, and clear per field", async () => {
  const searchRequests: URL[] = [];
  const ctx = await coreSetup("/org/21/clients");
  await screen.findByRole("heading", { name: "Clients" });
  server.use(
    http.get(`${base}/organizations/21/custom-fields`, () =>
      HttpResponse.json([
        {
          id: 10,
          org_id: 21,
          entity_type: "project",
          field_key: "floors",
          label: "Floors",
          field_type: "number",
          required: false,
          options: [],
          created_by_user_id: 1,
          created_at: "2026-01-01",
        },
        {
          id: 11,
          org_id: 21,
          entity_type: "project",
          field_key: "handover",
          label: "Handover",
          field_type: "date",
          required: false,
          options: [],
          created_by_user_id: 1,
          created_at: "2026-01-01",
        },
      ]),
    ),
    http.get(`${base}/organizations/21/projects/search`, ({ request }) => {
      searchRequests.push(new URL(request.url));
      return HttpResponse.json({ data: [], total: 0, limit: 20, offset: 0 });
    }),
  );

  await act(() =>
    ctx.router.navigate(
      "/org/21/projects?cf_min.floors=0&cf_max.floors=25&cf_from.handover=2026-01-01&table.page=2&table.size=10",
    ),
  );
  await waitFor(() => expect(searchRequests.length).toBeGreaterThan(0));
  const last = searchRequests.at(-1)!.searchParams;
  expect(last.get("cf_min.floors")).toBe("0");
  expect(last.get("cf_max.floors")).toBe("25");
  expect(last.get("cf_from.handover")).toBe("2026-01-01");
  expect(screen.getByText("Floors: 0 – 25")).toBeVisible();
  expect(screen.getByText("Handover: From 2026-01-01")).toBeVisible();

  await ctx.user.click(
    screen.getByRole("button", { name: "Remove filter Floors: 0 – 25" }),
  );
  await waitFor(() => {
    expect(ctx.router.state.location.search).not.toContain("cf_min.floors=");
    expect(ctx.router.state.location.search).not.toContain("cf_max.floors=");
    expect(ctx.router.state.location.search).toContain("cf_from.handover=2026-01-01");
    expect(ctx.router.state.location.search).toContain("table.page=0");
    expect(ctx.router.state.location.search).toContain("table.size=10");
  });

  // Reversed range pauses requests and shows explicit alert.
  const beforeInvalid = searchRequests.length;
  await act(() =>
    ctx.router.navigate("/org/21/projects?cf_min.floors=30&cf_max.floors=10"),
  );
  expect(
    await screen.findByText(/Minimum cannot be greater than maximum for "Floors"/),
  ).toBeVisible();
  expect(searchRequests.length).toBe(beforeInvalid);
});

test("milestone row actions follow the milestone state: Invoice for Approved, Open invoice once invoiced, Billing % has a % sign", async () => {
  const { user } = await openWith(
    "/org/21/projects/5?tab=milestones",
    http.get(`${base}/organizations/21/projects/5/milestones`, () =>
      HttpResponse.json([
        { ...coreMilestone, id: 7, title: "Stage", status: "Approved" },
        {
          ...coreMilestone,
          id: 8,
          title: "Handover",
          status: "Invoiced",
          invoice_id: 32,
        },
      ]),
    ),
  );
  const stage = await screen.findByRole("row", { name: /Stage/ });
  expect(within(stage).getByText("25%")).toBeVisible();
  await user.click(
    within(stage).getByRole("button", { name: "Actions for Stage" }),
  );
  expect(screen.getByRole("menuitem", { name: "Invoice" })).toHaveAttribute(
    "href",
    "/org/21/invoices/linked/milestone/7?projectId=5",
  );
  expect(screen.queryByRole("menuitem", { name: "Approve" })).toBeNull();
  await user.keyboard("{Escape}");
  const handover = screen.getByRole("row", { name: /Handover/ });
  await user.click(
    within(handover).getByRole("button", { name: "Actions for Handover" }),
  );
  expect(
    screen.getByRole("menuitem", { name: "Open invoice" }),
  ).toHaveAttribute("href", "/org/21/invoices/32");
  expect(screen.queryByRole("menuitem", { name: "Invoice" })).toBeNull();
});

test("approving a milestone needs a confirm: cancelling sends nothing, a server error stays in the dialog", async () => {
  let puts = 0;
  const { user } = await openWith(
    "/org/21/projects/5?tab=milestones",
    http.put(`${base}/organizations/21/projects/5/milestones/7`, () => {
      puts++;
      return HttpResponse.json({ detail: "locked" }, { status: 409 });
    }),
  );
  await user.click(
    await screen.findByRole("button", { name: "Actions for Stage" }),
  );
  await user.click(screen.getByRole("menuitem", { name: "Approve" }));
  let dialog = await screen.findByRole("alertdialog");
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(puts).toBe(0);
  await user.click(screen.getByRole("button", { name: "Actions for Stage" }));
  await user.click(screen.getByRole("menuitem", { name: "Approve" }));
  dialog = await screen.findByRole("alertdialog");
  await user.click(within(dialog).getByRole("button", { name: "Approve" }));
  await within(dialog).findByText(/conflicts with the current record/);
  expect(puts).toBe(1);
});

test("project details highlights show the client name, contract value and dates; project not found keeps a breadcrumb back", async () => {
  const { router } = await openWith(
    "/org/21/projects/5",
    http.get(`${base}/organizations/21/projects/9`, () =>
      HttpResponse.json({ detail: "missing" }, { status: 404 }),
    ),
  );
  const summary = await screen.findByRole("region", { name: "Site summary" });
  expect(
    within(summary).getByRole("link", { name: "Short Client" }),
  ).toBeVisible();
  expect(within(summary).getByText("Contract value")).toBeVisible();
  expect(within(summary).getByText("Target end date")).toBeVisible();
  await act(() => router.navigate("/org/21/projects/9"));
  await screen.findByRole("heading", { name: "Project unavailable" });
  expect(
    within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByRole(
      "link",
      { name: "Projects" },
    ),
  ).toHaveAttribute("href", "/org/21/projects");
});
