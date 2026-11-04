import { beforeAll, afterAll, afterEach, beforeEach, expect, test } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import { bag, registerItemList, rice } from "../../test/item-fixtures";
import {
  priceListWorld,
  registerPriceLists,
  staff,
  wholesale,
} from "../../test/price-list-fixtures";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
beforeEach(() => {
  registerPriceLists(priceListWorld());
  server.use(
    http.get(`${base}/organizations/:id/stock/summary`, () =>
      HttpResponse.json({
        tracked_items: 0,
        low_stock_count: 0,
        negative_count: 0,
        stock_value_minor: 0,
      }),
    ),
  );
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const modules = ["clients", "price_book"];
const withStock = [...modules, "inventory"];

type Captured = {
  item?: Record<string, unknown>;
  items: number;
  movements: Record<string, unknown>[];
};
/** Item create and stock-movement doubles; `refuseStock` makes the movement fail. */
function capture(options: { refuseStock?: boolean } = {}): Captured {
  const captured: Captured = { items: 0, movements: [] };
  server.use(
    http.post(`${base}/organizations/21/items`, async ({ request }) => {
      captured.items += 1;
      captured.item = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ ...bag, id: 9, ...captured.item });
    }),
    http.post(`${base}/organizations/21/stock-movements`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      captured.movements.push(body);
      if (options.refuseStock)
        return HttpResponse.json({ detail: "boom" }, { status: 503 });
      return HttpResponse.json({
        id: 1,
        item_name: "New",
        reference_type: null,
        reference_id: null,
        unit_cost_minor: null,
        note: null,
        movement_date: "2026-10-30",
        created_by_user_id: 7,
        created_at: "2026-10-30T00:00:00Z",
        ...body,
      });
    }),
  );
  return captured;
}

async function openAdd(moduleSet = withStock) {
  registerItemList([rice]);
  const setup = await coreSetup("/org/21/price_book", "owner", moduleSet);
  await screen.findByText(rice.name);
  await setup.user.click(screen.getByRole("button", { name: "Add item" }));
  const dialog = await screen.findByRole("dialog");
  return { ...setup, dialog };
}

test("Enter from a barcode scanner does not save the item; it moves to the next field", async () => {
  const captured = capture();
  const { user, dialog } = await openAdd();
  await user.type(within(dialog).getByLabelText(/^Name/), "Soap");
  await user.type(within(dialog).getByLabelText(/^Barcode/), "8901234{Enter}");
  expect(within(dialog).getByLabelText(/^Barcode/)).toHaveValue("8901234");
  expect(within(dialog).getByLabelText(/^Unit/)).toHaveFocus();
  expect(captured.items).toBe(0);
  expect(screen.getByRole("dialog")).toBeVisible();
});

test("Enter in the other single-line fields does not submit either; Ctrl+Enter and the button do", async () => {
  const captured = capture();
  const { user, dialog } = await openAdd(modules);
  await user.type(within(dialog).getByLabelText(/^Name/), "Soap{Enter}");
  await user.type(within(dialog).getByLabelText(/^Price/), "1.5{Enter}");
  await user.type(within(dialog).getByLabelText(/^Tax rate/), "5{Enter}");
  expect(captured.items).toBe(0);
  await user.keyboard("{Control>}{Enter}{/Control}");
  await waitFor(() => expect(captured.items).toBe(1));
  expect(captured.item).toMatchObject({ name: "Soap", price_minor: 1500 });
});

test("with Inventory on, ticking Track stock offers an opening quantity that is recorded after the item is saved", async () => {
  const captured = capture();
  const { user, dialog } = await openAdd();
  expect(within(dialog).queryByLabelText("How many do you have now?")).toBeNull();
  await user.type(within(dialog).getByLabelText(/^Name/), "Soap");
  await user.type(within(dialog).getByLabelText(/^Price/), "1.5");
  await user.click(within(dialog).getByRole("checkbox", { name: "Track stock" }));
  await user.type(within(dialog).getByLabelText("How many do you have now?"), "12.5");
  await user.click(within(dialog).getByRole("button", { name: "Save item" }));
  await waitFor(() => expect(captured.movements).toHaveLength(1));
  expect(captured.movements[0]).toEqual({
    item_id: 9,
    quantity_milli: 12500,
    reason: "opening",
  });
  expect(captured.item).toMatchObject({ track_stock: true });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("no stock movement is recorded when the opening quantity is empty or zero", async () => {
  const captured = capture();
  const { user, dialog } = await openAdd();
  await user.type(within(dialog).getByLabelText(/^Name/), "Soap");
  await user.type(within(dialog).getByLabelText(/^Price/), "1.5");
  await user.click(within(dialog).getByRole("checkbox", { name: "Track stock" }));
  await user.click(within(dialog).getByRole("button", { name: "Save item" }));
  await waitFor(() => expect(captured.items).toBe(1));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(captured.movements).toHaveLength(0);

  await user.click(screen.getByRole("button", { name: "Add item" }));
  const second = await screen.findByRole("dialog");
  await user.type(within(second).getByLabelText(/^Name/), "Soap 2");
  await user.type(within(second).getByLabelText(/^Price/), "1.5");
  await user.click(within(second).getByRole("checkbox", { name: "Track stock" }));
  await user.type(within(second).getByLabelText("How many do you have now?"), "0");
  await user.click(within(second).getByRole("button", { name: "Save item" }));
  await waitFor(() => expect(captured.items).toBe(2));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(captured.movements).toHaveLength(0);
});

test("if the movement fails the item is still saved and the person is told where to add the stock", async () => {
  const captured = capture({ refuseStock: true });
  const { user, dialog } = await openAdd();
  await user.type(within(dialog).getByLabelText(/^Name/), "Soap");
  await user.type(within(dialog).getByLabelText(/^Price/), "1.5");
  await user.click(within(dialog).getByRole("checkbox", { name: "Track stock" }));
  await user.type(within(dialog).getByLabelText("How many do you have now?"), "4");
  await user.click(within(dialog).getByRole("button", { name: "Save item" }));
  expect(
    await screen.findByText("The item was saved, but its stock was not recorded."),
  ).toBeVisible();
  expect(screen.getByText(/Open Inventory and choose Add stock/)).toBeVisible();
  expect(captured.items).toBe(1);
  expect(captured.movements).toHaveLength(1);
});

test("the opening quantity is not offered without the Inventory module", async () => {
  capture();
  const { user, dialog } = await openAdd(modules);
  await user.click(within(dialog).getByRole("checkbox", { name: "Track stock" }));
  expect(within(dialog).getByLabelText(/^Reorder level/)).toBeVisible();
  expect(within(dialog).queryByLabelText("How many do you have now?")).toBeNull();
});

test("editing an item that already has stock does not offer an opening quantity", async () => {
  registerItemList([rice]);
  const { user } = await coreSetup("/org/21/price_book", "owner", withStock);
  await user.click(await screen.findByRole("button", { name: `Edit ${rice.name}` }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByLabelText(/^Reorder level/)).toBeVisible();
  expect(within(dialog).queryByLabelText("How many do you have now?")).toBeNull();
});

test("editing shows each active price list's price for the item with a link to edit it there", async () => {
  registerItemList([rice]);
  registerPriceLists(
    priceListWorld({
      lists: [wholesale, staff],
      items: [rice],
      prices: { 7: { 1: 11000 } },
    }),
  );
  const { user } = await coreSetup("/org/21/price_book", "owner", modules);
  await user.click(await screen.findByRole("button", { name: `Edit ${rice.name}` }));
  const dialog = await screen.findByRole("dialog");
  const block = await within(dialog).findByRole("region", { name: "Prices by list" });
  const rowFor = (name: string) =>
    within(block)
      .getAllByRole("listitem")
      .find((row) => row.textContent?.startsWith(name))!;
  await waitFor(() => expect(within(block).getAllByRole("listitem")).toHaveLength(2));
  const wholesaleRow = rowFor("Wholesale");
  await waitFor(() => expect(wholesaleRow).toHaveTextContent("List price"));
  expect(wholesaleRow).toHaveTextContent("11.000");
  const staffRow = rowFor("Staff");
  await waitFor(() => expect(staffRow).toHaveTextContent("Base price"));
  expect(staffRow).toHaveTextContent("12.500");
  const link = within(wholesaleRow).getByRole("link", { name: /Edit in price list/ });
  expect(link).toHaveAttribute(
    "href",
    "/org/21/price_book/price-lists/7?table.q=RICE-5",
  );
});

test("a shop with no price lists sees no Prices by list block", async () => {
  registerItemList([rice]);
  const { user } = await coreSetup("/org/21/price_book", "owner", modules);
  await user.click(await screen.findByRole("button", { name: `Edit ${rice.name}` }));
  const dialog = await screen.findByRole("dialog");
  await within(dialog).findByLabelText(/^Name/);
  expect(within(dialog).queryByRole("region", { name: "Prices by list" })).toBeNull();
});

test("the opening-stock movement carries an Idempotency-Key and a double click saves the item once", async () => {
  const captured = capture();
  const keys: (string | null)[] = [];
  server.events.on("request:start", ({ request }) => {
    if (request.method === "POST" && request.url.endsWith("/stock-movements"))
      keys.push(request.headers.get("Idempotency-Key"));
  });
  const { user, dialog } = await openAdd();
  await user.type(within(dialog).getByLabelText(/^Name/), "Soap");
  await user.type(within(dialog).getByLabelText(/^Price/), "1.5");
  await user.click(within(dialog).getByRole("checkbox", { name: "Track stock" }));
  await user.type(within(dialog).getByLabelText("How many do you have now?"), "4");
  await user.dblClick(within(dialog).getByRole("button", { name: "Save item" }));
  await waitFor(() => expect(captured.movements).toHaveLength(1));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(captured.items).toBe(1);
  expect(keys).toHaveLength(1);
  expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
  server.events.removeAllListeners();
});
