import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreClient, coreSetup } from "../../test/core-fixtures";
import { localCalendarDate } from "../../domain/dates";
import { OVER_RELEASE_MESSAGE } from "./model";
import { chooseOption, searchAndChoose, shownOption } from "../../test/select";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const GOODS = `${base}/organizations/21/goods-ledger`;
const MODULES = ["clients", "goods_ledger"];
const today = localCalendarDate(new Date());
const daysAgo = (days: number) =>
  localCalendarDate(new Date(Date.now() - days * 86_400_000));

type Holding = ReturnType<typeof holding>;
function holding(over: Record<string, unknown>) {
  return {
    id: 11,
    client_id: 4,
    client_name: "Legal Client",
    direction: "IN",
    description: "Two suitcases",
    quantity_milli: 3000,
    unit: "pcs",
    entry_date: daysAgo(10),
    ticket_ref: "T-100",
    note: "",
    released_milli: 0,
    held_milli: 3000,
    status: "held",
    releases: [] as Array<Record<string, unknown>>,
    created_at: "2026-10-01 10:00:00",
    ...over,
  };
}
const suitcases = holding({});
const cloth = holding({
  id: 12,
  description: "Cloth bundle",
  quantity_milli: 10000,
  unit: "kg",
  ticket_ref: "T-101",
  entry_date: daysAgo(3),
  released_milli: 2500,
  held_milli: 7500,
  status: "partially_released",
  releases: [
    {
      id: 91,
      parent_entry_id: 12,
      quantity_milli: 2500,
      entry_date: daysAgo(1),
      note: "first pickup",
      created_at: "2026-10-02 10:00:00",
    },
  ],
});
const oldBag = holding({
  id: 13,
  description: "Old bag",
  quantity_milli: 1000,
  unit: "",
  ticket_ref: "",
  entry_date: daysAgo(40),
  released_milli: 1000,
  held_milli: 0,
  status: "released",
});

type Logged = {
  method: string;
  path: string;
  search: Record<string, string>;
  body?: Record<string, unknown>;
};

/** In-memory goods ledger that filters like the server and records every request. */
function goodsServer(
  initial: Holding[] = [suitcases, cloth, oldBag],
  options: {
    releaseStatus?: number;
    deleteStatus?: number;
    /** On a refused release, someone else has meanwhile released down to this held quantity. */
    heldAfterRefusal?: number;
  } = {},
) {
  const log: Logged[] = [];
  const rows = structuredClone(initial);
  server.use(
    http.get(`${GOODS}/summary`, () =>
      HttpResponse.json({
        data: [
          {
            client_id: 4,
            client_name: "Legal Client",
            open_holdings: 2,
            held_lines: [
              { description: "Shirts", unit: "pcs", held_milli: 5000 },
              { description: "Trousers", unit: "pcs", held_milli: 2000 },
            ],
          },
          {
            client_id: 9,
            client_name: "Other Co",
            open_holdings: 1,
            held_lines: [{ description: "Lamp", unit: "", held_milli: 1000 }],
          },
        ],
        total_open_holdings: 3,
      }),
    ),
    http.get(GOODS, ({ request }) => {
      const url = new URL(request.url);
      const search = Object.fromEntries(url.searchParams);
      log.push({ method: "GET", path: "list", search });
      const status = search.status ?? "held";
      const q = (search.q ?? "").toLowerCase();
      const olderThan = Number(search.older_than_days ?? 0);
      const matching = rows.filter((row) => {
        if (
          !(
            status === "all" ||
            (status === "held" ? row.held_milli > 0 : row.held_milli === 0)
          )
        )
          return false;
        if (search.client_id && row.client_id !== Number(search.client_id))
          return false;
        if (q && !row.description.toLowerCase().includes(q)) return false;
        if (olderThan > 0) {
          if (row.held_milli <= 0) return false;
          const cutoff = new Date();
          cutoff.setUTCDate(cutoff.getUTCDate() - olderThan);
          if (row.entry_date >= cutoff.toISOString().slice(0, 10)) return false;
        }
        return true;
      });
      const limit = Number(search.limit ?? 50);
      const offset = Number(search.offset ?? 0);
      return HttpResponse.json({
        data: matching.slice(offset, offset + limit),
        total: matching.length,
        limit,
        offset,
      });
    }),
    http.post(`${GOODS}/receipts`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      log.push({ method: "POST", path: "receipts", search: {}, body });
      const created = holding({
        id: 50,
        client_id: Number(body.client_id),
        description: body.description,
        quantity_milli: body.quantity_milli,
        held_milli: body.quantity_milli,
        unit: body.unit ?? "",
        ticket_ref: body.ticket_ref ?? "",
        entry_date: body.entry_date,
      });
      rows.unshift(created);
      return HttpResponse.json(created, { status: 201 });
    }),
    http.post(`${GOODS}/:id/releases`, async ({ request, params }) => {
      const body = (await request.json()) as Record<string, unknown>;
      log.push({
        method: "POST",
        path: `${params.id}/releases`,
        search: {},
        body,
      });
      if (options.releaseStatus) {
        if (options.heldAfterRefusal !== undefined) {
          const row = rows.find((r) => r.id === Number(params.id))!;
          row.released_milli = row.quantity_milli - options.heldAfterRefusal;
          row.held_milli = options.heldAfterRefusal;
          row.status = row.held_milli === 0 ? "released" : "partially_released";
        }
        return HttpResponse.json(
          { detail: "Cannot release more than is still held" },
          { status: options.releaseStatus },
        );
      }
      const row = rows.find((r) => r.id === Number(params.id))!;
      const quantity = Number(body.quantity_milli);
      row.released_milli += quantity;
      row.held_milli -= quantity;
      row.status = row.held_milli === 0 ? "released" : "partially_released";
      return HttpResponse.json(row);
    }),
    http.put(`${GOODS}/:id`, async ({ request, params }) => {
      const body = (await request.json()) as Record<string, unknown>;
      log.push({ method: "PUT", path: String(params.id), search: {}, body });
      const row = rows.find((r) => r.id === Number(params.id))!;
      Object.assign(row, body);
      return HttpResponse.json(row);
    }),
    http.post(`${GOODS}/:id/archive`, ({ params }) => {
      log.push({ method: "ARCHIVE", path: String(params.id), search: {} });
      if (options.deleteStatus)
        return HttpResponse.json(
          { detail: "Holding has releases" },
          { status: options.deleteStatus },
        );
      return HttpResponse.json({ id: Number(params.id), archived: true });
    }),
  );
  return log;
}

const requests = (log: Logged[], method: string) =>
  log.filter((entry) => entry.method === method);
const lastList = (log: Logged[]) => requests(log, "GET").at(-1)!;

test("lists held goods by default with the summary strip, status badges and days held", async () => {
  const log = goodsServer();
  await coreSetup("/org/21/goods_ledger", "owner", MODULES);
  await screen.findByText("Two suitcases");
  expect(lastList(log).search).toMatchObject({
    status: "held",
    limit: "20",
    offset: "0",
  });
  // Summary strip comes from /summary, independent of the table filters.
  const customers = screen.getByRole("region", {
    name: "Customers with goods",
  });
  expect(within(customers).getByText("2")).toBeVisible();
  const open = screen.getByRole("region", { name: "Open holdings" });
  expect(within(open).getByText("3")).toBeVisible();
  // The released holding is hidden by the default "held" filter.
  expect(screen.queryByText("Old bag")).toBeNull();
  const cloth = screen.getByText("Cloth bundle");
  const clothRow = cloth.closest("tr")!;
  expect(within(clothRow).getByText("Partially released")).toBeVisible();
  expect(within(clothRow).getByText("10 kg")).toBeVisible();
  expect(within(clothRow).getByText("2.5 kg")).toBeVisible();
  expect(within(clothRow).getByText("7.5 kg")).toBeVisible();
  expect(within(clothRow).getByText("3 days")).toBeVisible();
  const suitcasesRow = screen.getByText("Two suitcases").closest("tr")!;
  expect(within(suitcasesRow).getByText("Held")).toBeVisible();
  expect(within(suitcasesRow).getByText("T-100")).toBeVisible();
  expect(within(suitcasesRow).getByText("10 days")).toBeVisible();
  expect(
    within(suitcasesRow).getByRole("link", { name: "Legal Client" }),
  ).toHaveAttribute("href", "/org/21/clients/4");
});

test("status, customer and search filters are sent to the server and fully released goods show a released badge", async () => {
  const log = goodsServer();
  const { user } = await coreSetup("/org/21/goods_ledger", "owner", MODULES);
  await screen.findByText("Two suitcases");

  await chooseOption(user, screen.getByLabelText("Status"), "Fully released");
  await screen.findByText("Old bag");
  expect(lastList(log).search.status).toBe("released");
  const oldBagRow = screen.getByText("Old bag").closest("tr")!;
  expect(within(oldBagRow).getByText("Released")).toBeVisible();
  // Nothing is left to release, and "days held" does not apply.
  expect(
    within(oldBagRow).queryByRole("button", { name: "Release Old bag" }),
  ).toBeNull();
  expect(screen.queryByText("Two suitcases")).toBeNull();

  await chooseOption(user, screen.getByLabelText("Status"), "All");
  await screen.findByText("Two suitcases");
  expect(screen.getByText("Old bag")).toBeVisible();
  expect(lastList(log).search.status).toBe("all");

  await chooseOption(user, screen.getByLabelText("Customer"), "Short Client");
  await waitFor(() => expect(lastList(log).search.client_id).toBe("4"));

  // Search is debounced and sent as `q`, and a new search starts on the first page.
  await user.type(screen.getByRole("searchbox"), "cloth");
  await waitFor(() => expect(lastList(log).search.q).toBe("cloth"));
  await waitFor(() => expect(screen.queryByText("Two suitcases")).toBeNull());
  expect(screen.getByText("Cloth bundle")).toBeVisible();
  expect(lastList(log).search.offset).toBe("0");
});

test("shows the empty state, and viewers cannot receive goods", async () => {
  goodsServer([]);
  await coreSetup("/org/21/goods_ledger", "viewer", MODULES);
  await screen.findByText("No goods held right now");
  expect(screen.queryByRole("button", { name: "Take in goods" })).toBeNull();
  expect(
    screen.getByText("Holdings will appear here when goods are received."),
  ).toBeVisible();
});

test("receiving goods sends milli quantity, the chosen customer and the optional fields", async () => {
  const log = goodsServer();
  const { user } = await coreSetup("/org/21/goods_ledger", "member", MODULES);
  await screen.findByText("Two suitcases");
  await user.click(screen.getByRole("button", { name: "Take in goods" }));
  const dialog = await screen.findByRole("dialog", { name: "Take in goods" });

  // Required fields are validated inline before anything is sent.
  await user.click(
    within(dialog).getByRole("button", { name: "Take in goods" }),
  );
  expect(
    await within(dialog).findAllByText("Choose a customer"),
  ).not.toHaveLength(0);
  expect(requests(log, "POST")).toHaveLength(0);

  await user.click(within(dialog).getByRole("combobox", { name: /Customer/ }));
  await user.click(await screen.findByRole("option", { name: /Short Client/ }));
  await user.type(within(dialog).getByLabelText(/^Description/), "Tool box");
  await user.type(within(dialog).getByLabelText(/^Quantity/), "1.5");
  await chooseOption(
    user,
    within(dialog).getByRole("combobox", { name: /^Unit/ }),
    "Box (box)",
  );
  await user.type(within(dialog).getByLabelText(/^Ticket reference/), "T-200");
  await user.click(
    within(dialog).getByRole("button", { name: "Take in goods" }),
  );
  await waitFor(() => expect(requests(log, "POST")).toHaveLength(1));
  expect(requests(log, "POST")[0]!.body).toEqual({
    client_id: 4,
    description: "Tool box",
    quantity_milli: 1500,
    unit: "box",
    entry_date: today,
    ticket_ref: "T-200",
  });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(await screen.findByText("Goods taken in.")).toBeVisible();
  // The list is refetched after the write.
  await screen.findByText("Tool box");
});

test("releasing goods: Release all, a partial quantity, and the client-side over-release guard", async () => {
  const log = goodsServer();
  const { user } = await coreSetup("/org/21/goods_ledger", "member", MODULES);
  await user.click(
    await screen.findByRole("button", { name: "Release Two suitcases" }),
  );
  let dialog = await screen.findByRole("dialog", { name: "Release goods" });
  expect(within(dialog).getByText(/Still held: 3 pcs/)).toBeVisible();

  // More than is held never leaves the browser.
  await user.type(within(dialog).getByLabelText(/^Quantity to release/), "5");
  await user.click(
    within(dialog).getByRole("button", { name: "Release goods" }),
  );
  expect(
    (await within(dialog).findAllByText("Only 3 pcs is still held.")).length,
  ).toBeGreaterThan(0);
  expect(requests(log, "POST")).toHaveLength(0);

  await user.click(within(dialog).getByRole("button", { name: "Release all" }));
  expect(within(dialog).getByLabelText(/^Quantity to release/)).toHaveValue(
    "3",
  );
  await user.type(within(dialog).getByLabelText(/^Note/), "collected by owner");
  await user.click(
    within(dialog).getByRole("button", { name: "Release goods" }),
  );
  await waitFor(() => expect(requests(log, "POST")).toHaveLength(1));
  expect(requests(log, "POST")[0]).toMatchObject({
    path: "11/releases",
    body: {
      quantity_milli: 3000,
      entry_date: today,
      note: "collected by owner",
    },
  });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  // Fully released holdings drop out of the default "held" view.
  await waitFor(() => expect(screen.queryByText("Two suitcases")).toBeNull());

  await user.click(
    screen.getByRole("button", { name: "Release Cloth bundle" }),
  );
  dialog = await screen.findByRole("dialog", { name: "Release goods" });
  await user.type(
    within(dialog).getByLabelText(/^Quantity to release/),
    "1.25",
  );
  await user.click(
    within(dialog).getByRole("button", { name: "Release goods" }),
  );
  await waitFor(() => expect(requests(log, "POST")).toHaveLength(2));
  expect(requests(log, "POST")[1]!.body).toMatchObject({
    quantity_milli: 1250,
  });
});

test("a 409 from the server on release is shown in the dialog and the dialog stays open", async () => {
  const log = goodsServer(undefined, { releaseStatus: 409 });
  const { user } = await coreSetup("/org/21/goods_ledger", "owner", MODULES);
  await user.click(
    await screen.findByRole("button", { name: "Release Two suitcases" }),
  );
  const dialog = await screen.findByRole("dialog", { name: "Release goods" });
  await user.type(within(dialog).getByLabelText(/^Quantity to release/), "2");
  await user.click(
    within(dialog).getByRole("button", { name: "Release goods" }),
  );
  expect(await within(dialog).findByText(OVER_RELEASE_MESSAGE)).toBeVisible();
  expect(screen.getByRole("dialog", { name: "Release goods" })).toBeVisible();
  // The list is refetched so the next attempt sees what is really held.
  await waitFor(() => expect(requests(log, "GET").length).toBeGreaterThan(1));
});

test("editing sends only changed fields; description and unit are locked after a release", async () => {
  const log = goodsServer();
  const { user } = await coreSetup("/org/21/goods_ledger", "member", MODULES);
  await screen.findByText("Two suitcases");

  await user.click(
    screen.getByRole("button", { name: "Actions for Two suitcases" }),
  );
  await user.click(await screen.findByRole("menuitem", { name: "Edit" }));
  let dialog = await screen.findByRole("dialog", { name: "Edit holding" });
  const description = within(dialog).getByLabelText(/^Description/);
  expect(description).toBeEnabled();
  await user.clear(description);
  await user.type(description, "Three suitcases");
  await user.click(
    within(dialog).getByRole("button", { name: "Save changes" }),
  );
  await waitFor(() => expect(requests(log, "PUT")).toHaveLength(1));
  expect(requests(log, "PUT")[0]).toMatchObject({
    path: "11",
    body: { description: "Three suitcases" },
  });
  expect(requests(log, "PUT")[0]!.body).not.toHaveProperty("unit");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  await user.click(
    screen.getByRole("button", { name: "Actions for Cloth bundle" }),
  );
  await user.click(await screen.findByRole("menuitem", { name: "Edit" }));
  dialog = await screen.findByRole("dialog", { name: "Edit holding" });
  expect(within(dialog).getByLabelText(/^Description/)).toBeDisabled();
  expect(within(dialog).getByLabelText(/^Unit/)).toBeDisabled();
  expect(
    within(dialog).getByText(/Locked because goods have already been released/),
  ).toBeVisible();
  await user.clear(within(dialog).getByLabelText(/^Ticket reference/));
  await user.type(within(dialog).getByLabelText(/^Ticket reference/), "T-999");
  await user.click(
    within(dialog).getByRole("button", { name: "Save changes" }),
  );
  await waitFor(() => expect(requests(log, "PUT")).toHaveLength(2));
  expect(requests(log, "PUT")[1]).toMatchObject({
    path: "12",
    body: { ticket_ref: "T-999" },
  });
  expect(requests(log, "PUT")[1]!.body).not.toHaveProperty("description");
});

test("managers see archive errors after confirming", async () => {
  const log = goodsServer(undefined, { deleteStatus: 409 });
  const { user } = await coreSetup("/org/21/goods_ledger", "owner", MODULES);
  await screen.findByText("Cloth bundle");
  await user.click(
    screen.getByRole("button", { name: "Actions for Cloth bundle" }),
  );
  await user.click(await screen.findByRole("menuitem", { name: "Archive" }));
  const dialog = await screen.findByRole("alertdialog");
  await user.click(
    within(dialog).getByRole("button", { name: "Archive holding" }),
  );
  expect(
    await within(dialog).findByText(/conflicts with the current record/i),
  ).toBeVisible();
  expect(requests(log, "ARCHIVE")).toEqual([
    { method: "ARCHIVE", path: "12", search: {} },
  ]);
});

test("archiving a holding succeeds and refetches", async () => {
  const log = goodsServer();
  const { user } = await coreSetup("/org/21/goods_ledger", "admin", MODULES);
  await screen.findByText("Two suitcases");
  await user.click(
    screen.getByRole("button", { name: "Actions for Two suitcases" }),
  );
  await user.click(await screen.findByRole("menuitem", { name: "Archive" }));
  await user.click(
    await screen.findByRole("button", { name: "Archive holding" }),
  );
  await waitFor(() => expect(requests(log, "ARCHIVE")).toHaveLength(1));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
});

test("the releases dialog lists releases and a manager can archive one", async () => {
  const log = goodsServer();
  const { user } = await coreSetup("/org/21/goods_ledger", "owner", MODULES);
  await screen.findByText("Cloth bundle");
  await user.click(
    screen.getByRole("button", { name: "Actions for Cloth bundle" }),
  );
  await user.click(
    await screen.findByRole("menuitem", { name: "View releases" }),
  );
  const dialog = await screen.findByRole("dialog", { name: "Releases" });
  expect(within(dialog).getByText("2.5 kg")).toBeVisible();
  expect(within(dialog).getByText("first pickup")).toBeVisible();
  await user.click(
    within(dialog).getByRole("button", { name: /^Archive release of 2.5 kg/ }),
  );
  const confirm = await screen.findByRole("alertdialog");
  expect(within(confirm).getByText(/remains included in the held balance/)).toBeVisible();
  await user.click(
    within(confirm).getByRole("button", { name: "Archive release" }),
  );
  // The OUT entry is archived without changing the holding balance.
  await waitFor(() =>
    expect(requests(log, "ARCHIVE")).toEqual([
      { method: "ARCHIVE", path: "91", search: {} },
    ]),
  );
});

test("members cannot delete and viewers are read-only", async () => {
  goodsServer();
  const member = await coreSetup("/org/21/goods_ledger", "member", MODULES);
  await screen.findByText("Cloth bundle");
  await member.user.click(
    screen.getByRole("button", { name: "Actions for Cloth bundle" }),
  );
  expect(await screen.findByRole("menuitem", { name: "Edit" })).toBeVisible();
  expect(screen.queryByRole("menuitem", { name: "Archive" })).toBeNull();
});

test("viewers see holdings and releases but no write actions", async () => {
  goodsServer();
  const { user } = await coreSetup("/org/21/goods_ledger", "viewer", MODULES);
  await screen.findByText("Cloth bundle");
  expect(screen.queryByRole("button", { name: "Take in goods" })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Release / })).toBeNull();
  await user.click(
    screen.getByRole("button", { name: "Actions for Cloth bundle" }),
  );
  expect(
    await screen.findByRole("menuitem", { name: "View releases" }),
  ).toBeVisible();
  expect(screen.queryByRole("menuitem", { name: "Edit" })).toBeNull();
  expect(screen.queryByRole("menuitem", { name: "Archive" })).toBeNull();
});

test("a failing list shows an error with retry", async () => {
  server.use(
    http.get(`${GOODS}/summary`, () =>
      HttpResponse.json({ data: [], total_open_holdings: 0 }),
    ),
    http.get(GOODS, () =>
      HttpResponse.json({ detail: "boom" }, { status: 500 }),
    ),
  );
  await coreSetup("/org/21/goods_ledger", "owner", MODULES);
  expect(
    await screen.findByRole("button", { name: /retry|try again/i }),
  ).toBeVisible();
});

test("client record Goods tab lists that customer's holdings with Take in and Release", async () => {
  const log = goodsServer();
  const { user } = await coreSetup(
    "/org/21/clients/4?tab=goods",
    "member",
    MODULES,
  );
  expect(await screen.findByText("Two suitcases")).toBeVisible();
  expect(screen.getByText("Old bag")).toBeVisible();
  expect(lastList(log).search).toMatchObject({
    client_id: "4",
    status: "all",
  });
  // The customer column is redundant on the client's own record.
  expect(screen.queryByRole("columnheader", { name: "Customer" })).toBeNull();

  await user.click(
    screen.getByRole("button", { name: "Release Two suitcases" }),
  );
  const release = await screen.findByRole("dialog", { name: "Release goods" });
  await user.click(
    within(release).getByRole("button", { name: "Release all" }),
  );
  await user.click(
    within(release).getByRole("button", { name: "Release goods" }),
  );
  await waitFor(() => expect(requests(log, "POST")).toHaveLength(1));
  expect(requests(log, "POST")[0]).toMatchObject({
    path: "11/releases",
    body: { quantity_milli: 3000 },
  });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  await user.click(
    screen.getByRole("button", { name: "Take in goods in Goods held" }),
  );
  const receive = await screen.findByRole("dialog", { name: "Take in goods" });
  // The customer is fixed to this client.
  expect(
    within(receive).getByRole("combobox", { name: /Customer/ }),
  ).toBeDisabled();
  await user.type(within(receive).getByLabelText(/^Description/), "Umbrella");
  await user.type(within(receive).getByLabelText(/^Quantity/), "2");
  await user.click(
    within(receive).getByRole("button", { name: "Take in goods" }),
  );
  await waitFor(() => expect(requests(log, "POST")).toHaveLength(2));
  expect(requests(log, "POST")[1]!.body).toMatchObject({
    client_id: 4,
    description: "Umbrella",
    quantity_milli: 2000,
  });
});

test("the Goods tab only appears when the goods_ledger module is enabled", async () => {
  await coreSetup("/org/21/clients/4", "owner", ["clients"]);
  await screen.findByRole("tab", { name: "Details" });
  expect(screen.queryByRole("tab", { name: "Goods" })).toBeNull();
});

test("the Goods tab is read-only for viewers", async () => {
  goodsServer();
  await coreSetup("/org/21/clients/4?tab=goods", "viewer", MODULES);
  await screen.findByText("Two suitcases");
  expect(
    screen.queryByRole("button", { name: "Take in goods in Goods held" }),
  ).toBeNull();
  expect(screen.queryByRole("button", { name: /^Release / })).toBeNull();
});

test("a long customer list is searched by typing, in the filter and when receiving goods", async () => {
  const log = goodsServer();
  const { user, queryClient } = await coreSetup(
    "/org/21/goods_ledger",
    "member",
    MODULES,
  );
  await screen.findByText("Two suitcases");
  const customers = Array.from({ length: 500 }, (_, index) => ({
    ...coreClient,
    id: 1000 + index,
    name: `Customer ${String(index + 1).padStart(4, "0")}`,
    meta_json: {},
  }));
  server.use(
    http.get(`${base}/organizations/:id/clients`, () =>
      HttpResponse.json(customers),
    ),
    http.get(`${base}/organizations/:id/clients/search`, ({ request }) => {
      const params = new URL(request.url).searchParams;
      const q = (params.get("q") ?? "").toLowerCase();
      const id = params.get("id");
      const matches = customers.filter((customer) => (!id || String(customer.id) === id) && customer.name.toLowerCase().includes(q));
      return HttpResponse.json({ data: matches.slice(0, 50), total: matches.length, limit: 50, offset: 0 });
    }),
  );
  await queryClient.invalidateQueries();

  const filter = screen.getByLabelText("Customer");
  await waitFor(async () => {
    await user.click(filter);
    expect(await screen.findAllByRole("option")).toHaveLength(50);
    await user.keyboard("{Escape}");
  });
  await searchAndChoose(user, filter, "0431", "Customer 0431");
  await waitFor(() => expect(lastList(log).search.client_id).toBe("1430"));
  expect(shownOption(screen.getByLabelText("Customer"))).toBe("Customer 0431");

  await user.click(screen.getByRole("button", { name: "Take in goods" }));
  const dialog = await screen.findByRole("dialog", { name: "Take in goods" });
  const customer = within(dialog).getByRole("combobox", { name: /Customer/ });
  await user.click(customer);
  await user.type(customer, "0500");
  const option = await screen.findByRole("option", { name: /Customer 0500/ });
  await user.click(option);
  await user.type(within(dialog).getByLabelText(/^Description/), "Parcel");
  await user.type(within(dialog).getByLabelText(/^Quantity/), "1");
  await user.click(
    within(dialog).getByRole("button", { name: "Take in goods" }),
  );
  await waitFor(() => expect(requests(log, "POST")).toHaveLength(1));
  expect(requests(log, "POST")[0]!.body).toMatchObject({ client_id: 1499 });
});

test("after a refused release the dialog re-reads what is held and limits the quantity to it", async () => {
  const log = goodsServer(undefined, {
    releaseStatus: 409,
    heldAfterRefusal: 1000,
  });
  const { user } = await coreSetup("/org/21/goods_ledger", "owner", MODULES);
  await user.click(
    await screen.findByRole("button", { name: "Release Two suitcases" }),
  );
  const dialog = await screen.findByRole("dialog", { name: "Release goods" });
  expect(within(dialog).getByText("Up to 3 pcs.")).toBeVisible();
  await user.type(within(dialog).getByLabelText(/^Quantity to release/), "2");
  await user.click(
    within(dialog).getByRole("button", { name: "Release goods" }),
  );
  expect(
    await within(dialog).findByText(/Only 1 pcs is still held now/),
  ).toBeVisible();
  // The hint, the description and the limit all use the current quantity.
  expect(within(dialog).getByText("Up to 1 pcs.")).toBeVisible();
  expect(within(dialog).getByText(/Still held: 1 pcs/)).toBeVisible();
  await user.click(within(dialog).getByRole("button", { name: "Release all" }));
  expect(within(dialog).getByLabelText(/^Quantity to release/)).toHaveValue(
    "1",
  );
  await user.click(
    within(dialog).getByRole("button", { name: "Release goods" }),
  );
  await waitFor(() => expect(requests(log, "POST")).toHaveLength(2));
  expect(requests(log, "POST")[1]!.body).toMatchObject({ quantity_milli: 1000 });
});

test("Release all sits on the quantity input's row, not under it", async () => {
  goodsServer();
  const { user } = await coreSetup("/org/21/goods_ledger", "owner", MODULES);
  await user.click(
    await screen.findByRole("button", { name: "Release Two suitcases" }),
  );
  const dialog = await screen.findByRole("dialog", { name: "Release goods" });
  const input = within(dialog).getByLabelText(/^Quantity to release/);
  const row = input.closest(".flex")!;
  expect(
    within(row as HTMLElement).getByRole("button", { name: "Release all" }),
  ).toBeVisible();
  // The hint is below the row, outside it.
  expect(within(row as HTMLElement).queryByText("Up to 3 pcs.")).toBeNull();
});

test("the customer name opens the statement when customer accounts is on, else the client record", async () => {
  goodsServer();
  await coreSetup("/org/21/goods_ledger", "owner", [
    ...MODULES,
    "customer_accounts",
  ]);
  const row = (await screen.findByText("Two suitcases")).closest("tr")!;
  expect(
    within(row).getByRole("link", { name: "Legal Client" }),
  ).toHaveAttribute("href", "/org/21/customer_accounts/4");
});

test("a held-over-30-days filter keeps only loaded rows that are old enough and is labelled as this page", async () => {
  goodsServer([
    suitcases,
    holding({ id: 14, description: "Dusty trunk", entry_date: daysAgo(45) }),
  ]);
  const { user } = await coreSetup("/org/21/goods_ledger", "owner", MODULES);
  await screen.findByText("Two suitcases");
  expect(screen.getByText("Dusty trunk")).toBeVisible();
  const toggle = screen.getByRole("button", {
    name: "Held over 30 days",
  });
  expect(toggle).toHaveAttribute("aria-pressed", "false");
  await user.click(toggle);
  await waitFor(() => expect(screen.queryByText("Two suitcases")).toBeNull());
  expect(screen.getByText("Dusty trunk")).toBeVisible();
  expect(toggle).toHaveAttribute("aria-pressed", "true");
  await user.click(toggle);
  expect(await screen.findByText("Two suitcases")).toBeVisible();
});

test("the unit is a searchable dropdown that can create a unit, and Edit explains why it is locked", async () => {
  const log = goodsServer();
  const { user } = await coreSetup("/org/21/goods_ledger", "member", MODULES);
  await user.click(await screen.findByRole("button", { name: "Take in goods" }));
  const dialog = await screen.findByRole("dialog", { name: "Take in goods" });
  const unit = within(dialog).getByRole("combobox", { name: /^Unit/ });
  await user.click(unit);
  await user.type(unit, "Crate");
  await user.click(await screen.findByRole("option", { name: /Create/ }));
  expect(shownOption(unit)).toBe("Crate");
  await user.click(within(dialog).getByRole("combobox", { name: /Customer/ }));
  await user.click(await screen.findByRole("option", { name: /Short Client/ }));
  await user.type(within(dialog).getByLabelText(/^Description/), "Fruit");
  await user.type(within(dialog).getByLabelText(/^Quantity/), "4");
  await user.click(
    within(dialog).getByRole("button", { name: "Take in goods" }),
  );
  await waitFor(() => expect(requests(log, "POST")).toHaveLength(1));
  expect(requests(log, "POST")[0]!.body).toMatchObject({ unit: "Crate" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  await user.click(
    screen.getByRole("button", { name: "Actions for Cloth bundle" }),
  );
  await user.click(await screen.findByRole("menuitem", { name: "Edit" }));
  const edit = await screen.findByRole("dialog", { name: "Edit holding" });
  const locked = within(edit).getByRole("combobox", { name: /^Unit/ });
  expect(locked).toBeDisabled();
  expect(locked).toHaveAccessibleDescription(/cannot change once goods have been released/);
});
