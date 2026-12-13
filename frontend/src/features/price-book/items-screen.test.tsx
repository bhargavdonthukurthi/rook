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
import {
  priceListWorld,
  registerPriceLists,
  wholesale,
} from "../../test/price-list-fixtures";
import { optionLabels } from "../../test/select";
import { duplicateLandmarks } from "../../test/landmarks";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
beforeEach(() => {
  registerPriceLists(priceListWorld({ lists: [wholesale] }));
  server.use(
    http.get(`${base}/organizations/:id/stock/summary`, () =>
      HttpResponse.json({
        tracked_items: 3,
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
const withStock = [...modules, "inventory"];
const lowRice: ItemRow = { ...rice, stock_on_hand_milli: 3000 };

test("the summary strip counts items, low stock and price lists", async () => {
  registerItemList([rice, bag]);
  await coreSetup("/org/21/price_book", "owner", withStock);
  await screen.findByText(rice.name);
  const strip = screen.getByRole("group", { name: "Price book summary" });
  expect(within(strip).getByRole("region", { name: "Items" })).toHaveTextContent("2");
  expect(within(strip).getByRole("region", { name: "Low stock" })).toHaveTextContent("2");
  expect(within(strip).getByRole("region", { name: "Price lists" })).toHaveTextContent("1");
});

test("no two landmarks on the price book share a name (axe landmark-unique)", async () => {
  registerItemList([rice, bag]);
  await coreSetup("/org/21/price_book", "owner", withStock);
  await screen.findByText(rice.name);
  expect(duplicateLandmarks()).toEqual([]);
  // The Items tile keeps its name; the table wrapper is not a named landmark (its scroll region is "Items table").
  expect(screen.getAllByRole("region", { name: "Items" })).toHaveLength(1);
  expect(screen.getByRole("region", { name: "Items table" })).toBeVisible();
});

test("without the inventory module there is no low stock tile and the stock column only says tracked or not", async () => {
  registerItemList([rice, bag]);
  await coreSetup("/org/21/price_book", "owner", modules);
  const row = (await screen.findByText(rice.name)).closest("tr")!;
  const strip = screen.getByRole("group", { name: "Price book summary" });
  expect(within(strip).queryByRole("region", { name: "Low stock" })).toBeNull();
  expect(screen.queryByRole("columnheader", { name: "On hand" })).toBeNull();
  expect(row).toHaveTextContent("Tracked");
  expect(screen.getByText(bag.name).closest("tr")).toHaveTextContent("Not tracked");
  // The name is only a link where there is a stock page to open.
  expect(screen.queryByRole("link", { name: rice.name })).toBeNull();
});

test("one On hand cell: the quantity, a low-stock badge at or below the reorder level, or Not tracked", async () => {
  registerItemList([lowRice, bag]);
  await coreSetup("/org/21/price_book", "owner", withStock);
  const row = (await screen.findByText(lowRice.name)).closest("tr")!;
  expect(screen.queryByRole("columnheader", { name: "Stock" })).toBeNull();
  expect(row).toHaveTextContent("3 bag");
  expect(row).toHaveTextContent("Low stock");
  expect(screen.getByText(bag.name).closest("tr")).toHaveTextContent("Not tracked");
});

test("a tracked item's name opens its stock page, and View stock is a row action", async () => {
  registerItemList([rice, bag]);
  const { user } = await coreSetup("/org/21/price_book", "owner", withStock);
  const link = await screen.findByRole("link", { name: rice.name });
  expect(link).toHaveAttribute("href", "/org/21/inventory/1");
  expect(screen.queryByRole("link", { name: bag.name })).toBeNull();
  await user.click(screen.getByRole("button", { name: `Actions for ${rice.name}` }));
  const stock = await screen.findByRole("menuitem", { name: "View stock" });
  expect(stock).toHaveAttribute("href", "/org/21/inventory/1");
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: `Actions for ${bag.name}` }));
  expect(screen.queryByRole("menuitem", { name: "View stock" })).toBeNull();
});

test("archiving offers Undo on the toast, which restores the item", async () => {
  const calls: string[] = [];
  registerItemList([bag]);
  server.use(
    http.post(`${base}/organizations/21/items/2/archive`, () => {
      calls.push("archive");
      return HttpResponse.json({ ...bag, archived_at: "2026-10-02T00:00:00Z" });
    }),
    http.post(`${base}/organizations/21/items/2/restore`, () => {
      calls.push("restore");
      return HttpResponse.json(bag);
    }),
  );
  const { user } = await coreSetup("/org/21/price_book", "owner", modules);
  await screen.findByText(bag.name);
  await user.click(screen.getByRole("button", { name: `Actions for ${bag.name}` }));
  await user.click(await screen.findByRole("menuitem", { name: "Archive" }));
  await user.click(within(await screen.findByRole("alertdialog", { name: "Archive item" })).getByRole("button", { name: "Confirm archive" }));
  const toast = await screen.findByRole("region", { name: "Notifications" });
  expect(toast).toHaveTextContent(`${bag.name} archived.`);
  await user.click(within(toast).getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(calls).toEqual(["archive", "restore"]));
  expect(await screen.findByText("Item restored.")).toBeVisible();
});

test("the unit list in the item form keeps units from pages already seen", async () => {
  const dozens: ItemRow[] = Array.from({ length: 25 }, (_, index) => ({
    ...bag,
    id: 100 + index,
    name: `Item ${String(index).padStart(2, "0")}`,
    // The first page uses "crate"; the second page only uses "each".
    unit: index < 20 ? "crate" : "each",
  }));
  registerItemList(dozens);
  const { user } = await coreSetup("/org/21/price_book", "owner", modules);
  await screen.findByText("Item 00");
  await user.click(screen.getByRole("button", { name: "Next page" }));
  await screen.findByText("Item 20");
  await user.click(screen.getByRole("button", { name: "Add item" }));
  const dialog = await screen.findByRole("dialog");
  const labels = await optionLabels(user, within(dialog).getByLabelText(/^Unit/));
  expect(labels).toContain("crate");
});

test("the standard unit list names each unit once, with no repeated word", async () => {
  registerItemList([bag]);
  const { user } = await coreSetup("/org/21/price_book", "owner", modules);
  await screen.findByText(bag.name);
  await user.click(screen.getByRole("button", { name: "Add item" }));
  const dialog = await screen.findByRole("dialog");
  const labels = await optionLabels(user, within(dialog).getByLabelText(/^Unit/));
  expect(labels).toContain("Each");
  expect(labels).not.toContain("Each (each)");
  expect(new Set(labels).size).toBe(labels.length);
});
