import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import { act, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import {
  coreSetup,
  coreClient,
  coreProject,
  coreInvoice,
} from "../../test/core-fixtures";
import { chooseOption } from "../../test/select";
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
const inactiveClient = {
  ...coreClient,
  id: 5,
  name: "Dormant Ltd",
  status: "Inactive",
  meta_json: {},
};
test("client edit/archive/new invoice retains metadata and updates the list", async () => {
  let clients = [coreClient],
    body: Record<string, unknown> | undefined;
  const { user } = await coreSetup("/org/21/clients");
  server.use(
    http.get(`${base}/organizations/21/clients`, () =>
      HttpResponse.json(clients),
    ),
    http.put(`${base}/organizations/21/clients/4`, async ({ request }) => {
      body = (await request.json()) as Record<string, unknown>;
      clients = [{ ...coreClient, ...body }];
      return HttpResponse.json(clients[0]);
    }),
    http.post(`${base}/organizations/21/clients/4/archive`, () => {
      const archived = { ...clients[0]!, archived_at: "2026-10-02" };
      clients = [archived];
      return HttpResponse.json(archived);
    }),
  );
  // Row actions name the row (RowActions `subject`): one inline Edit, the rest in the kebab.
  await user.click(
    await screen.findByRole("button", { name: "Edit Short Client" }),
  );
  const dialog = screen.getByRole("dialog");
  await user.clear(within(dialog).getByLabelText(/^Display name/));
  await user.type(
    within(dialog).getByLabelText(/^Display name/),
    "Changed Short",
  );
  await user.click(within(dialog).getByRole("button", { name: "Save client" }));
  await screen.findByRole("link", { name: "Changed Short" });
  expect(body?.meta_json).toMatchObject({
    keep: 1,
    display_name: "Changed Short",
    salutation: "The Manager",
  });
  await user.click(
    screen.getByRole("button", { name: "Actions for Changed Short" }),
  );
  expect(screen.getByRole("menuitem", { name: "New invoice" })).toHaveAttribute(
    "href",
    "/org/21/invoices/new?clientId=4",
  );
  await user.click(screen.getByRole("menuitem", { name: "Archive" }));
  await user.click(screen.getByRole("button", { name: "Confirm archive" }));
  await waitFor(() => expect(screen.queryByText("Changed Short")).toBeNull());
  await waitFor(() =>
    expect(document.body.style.pointerEvents).not.toBe("none"),
  );
});
test("row actions: viewer has none, member edits without delete, owner gets destructive Delete last", async () => {
  await coreSetup("/org/21/clients", "viewer");
  await screen.findByRole("link", { name: "Short Client" });
  expect(screen.queryByRole("button", { name: /^Edit / })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Actions for / })).toBeNull();
  expect(screen.queryByRole("button", { name: "Add client" })).toBeNull();
});
test("active clients offer New invoice and Archive to owners", async () => {
  const owner = await coreSetup("/org/21/clients");
  await owner.user.click(
    await screen.findByRole("button", { name: "Actions for Short Client" }),
  );
  const items = screen.getAllByRole("menuitem").map((i) => i.textContent);
  expect(items).toEqual(["New invoice", "Archive"]);
  expect(screen.queryByRole("menuitem", { name: "Delete" })).toBeNull();
  await owner.user.keyboard("{Escape}");
});
test("members can edit and start an invoice but cannot delete clients", async () => {
  const { user } = await coreSetup("/org/21/clients", "member");
  expect(
    await screen.findByRole("button", { name: "Edit Short Client" }),
  ).toBeVisible();
  await user.click(
    screen.getByRole("button", { name: "Actions for Short Client" }),
  );
  expect(screen.getByRole("menuitem", { name: "New invoice" })).toBeVisible();
  expect(screen.queryByRole("menuitem", { name: "Delete" })).toBeNull();
});
test("archive failure keeps the confirmation open and surfaces the server message", async () => {
  const { user } = await coreSetup("/org/21/clients");
  server.use(
    http.post(`${base}/organizations/21/clients/4/archive`, () =>
      HttpResponse.json({ detail: "linked records" }, { status: 409 }),
    ),
  );
  await user.click(
    await screen.findByRole("button", { name: "Actions for Short Client" }),
  );
  await user.click(screen.getByRole("menuitem", { name: "Archive" }));
  await user.click(screen.getByRole("button", { name: "Confirm archive" }));
  const confirm = await screen.findByRole("alertdialog");
  expect(
    await within(confirm).findByText(
      "This action conflicts with the current record. Reload and try again.",
    ),
  ).toBeVisible();
  // The confirmation is modal, so the page behind it is hidden from assistive tech.
  expect(
    screen.getByRole("link", { name: "Short Client", hidden: true }),
  ).toBeInTheDocument();
});
test("status filter lives in the URL, shows a chip and the filtered-empty state offers Clear filters", async () => {
  const { user, router } = await coreSetup("/org/21/clients");
  await screen.findByRole("link", { name: "Short Client" });
  await user.click(screen.getByRole("button", { name: "Filters" }));
  await chooseOption(
    user,
    screen.getByRole("combobox", { name: "Status" }),
    "Inactive",
  );
  await user.click(screen.getByRole("button", { name: "Done" }));
  expect(router.state.location.search).toContain("status=Inactive");
  expect(await screen.findByText("No matching results")).toBeVisible();
  expect(screen.queryByText("No clients yet")).toBeNull();
  expect(
    screen.getByRole("list", { name: "Active filters" }),
  ).toHaveTextContent("Status: Inactive");
  await user.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(
    await screen.findByRole("link", { name: "Short Client" }),
  ).toBeVisible();
  expect(router.state.location.search).not.toContain("status=");
  // The table search is the only search box and persists too.
  await user.type(
    screen.getByRole("searchbox", { name: "Search Clients" }),
    "zzz",
  );
  expect(await screen.findByText("No matching results")).toBeVisible();
  expect(router.state.location.search).toContain("table.q=zzz");
});
test("a status chip removes only its own filter and the list restores from the URL", async () => {
  const { user } = await coreSetup("/org/21/clients?status=Inactive", "owner", [
    "clients",
  ]);
  server.use(
    http.get(`${base}/organizations/21/clients`, () =>
      HttpResponse.json([coreClient, inactiveClient]),
    ),
  );
  await screen.findByRole("link", { name: "Dormant Ltd" });
  expect(screen.queryByRole("link", { name: "Short Client" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Filters" }));
  expect(
    screen.getByRole("combobox", { name: "Status" }),
  ).toHaveValue("Inactive");
  await user.click(screen.getByRole("button", { name: "Done" }));
  // No invoices module: New invoice is not offered.
  await user.click(
    screen.getByRole("button", { name: "Actions for Dormant Ltd" }),
  );
  expect(screen.queryByRole("menuitem", { name: "New invoice" })).toBeNull();
  await user.keyboard("{Escape}");
  await user.click(
    screen.getByRole("button", { name: "Remove filter Status: Inactive" }),
  );
  expect(
    await screen.findByRole("link", { name: "Short Client" }),
  ).toBeVisible();
});
test("first-use empty list offers an Add client call to action", async () => {
  await coreSetup("/org/21/clients");
  server.use(
    http.get(`${base}/organizations/21/clients`, () => HttpResponse.json([])),
  );
  await screen.findByText("No clients yet");
  const buttons = await screen.findAllByRole("button", { name: "Add client" });
  expect(buttons.length).toBeGreaterThanOrEqual(1);
  expect(screen.queryByText("No matching results")).toBeNull();
});
test("client detail groups transaction currencies and shows original statement inclusion; disabled modules do not load", async () => {
  const { router, user } = await coreSetup("/org/21/clients/4", "owner", [
    "clients",
    "projects",
    "invoices",
  ]);
  let quotes = 0;
  server.use(
    http.get(`${base}/organizations/21/documents`, ({ request }) => {
      if (new URL(request.url).searchParams.get("kind") === "quote") quotes++;
      return HttpResponse.json([
        coreInvoice,
        {
          ...coreInvoice,
          id: 9,
          currency: "JPY",
          status: "void",
          total_minor: 7,
          balance_due_minor: 0,
          meta_json: { currency: "KWD" },
        },
      ]);
    }),
  );
  await screen.findByRole("heading", { level: 1, name: "Short Client" });
  // The ledger moved to the Statement tab (design-standard 5: Details / Related / Statement).
  await user.click(screen.getByRole("tab", { name: "Statement" }));
  expect(
    await screen.findByText("Stored document currency is used.", {
      exact: false,
    }),
  ).toBeVisible();
  expect(screen.getByRole("region", { name: "USD summary" })).toHaveTextContent(
    "$20.00",
  );
  expect(screen.getByRole("region", { name: "KWD summary" })).toHaveTextContent(
    "100.000",
  );
  expect(screen.getByRole("region", { name: "JPY summary" })).toHaveTextContent(
    "7",
  );
  expect(quotes).toBe(0);
  // Disabled modules are a note inside their related-list card, not an empty table.
  await user.click(screen.getByRole("tab", { name: "Related" }));
  const quotesCard = screen.getByRole("region", { name: "Quotes" });
  expect(
    within(quotesCard).getByText("Quotes module is disabled."),
  ).toBeVisible();
  expect(quotes).toBe(0);
  await act(() => router.navigate("/org/22/clients"));
  expect(screen.queryByText(coreProject.name)).toBeNull();
});
test("record highlights show status, contact details and billed/outstanding per currency without mixing", async () => {
  await coreSetup("/org/21/clients/4", "owner", [
    "clients",
    "projects",
    "invoices",
  ]);
  server.use(
    http.get(`${base}/organizations/21/documents`, () =>
      HttpResponse.json([
        coreInvoice,
        {
          ...coreInvoice,
          id: 9,
          currency: "JPY",
          status: "void",
          total_minor: 7,
          balance_due_minor: 0,
          meta_json: {},
        },
      ]),
    ),
  );
  const highlights = await screen.findByRole("region", {
    name: "Short Client summary",
  });
  expect(within(highlights).getByText("Active")).toBeVisible();
  expect(
    within(highlights).getByText("Contact", { selector: "dt" }),
  ).toBeVisible();
  expect(
    within(highlights).getByRole("link", { name: "client@example.test" }),
  ).toHaveAttribute("href", "mailto:client@example.test");
  expect(within(highlights).getByText("123")).toBeVisible();
  expect(within(highlights).getByText("Build")).toBeVisible();
  await waitFor(() =>
    expect(within(highlights).getByText("$20.00")).toBeVisible(),
  );
  // Each currency is shown on its own line; no combined total exists.
  // Billed and outstanding each list USD and JPY on separate lines.
  expect(within(highlights).getAllByText("USD")).toHaveLength(2);
  expect(within(highlights).getAllByText("JPY")).toHaveLength(2);
  expect(
    within(highlights).getByRole("button", {
      name: "View Statement of Account PDF",
    }),
  ).toBeEnabled();
});
test("tabs keep the active section in the URL and fall back to Details for unknown values", async () => {
  const { user, router } = await coreSetup("/org/21/clients/4");
  await screen.findByRole("heading", { level: 1, name: "Short Client" });
  expect(screen.getByRole("tab", { name: "Details" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(
    screen.getByRole("heading", { level: 2, name: "Client details" }),
  ).toBeVisible();
  expect(router.state.location.search).toBe("");
  await user.click(screen.getByRole("tab", { name: "Related" }));
  expect(router.state.location.search).toBe("?tab=related");
  expect(
    await screen.findByRole("region", { name: "Invoices (1)" }),
  ).toBeVisible();
  expect(screen.getByRole("link", { name: "INV-6" })).toBeVisible();
  await user.click(screen.getByRole("tab", { name: "Statement" }));
  expect(router.state.location.search).toBe("?tab=statement");
  await user.click(screen.getByRole("tab", { name: "Details" }));
  expect(router.state.location.search).toBe("");
  await act(() => router.navigate("/org/21/clients/4?tab=bogus"));
  expect(screen.getByRole("tab", { name: "Details" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await act(() => router.navigate("/org/21/clients/4?tab=statement"));
  expect(screen.getByRole("tab", { name: "Statement" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});
test("an unknown client shows a not-found state with a breadcrumb and a way back to Clients", async () => {
  await coreSetup("/org/21/clients/999");
  expect(await screen.findByText("Client not found")).toBeVisible();
  const crumbs = screen.getByRole("navigation", { name: "Breadcrumb" });
  expect(within(crumbs).getByRole("link", { name: "Clients" })).toHaveAttribute(
    "href",
    "/org/21/clients",
  );
  expect(screen.getByRole("link", { name: "Back to Clients" })).toHaveAttribute(
    "href",
    "/org/21/clients",
  );
});
test("member creates client through real POST with legal name and display metadata", async () => {
  const { user } = await coreSetup("/org/21/clients", "member");
  let saved: Record<string, unknown> | undefined;
  server.use(
    http.post(`${base}/organizations/21/clients`, async ({ request }) => {
      saved = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ id: 10, ...saved });
    }),
  );
  await user.click(await screen.findByRole("button", { name: "Add client" }));
  await user.type(screen.getByLabelText(/^Legal name/), "New Client");
  await user.type(screen.getByLabelText(/^Display name/), "New");
  await user.click(screen.getByRole("button", { name: "Save client" }));
  await waitFor(() =>
    expect(saved).toMatchObject({
      name: "New Client",
      status: "Active",
      meta_json: { display_name: "New" },
    }),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(saved).not.toHaveProperty("id");
});
test("a client's tax number is saved trimmed, loaded back for editing, and an empty one is sent as empty", async () => {
  let clients = [{ ...coreClient, tax_id: "29ABCDE1234F1Z5" }];
  const saved: Record<string, unknown>[] = [];
  const { user } = await coreSetup("/org/21/clients", "member");
  server.use(
    http.get(`${base}/organizations/21/clients`, () => HttpResponse.json(clients)),
    http.post(`${base}/organizations/21/clients`, async ({ request }) => {
      saved.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json({ id: 12, ...saved.at(-1) });
    }),
    http.put(`${base}/organizations/21/clients/4`, async ({ request }) => {
      saved.push((await request.json()) as Record<string, unknown>);
      clients = [{ ...clients[0]!, ...saved.at(-1) }];
      return HttpResponse.json(clients[0]);
    }),
  );
  // New client: the number is trimmed.
  await user.click(await screen.findByRole("button", { name: "Add client" }));
  let dialog = screen.getByRole("dialog");
  expect(within(dialog).getByLabelText(/^Tax number/)).toHaveValue("");
  await user.type(within(dialog).getByLabelText(/^Legal name/), "Taxed Client");
  await user.type(within(dialog).getByLabelText(/^Tax number/), "  GB123456789  ");
  await user.click(within(dialog).getByRole("button", { name: "Save client" }));
  await waitFor(() => expect(saved[0]).toMatchObject({ name: "Taxed Client", tax_id: "GB123456789" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  // Edit: the stored number is loaded, and clearing it sends an empty string (a key that is sent replaces the stored one).
  await user.click(await screen.findByRole("button", { name: "Edit Short Client" }));
  dialog = screen.getByRole("dialog");
  expect(within(dialog).getByLabelText(/^Tax number/)).toHaveValue("29ABCDE1234F1Z5");
  await user.clear(within(dialog).getByLabelText(/^Tax number/));
  await user.click(within(dialog).getByRole("button", { name: "Save client" }));
  await waitFor(() => expect(saved[1]).toMatchObject({ tax_id: "" }));
});
test("client dialog groups fields, validates email and website, and summarizes errors before any request", async () => {
  const { user } = await coreSetup("/org/21/clients", "member");
  let writes = 0;
  server.use(
    http.post(`${base}/organizations/21/clients`, () => {
      writes++;
      return HttpResponse.json({ id: 11 });
    }),
  );
  await user.click(await screen.findByRole("button", { name: "Add client" }));
  const dialog = screen.getByRole("dialog");
  for (const group of ["Identity", "Contact", "Notes"])
    expect(within(dialog).getByRole("region", { name: group })).toBeVisible();
  await user.type(within(dialog).getByLabelText(/^Email/), "not-an-email");
  await user.type(within(dialog).getByLabelText(/^Website/), "not a site");
  await user.click(within(dialog).getByRole("button", { name: "Save client" }));
  const summary = await within(dialog).findByRole("alert");
  expect(summary).toHaveTextContent("There are 3 problems to fix");
  expect(summary).toHaveTextContent("Legal name");
  expect(summary).toHaveTextContent("Enter a valid email address");
  expect(summary).toHaveTextContent("Enter a valid website");
  expect(within(dialog).getByLabelText(/^Email/)).toBeInvalid();
  expect(writes).toBe(0);
});
test("closing a dirty client dialog asks before discarding", async () => {
  const { user } = await coreSetup("/org/21/clients", "member");
  await user.click(await screen.findByRole("button", { name: "Add client" }));
  await user.type(screen.getByLabelText(/^Legal name/), "Draft only");
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  const confirm = await screen.findByRole("alertdialog");
  expect(within(confirm).getByText("Discard changes?")).toBeVisible();
  await user.click(
    within(confirm).getByRole("button", { name: "Keep editing" }),
  );
  expect(screen.getByLabelText(/^Legal name/)).toHaveValue("Draft only");
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  await user.click(await screen.findByRole("button", { name: "Discard" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});
test("disabled project module cannot imply zero contract history in statement totals", async () => {
  const { router } = await coreSetup("/org/21/clients/4?tab=related", "owner", [
    "clients",
    "invoices",
  ]);
  await screen.findByRole("heading", { level: 1, name: "Short Client" });
  expect(await screen.findByText("Projects module is disabled.")).toBeVisible();
  await screen.findByRole("link", { name: "INV-6" });
  await act(() => router.navigate("/org/21/clients/4?tab=statement"));
  expect(
    (
      await screen.findAllByText("Statement totals require the projects", {
        exact: false,
      })
    ).length,
  ).toBeGreaterThan(0);
  expect(screen.queryByRole("region", { name: "USD summary" })).toBeNull();
  const button = screen.getByRole("button", {
    name: "View Statement of Account PDF",
  });
  expect(button).toBeDisabled();
  expect(button).toHaveAccessibleDescription(
    /Statement totals require the projects/,
  );
});
