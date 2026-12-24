import { beforeAll, afterAll, afterEach, beforeEach, expect, test } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import {
  bag,
  registerItemList,
  rice,
  type ItemRow,
} from "../../test/item-fixtures";
import { priceListWorld, registerPriceLists } from "../../test/price-list-fixtures";
import { formatMoney } from "../../domain/money";
import { chooseOption } from "../../test/select";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
// The page also reads the price list count (summary strip) and the stock summary; a shop with no lists by default.
beforeEach(() => {
  registerPriceLists(priceListWorld());
  server.use(
    http.get(`${base}/organizations/:id/stock/summary`, () =>
      HttpResponse.json({
        tracked_items: 1,
        low_stock_count: 2,
        negative_count: 0,
        stock_value_minor: 0,
      }),
    ),
  );
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const modules = ["clients", "price_book"];
const money = (minor: number) => formatMoney(minor, "KWD").replace(/\s/g, " ");

test("lists items with price, tax, stock flag and on-hand; managers see cost", async () => {
  registerItemList([rice, bag]);
  await coreSetup("/org/21/price_book", "owner", [...modules, "inventory"]);
  const row = (await screen.findByText(rice.name)).closest("tr")!;
  expect(row).toHaveTextContent("RICE-5 · 8901234567890");
  expect(row).toHaveTextContent("Groceries");
  expect(row).toHaveTextContent(money(12500));
  expect(row).toHaveTextContent(money(9800));
  expect(row).toHaveTextContent("5%");
  expect(row).toHaveTextContent("12.5 bag");
  expect(row).not.toHaveTextContent("Not tracked");
  const other = screen.getByText(bag.name).closest("tr")!;
  // Untracked and unset values show a dash, never a fabricated figure.
  expect(other).toHaveTextContent("Not tracked");
  expect(within(other).getAllByText("Not set").length).toBeGreaterThan(0);
  expect(screen.getByRole("columnheader", { name: "Cost" })).toBeVisible();
});

test("members edit and see cost (the server sends it to them) but get no archive actions; viewers get no write actions", async () => {
  registerItemList([rice]);
  await coreSetup("/org/21/price_book", "member", modules);
  await screen.findByText(rice.name);
  expect(screen.getByRole("columnheader", { name: "Cost" })).toBeVisible();
  expect(
    screen.getByRole("button", { name: `Edit ${rice.name}` }),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "Add item" })).toBeVisible();
  expect(
    screen.queryByRole("button", { name: `Actions for ${rice.name}` }),
  ).toBeNull();
});

test("viewers see the list without Add, Import or row actions", async () => {
  registerItemList([rice]);
  await coreSetup("/org/21/price_book", "viewer", modules);
  await screen.findByText(rice.name);
  expect(screen.queryByRole("button", { name: "Add item" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Import" })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Edit / })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Actions for / })).toBeNull();
});

test("server paging sends limit and offset and reads the total from the envelope", async () => {
  const many: ItemRow[] = Array.from({ length: 45 }, (_, index) => ({
    ...bag,
    id: 100 + index,
    name: `Item ${String(index).padStart(2, "0")}`,
  }));
  const requests = registerItemList(many);
  const { user } = await coreSetup("/org/21/price_book", "owner", modules);
  await screen.findByText("Item 00");
  expect(screen.getByText("1–20 of 45")).toBeVisible();
  // The summary strip asks for one item to read the total; the table's own requests are the others.
  const tableRequests = () => requests.filter((query) => query.get("limit") !== "1");
  expect(tableRequests().at(-1)?.get("limit")).toBe("20");
  expect(tableRequests().at(-1)?.get("offset")).toBe("0");
  await user.click(screen.getByRole("button", { name: "Next page" }));
  await screen.findByText("Item 20");
  expect(tableRequests().at(-1)?.get("offset")).toBe("20");
  expect(screen.getByText("21–40 of 45")).toBeVisible();
});

test("search, category and archived filters go to the server; filtered-empty offers Clear filters", async () => {
  const archivedBag = {
    ...bag,
    id: 3,
    name: "Old bag",
    archived_at: "2026-09-01T00:00:00Z",
  };
  const requests = registerItemList([rice, bag, archivedBag]);
  const { user } = await coreSetup("/org/21/price_book", "owner", modules);
  await screen.findByText(rice.name);

  await user.type(
    screen.getByRole("searchbox", { name: "Search Items" }),
    "rice",
  );
  await waitFor(() => expect(requests.at(-1)?.get("q")).toBe("rice"));
  await waitFor(() => expect(screen.queryByText(bag.name)).toBeNull());

  await user.click(screen.getByRole("button", { name: "Filters" }));
  await chooseOption(user, screen.getByLabelText("Category"), "Supplies");
  await user.click(screen.getByRole("button", { name: "Done" }));
  await waitFor(() =>
    expect(requests.at(-1)?.get("category")).toBe("Supplies"),
  );
  // "rice" within Supplies is nothing: the filtered empty state, not the first-use one.
  await screen.findByText("No matching results");
  await user.click(screen.getByRole("button", { name: "Clear filters" }));
  await screen.findByText(rice.name);
  expect(requests.at(-1)?.get("category")).toBeNull();

  await user.click(screen.getByRole("button", { name: "Filters" }));
  await user.click(screen.getByText("Advanced"));
  await chooseOption(user, screen.getByLabelText("Show"), "Archived items");
  await user.click(screen.getByRole("button", { name: "Done" }));
  await screen.findByText("Old bag");
  expect(requests.at(-1)?.get("archived")).toBe("true");
  expect(
    screen.getByRole("button", { name: "Actions for Old bag" }),
  ).toBeVisible();
});

test("empty price book shows the first-use state with Add and Import", async () => {
  registerItemList([]);
  await coreSetup("/org/21/price_book", "owner", modules);
  expect(await screen.findByText("No items yet")).toBeVisible();
  expect(
    screen.getAllByRole("button", { name: "Add item" }).length,
  ).toBeGreaterThan(0);
});

test("list failure shows the error state with retry", async () => {
  server.use(
    http.get(`${base}/organizations/:id/items/categories`, () =>
      HttpResponse.json([]),
    ),
    http.get(`${base}/organizations/:id/items`, () =>
      HttpResponse.json({ detail: "boom" }, { status: 503 }),
    ),
  );
  await coreSetup("/org/21/price_book", "owner", modules);
  expect(await screen.findByText("Could not load Items")).toBeVisible();
  expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();
});

test("archive requires confirmation and deleting archived stock history is refused", async () => {
  const calls: string[] = [];
  registerItemList([rice]);
  server.use(
    http.post(`${base}/organizations/21/items/1/archive`, () => {
      calls.push("archive");
      registerItemList([{ ...rice, archived_at: "2026-10-02T00:00:00Z" }]);
      return HttpResponse.json({
        ...rice,
        archived_at: "2026-10-02T00:00:00Z",
      });
    }),
    http.delete(`${base}/organizations/21/items/1`, () => {
      calls.push("delete");
      return HttpResponse.json(
        { detail: "has stock movements" },
        { status: 409 },
      );
    }),
  );
  const { user } = await coreSetup("/org/21/price_book", "owner", modules);
  await screen.findByText(rice.name);
  await user.click(
    screen.getByRole("button", { name: `Actions for ${rice.name}` }),
  );
  await user.click(screen.getByRole("menuitem", { name: "Archive" }));
  await user.click(await screen.findByRole("button", { name: "Confirm archive" }));
  await waitFor(() => expect(calls).toEqual(["archive"]));
  await user.click(screen.getByLabelText("Show"));
  await user.click(await screen.findByRole("option", { name: "Archived items" }));
  await screen.findByText(rice.name);

  await user.click(
    screen.getByRole("button", { name: `Actions for ${rice.name}` }),
  );
  await user.click(screen.getByRole("menuitem", { name: "Delete" }));
  await user.click(
    await screen.findByRole("button", { name: "Confirm deletion" }),
  );
  expect(await screen.findByText(/has stock history/)).toBeVisible();
  expect(calls).toEqual(["archive", "delete"]);
});

test("add item validates required fields, then posts minor-unit money and trimmed fields", async () => {
  registerItemList([rice]);
  let body: Record<string, unknown> | undefined;
  server.use(
    http.post(`${base}/organizations/21/items`, async ({ request }) => {
      body = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ ...bag, id: 9, ...body });
    }),
  );
  const { user } = await coreSetup("/org/21/price_book", "owner", modules);
  await screen.findByText(rice.name);
  await user.click(screen.getByRole("button", { name: "Add item" }));
  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: "Save item" }));
  expect(await within(dialog).findAllByText("Enter a name")).not.toHaveLength(
    0,
  );
  expect(within(dialog).getAllByText("Enter a price").length).toBeGreaterThan(
    0,
  );
  expect(body).toBeUndefined();

  await user.type(within(dialog).getByLabelText(/^Name/), "  Nails 2 in  ");
  await user.type(within(dialog).getByLabelText(/^SKU/), "NAIL-2");
  await user.type(within(dialog).getByLabelText(/^Price/), "1.5");
  await user.type(within(dialog).getByLabelText(/^Cost price/), "0.9");
  await user.type(within(dialog).getByLabelText(/^Tax rate/), "5");
  // "Hardware" is one of the starter categories, so it is picked rather than created.
  await chooseOption(
    user,
    within(dialog).getByLabelText(/^Category/),
    "Hardware",
  );
  await user.click(
    within(dialog).getByRole("checkbox", { name: "Track stock" }),
  );
  await user.type(within(dialog).getByLabelText(/^Reorder level/), "2.5");
  await user.click(within(dialog).getByRole("button", { name: "Save item" }));
  await waitFor(() => expect(body).toBeDefined());
  expect(body).toMatchObject({
    name: "Nails 2 in",
    sku: "NAIL-2",
    barcode: null,
    unit: "each",
    category: "Hardware",
    // KWD has three decimals: typed 1.5 is 1500 minor units, never a float.
    price_minor: 1500,
    cost_price_minor: 900,
    tax_rate: 5,
    track_stock: true,
    reorder_level_milli: 2500,
    meta_json: {},
  });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("editing keeps unknown metadata and a duplicate SKU (409) is shown on the SKU field", async () => {
  registerItemList([rice, { ...bag, id: 7, name: "Other", sku: "TAKEN-1" }]);
  let body: Record<string, unknown> | undefined;
  server.use(
    http.put(`${base}/organizations/21/items/1`, async ({ request }) => {
      body = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json(
        { detail: "SKU 'TAKEN-1' is already used by another item" },
        { status: 409 },
      );
    }),
  );
  const { user } = await coreSetup("/org/21/price_book", "owner", modules);
  await user.click(
    await screen.findByRole("button", { name: `Edit ${rice.name}` }),
  );
  const dialog = await screen.findByRole("dialog");
  const sku = within(dialog).getByLabelText(/^SKU/);
  await user.clear(sku);
  await user.type(sku, "TAKEN-1");
  await user.click(within(dialog).getByRole("button", { name: "Save item" }));
  expect(
    await within(dialog).findByText("Another item already uses this SKU"),
  ).toBeVisible();
  expect(sku).toHaveAttribute("aria-invalid", "true");
  expect(
    within(dialog).queryByText(/another item already uses this barcode/i),
  ).toBeNull();
  expect(body).toMatchObject({ meta_json: { keep: 1 }, price_minor: 12500 });
  // The dialog stays open so the SKU can be corrected.
  expect(screen.getByRole("dialog")).toBeVisible();
});

test("a duplicate barcode is flagged on the barcode field", async () => {
  registerItemList([
    rice,
    { ...bag, id: 7, name: "Other", barcode: "5550001" },
  ]);
  server.use(
    http.put(`${base}/organizations/21/items/1`, () =>
      HttpResponse.json({ detail: "Barcode already used" }, { status: 409 }),
    ),
  );
  const { user } = await coreSetup("/org/21/price_book", "owner", modules);
  await user.click(
    await screen.findByRole("button", { name: `Edit ${rice.name}` }),
  );
  const dialog = await screen.findByRole("dialog");
  const barcode = within(dialog).getByLabelText(/^Barcode/);
  await user.clear(barcode);
  await user.type(barcode, "5550001");
  await user.click(within(dialog).getByRole("button", { name: "Save item" }));
  expect(
    await within(dialog).findByText("Another item already uses this barcode"),
  ).toBeVisible();
});

test("a server 422 is mapped to the field it names", async () => {
  registerItemList([rice]);
  server.use(
    http.put(`${base}/organizations/21/items/1`, () =>
      HttpResponse.json(
        { detail: [{ loc: ["body", "name"], type: "string_too_long" }] },
        { status: 422 },
      ),
    ),
  );
  const { user } = await coreSetup("/org/21/price_book", "owner", modules);
  await user.click(
    await screen.findByRole("button", { name: `Edit ${rice.name}` }),
  );
  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: "Save item" }));
  expect(
    await within(dialog).findAllByText("Enter a shorter value."),
  ).not.toHaveLength(0);
});
