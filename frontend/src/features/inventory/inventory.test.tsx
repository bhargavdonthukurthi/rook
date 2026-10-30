import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import type { Role } from "../../api/contracts";
import { chooseOption } from "../../test/select";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const modules = ["dashboard", "clients", "invoices", "price_book", "inventory"];
const item = (id: number, over: Record<string, unknown> = {}) => ({
  id,
  name: `Item ${id}`,
  sku: `SKU-${id}`,
  barcode: null,
  unit: "kg",
  category: "Produce",
  price_minor: 1500,
  cost_price_minor: 1000,
  tax_rate: null,
  track_stock: true,
  reorder_level_milli: 5000,
  archived_at: null,
  stock_on_hand_milli: 12500,
  meta_json: {},
  ...over,
});
const rice = item(1, { name: "Rice", stock_on_hand_milli: 12500 });
const lentils = item(2, { name: "Lentils", stock_on_hand_milli: 4000 });
const sugar = item(3, {
  name: "Sugar",
  stock_on_hand_milli: -250,
  reorder_level_milli: null,
});
const summary = {
  tracked_items: 3,
  low_stock_count: 1,
  negative_count: 1,
  stock_value_minor: 123456,
};
const movement = (id: number, over: Record<string, unknown> = {}) => ({
  id,
  item_id: 1,
  item_name: "Rice",
  quantity_milli: 5000,
  reason: "purchase",
  reference_type: null,
  reference_id: null,
  unit_cost_minor: null,
  note: null,
  movement_date: "2026-10-05",
  created_by_user_id: 7,
  created_at: "2026-10-05T10:00:00Z",
  ...over,
});
const paged = (data: unknown[], total = data.length, offset = 0) => ({
  data,
  total,
  limit: 20,
  offset,
});

async function openStock(role: Role = "owner", rows = [rice, lentils, sugar]) {
  const requests: URL[] = [];
  const setup = await coreSetup("/org/21/inventory", role, modules);
  server.use(
    http.get(`${base}/organizations/21/stock/summary`, () =>
      HttpResponse.json(summary),
    ),
    http.get(`${base}/organizations/21/items/categories`, () =>
      HttpResponse.json(["Dairy", "Produce"]),
    ),
    http.get(`${base}/organizations/21/items`, ({ request }) => {
      const url = new URL(request.url);
      requests.push(url);
      return HttpResponse.json(paged(rows, rows.length));
    }),
  );
  await setup.queryClient.invalidateQueries();
  return { ...setup, requests };
}

test("stock list shows the summary, tracked items with status badges, quantities and value", async () => {
  await openStock();
  expect(await screen.findByRole("link", { name: "Rice" })).toBeVisible();
  const tile = (name: string) => screen.getByRole("region", { name: name });
  await waitFor(() => expect(tile("Tracked items")).toHaveTextContent("3"));
  expect(tile("Low stock")).toHaveTextContent("1");
  expect(tile("Negative stock")).toHaveTextContent("1");
  expect(tile("Stock value")).toHaveTextContent(/123\.456/);
  const rows = screen.getAllByRole("row");
  const rice = rows.find((row) => within(row).queryByText("Rice"))!;
  expect(within(rice).getByText("12.5")).toBeVisible();
  expect(within(rice).getByText("In stock")).toBeVisible();
  // 12.5 kg x KWD 1.000 cost.
  expect(rice).toHaveTextContent(/12\.500/);
  const lentilRow = rows.find((row) => within(row).queryByText("Lentils"))!;
  expect(within(lentilRow).getByText("Low stock")).toBeVisible();
  const sugarRow = rows.find((row) => within(row).queryByText("Sugar"))!;
  expect(within(sugarRow).getByText("Negative stock")).toBeVisible();
  expect(within(sugarRow).getByText("-0.25")).toBeVisible();
});

test("the stock list asks the server for tracked items and passes filters, search and paging", async () => {
  const { user, requests } = await openStock();
  await screen.findByRole("link", { name: "Rice" });
  const last = () => requests[requests.length - 1]!.searchParams;
  expect(last().get("track_stock")).toBe("true");
  expect(last().get("limit")).toBe("20");
  expect(last().get("offset")).toBe("0");
  expect(last().has("stock")).toBe(false);
  await chooseOption(user, screen.getByLabelText("Stock level"), "Low stock");
  await waitFor(() => expect(last().get("stock")).toBe("low"));
  await chooseOption(user, screen.getByLabelText("Category"), "Dairy");
  await waitFor(() => expect(last().get("category")).toBe("Dairy"));
  expect(last().get("stock")).toBe("low");
  await chooseOption(user, screen.getByLabelText("Stock level"), "Negative stock");
  await waitFor(() => expect(last().get("stock")).toBe("negative"));
  await user.type(
    screen.getByRole("searchbox", { name: "Search Stock" }),
    "ri",
  );
  await waitFor(() => expect(last().get("q")).toBe("ri"));
  await user.click(screen.getByRole("button", { name: "Reset filters" }));
  await waitFor(() => expect(last().has("stock")).toBe(false));
  expect(last().has("category")).toBe(false);
  expect(last().has("q")).toBe(false);
});

test("stock list pages on the server", async () => {
  const requests: URL[] = [];
  const { user } = await coreSetup("/org/21/inventory", "owner", modules);
  server.use(
    http.get(`${base}/organizations/21/stock/summary`, () =>
      HttpResponse.json(summary),
    ),
    http.get(`${base}/organizations/21/items/categories`, () =>
      HttpResponse.json([]),
    ),
    http.get(`${base}/organizations/21/items`, ({ request }) => {
      const url = new URL(request.url);
      requests.push(url);
      const offset = Number(url.searchParams.get("offset"));
      return HttpResponse.json(
        paged([offset === 0 ? rice : lentils], 45, offset),
      );
    }),
  );
  expect(await screen.findByText("1–1 of 45")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Next page" }));
  expect(await screen.findByRole("link", { name: "Lentils" })).toBeVisible();
  expect(requests[requests.length - 1]!.searchParams.get("offset")).toBe("20");
});

test("an organization without stock-tracked items explains how to track stock", async () => {
  await openStock("owner", []);
  expect(await screen.findByText("No stock-tracked items yet")).toBeVisible();
  expect(screen.getByText(/Turn on Track stock for an item/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Open price book" })).toHaveAttribute(
    "href",
    "/org/21/price_book",
  );
});

test("viewers can read stock but cannot adjust it", async () => {
  await openStock("viewer");
  await screen.findByRole("link", { name: "Rice" });
  expect(screen.queryByRole("button", { name: /^Adjust stock/ })).toBeNull();
  expect(
    screen.getByRole("link", { name: "View movements Rice" }),
  ).toHaveAttribute("href", "/org/21/inventory/1");
});

test("adjusting stock validates the quantity, previews the result and posts a signed milli quantity", async () => {
  let body: Record<string, unknown> | undefined;
  const { user, requests } = await openStock();
  server.use(
    http.post(
      `${base}/organizations/21/stock-movements`,
      async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(movement(9, { quantity_milli: -2500 }), {
          status: 201,
        });
      },
    ),
  );
  await user.click(
    await screen.findByRole("button", { name: "Adjust stock Rice" }),
  );
  const dialog = await screen.findByRole("dialog", { name: "Adjust stock" });
  // An empty quantity is rejected before anything is sent.
  await user.click(
    within(dialog).getByRole("button", { name: "Record movement" }),
  );
  expect(
    await within(dialog).findByText("Enter a quantity greater than zero."),
  ).toBeVisible();
  expect(body).toBeUndefined();
  await chooseOption(user, within(dialog).getByLabelText(/^Change/), "Remove stock");
  await user.type(within(dialog).getByLabelText(/^Quantity/), "2.5");
  expect(
    within(dialog).getByText("On hand after this change: 10 kg"),
  ).toBeVisible();
  // Unit cost belongs to purchases only.
  expect(within(dialog).queryByLabelText(/^Unit cost/)).toBeNull();
  await user.type(within(dialog).getByLabelText(/^Note/), "  Spoiled  ");
  const before = requests.length;
  await user.click(
    within(dialog).getByRole("button", { name: "Record movement" }),
  );
  await waitFor(() => expect(body).toBeDefined());
  expect(body).toEqual({
    item_id: 1,
    quantity_milli: -2500,
    reason: "adjustment",
    note: "Spoiled",
    movement_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
  });
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "Adjust stock" })).toBeNull(),
  );
  // The items list is refetched so the new on-hand quantity shows.
  await waitFor(() => expect(requests.length).toBeGreaterThan(before));
});

test("a purchase can carry a unit cost and warns when stock would go negative", async () => {
  let body: Record<string, unknown> | undefined;
  const { user } = await openStock();
  server.use(
    http.post(
      `${base}/organizations/21/stock-movements`,
      async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(movement(10), { status: 201 });
      },
    ),
  );
  await user.click(
    await screen.findByRole("button", { name: "Adjust stock Lentils" }),
  );
  const dialog = await screen.findByRole("dialog", { name: "Adjust stock" });
  await chooseOption(
    user,
    within(dialog).getByLabelText(/^Reason/),
    "Purchase",
  );
  await user.type(within(dialog).getByLabelText(/^Quantity/), "1.25");
  await user.type(within(dialog).getByLabelText(/^Unit cost/), "1.5");
  expect(
    within(dialog).getByText("On hand after this change: 5.25 kg"),
  ).toBeVisible();
  await user.click(
    within(dialog).getByRole("button", { name: "Record movement" }),
  );
  await waitFor(() => expect(body).toBeDefined());
  // KWD has three decimals, so 1.5 is 1500 minor units.
  expect(body).toMatchObject({
    item_id: 2,
    quantity_milli: 1250,
    reason: "purchase",
    unit_cost_minor: 1500,
  });
  expect(body).not.toHaveProperty("note");
});

test("removing more than is on hand is allowed and shows a negative stock warning", async () => {
  const { user } = await openStock();
  await user.click(
    await screen.findByRole("button", { name: "Adjust stock Lentils" }),
  );
  const dialog = await screen.findByRole("dialog", { name: "Adjust stock" });
  await chooseOption(user, within(dialog).getByLabelText(/^Change/), "Remove stock");
  await user.type(within(dialog).getByLabelText(/^Quantity/), "6");
  expect(
    within(dialog).getByText(/On hand after this change: -2 kg/),
  ).toBeVisible();
  expect(within(dialog).getByText(/negative stock/)).toBeVisible();
});

test("a server rejection keeps the dialog open and maps field errors", async () => {
  const { user } = await openStock();
  server.use(
    http.post(`${base}/organizations/21/stock-movements`, () =>
      HttpResponse.json(
        {
          detail: [
            {
              type: "value_error",
              loc: ["body", "quantity_milli"],
              msg: "bad",
            },
          ],
        },
        { status: 422 },
      ),
    ),
  );
  await user.click(
    await screen.findByRole("button", { name: "Adjust stock Rice" }),
  );
  const dialog = await screen.findByRole("dialog", { name: "Adjust stock" });
  await user.type(within(dialog).getByLabelText(/^Quantity/), "3");
  await user.click(
    within(dialog).getByRole("button", { name: "Record movement" }),
  );
  expect(await within(dialog).findByText("Check this value.")).toBeVisible();
  expect(screen.getByRole("dialog", { name: "Adjust stock" })).toBeVisible();
});

async function openItem(
  role: Role = "owner",
  over: Record<string, unknown> = {},
) {
  const requests: URL[] = [];
  const setup = await coreSetup("/org/21/inventory/1", role, modules);
  server.use(
    http.get(`${base}/organizations/21/items/1`, () =>
      HttpResponse.json({ ...rice, ...over }),
    ),
    http.get(`${base}/organizations/21/stock-movements`, ({ request }) => {
      const url = new URL(request.url);
      requests.push(url);
      return HttpResponse.json(
        paged(
          [
            movement(3, {
              quantity_milli: -1000,
              reason: "sale",
              reference_type: "sale",
              reference_id: 12,
              note: "Walk-in",
              movement_date: "2026-10-07",
            }),
            movement(2, { quantity_milli: 5000, note: "Weekly order" }),
            movement(1, {
              quantity_milli: 8500,
              reason: "opening",
              movement_date: "2026-10-01",
            }),
          ],
          3,
        ),
      );
    }),
  );
  await setup.queryClient.invalidateQueries();
  return { ...setup, requests };
}

test("item stock page shows highlights and the movement history with signed quantities and references", async () => {
  await openItem();
  expect(await screen.findByRole("heading", { name: "Rice" })).toBeVisible();
  const highlights = screen.getByRole("region", { name: "Rice summary" });
  expect(within(highlights).getByText("12.5 kg")).toBeVisible();
  expect(within(highlights).getByText("5 kg")).toBeVisible();
  expect(within(highlights).getByText("In stock")).toBeVisible();
  const table = await screen.findByRole("table", { name: "Stock movements" });
  const rows = within(table).getAllByRole("row");
  const sale = rows.find((row) => within(row).queryByText("Sale 12"))!;
  expect(within(sale).getByText("-1")).toBeVisible();
  expect(within(sale).getByText("Walk-in")).toBeVisible();
  expect(within(sale).getByText("Sale")).toBeVisible();
  const purchase = rows.find((row) => within(row).queryByText("Weekly order"))!;
  expect(within(purchase).getByText("+5")).toBeVisible();
  const crumbs = screen.getByRole("navigation", { name: "Breadcrumb" });
  expect(
    within(crumbs).getByRole("link", { name: "Inventory" }),
  ).toHaveAttribute("href", "/org/21/inventory");
});

test("movement filters go to the server and the item id is always sent", async () => {
  const { user, requests } = await openItem();
  await screen.findByRole("table", { name: "Stock movements" });
  const last = () => requests[requests.length - 1]!.searchParams;
  expect(last().get("item_id")).toBe("1");
  expect(last().get("limit")).toBe("20");
  await chooseOption(user, screen.getByLabelText("Reason"), "Sale");
  await waitFor(() => expect(last().get("reason")).toBe("sale"));
  fireEvent.change(screen.getByLabelText("From"), {
    target: { value: "2026-10-01" },
  });
  await waitFor(() => expect(last().get("date_from")).toBe("2026-10-01"));
  fireEvent.change(screen.getByLabelText("To"), {
    target: { value: "2026-10-31" },
  });
  await waitFor(() => expect(last().get("date_to")).toBe("2026-10-31"));
  expect(last().get("reason")).toBe("sale");
  expect(last().get("item_id")).toBe("1");
});

test("an item can be adjusted from its own page", async () => {
  const { user } = await openItem();
  await user.click(await screen.findByRole("button", { name: "Adjust stock" }));
  expect(
    await screen.findByRole("dialog", { name: "Adjust stock" }),
  ).toBeVisible();
});

test("viewers see no adjust button on the item page", async () => {
  await openItem("viewer");
  await screen.findByRole("heading", { name: "Rice" });
  expect(screen.queryByRole("button", { name: "Adjust stock" })).toBeNull();
});

test("an item that is not stock-tracked cannot be adjusted", async () => {
  await openItem("owner", { track_stock: false, stock_on_hand_milli: null });
  expect(await screen.findByText("Not tracked")).toBeVisible();
  expect(screen.getByRole("button", { name: "Adjust stock" })).toBeDisabled();
});

test("a missing item shows an error with a way back", async () => {
  await coreSetup("/org/21/inventory/99", "owner", modules);
  server.use(
    http.get(`${base}/organizations/21/items/99`, () =>
      HttpResponse.json({ detail: "not found" }, { status: 404 }),
    ),
  );
  expect(await screen.findByText("Could not load item")).toBeVisible();
  expect(screen.getByRole("link", { name: "Back to Inventory" })).toBeVisible();
});
