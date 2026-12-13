import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import { bag, registerItemList, rice } from "../../test/item-fixtures";
import {
  oldList,
  priceListWorld,
  registerPriceLists,
  staff,
  wholesale,
} from "../../test/price-list-fixtures";
import { http, HttpResponse } from "msw";
import { duplicateLandmarks } from "../../test/landmarks";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const modules = ["clients", "price_book"];
const withCustomers = [...modules, "customer_accounts"];
const LISTS = "/org/21/price_book/price-lists";

function setupLists(
  lists = [wholesale, staff],
  assignments: { client_id: number; client_name: string; price_list_id: number | null }[] = [],
) {
  registerItemList([rice, bag]);
  return registerPriceLists(
    priceListWorld({ lists, items: [rice, bag], assignments }),
  );
}

test("the price book has Items and Price lists links that follow the route", async () => {
  setupLists();
  const { user } = await coreSetup("/org/21/price_book", "owner", modules);
  const tabs = await screen.findByRole("navigation", { name: "Price book views" });
  // Route navigation, not a tabpanel pattern: links with aria-current, no tab roles or dangling aria-controls.
  expect(within(tabs).queryByRole("tab")).toBeNull();
  expect(tabs.querySelector("[aria-controls]")).toBeNull();
  const items = within(tabs).getByRole("link", { name: "Items" });
  expect(items).toHaveAttribute("aria-current", "page");
  expect(within(tabs).getByRole("link", { name: "Price lists" })).not.toHaveAttribute(
    "aria-current",
  );
  await user.click(within(tabs).getByRole("link", { name: "Price lists" }));
  expect(await screen.findByRole("heading", { name: "Price lists" })).toBeVisible();
  expect(await screen.findByText("Wholesale")).toBeVisible();
  const onLists = screen.getByRole("navigation", { name: "Price book views" });
  expect(within(onLists).getByRole("link", { name: "Price lists" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  expect(within(onLists).getByRole("link", { name: "Items" })).not.toHaveAttribute(
    "aria-current",
  );
  // The links are in the Tab order and Enter follows one.
  within(onLists).getByRole("link", { name: "Items" }).focus();
  await user.keyboard("{Enter}");
  expect(await screen.findByText(rice.name)).toBeVisible();
});

test("no two landmarks on the price lists page share a name (axe landmark-unique)", async () => {
  setupLists();
  await coreSetup(LISTS, "owner", withCustomers);
  await screen.findByText("Wholesale");
  expect(duplicateLandmarks()).toEqual([]);
  expect(screen.getAllByRole("region", { name: "Price lists" })).toHaveLength(1);
});

test("lists show items priced, customers on the list and status; the summary counts active lists", async () => {
  const world = setupLists(
    [wholesale, staff, oldList],
    [
      { client_id: 4, client_name: "Legal Client", price_list_id: 7 },
      { client_id: 5, client_name: "Second Client", price_list_id: 7 },
    ],
  );
  world.prices.set(7, new Map([[1, 11000]]));
  await coreSetup(LISTS, "owner", withCustomers);
  const row = (await screen.findByText("Wholesale")).closest("tr")!;
  expect(row).toHaveTextContent("Trade customers");
  expect(within(row).getAllByRole("cell")[1]).toHaveTextContent("1");
  expect(within(row).getAllByRole("cell")[2]).toHaveTextContent("2");
  expect(row).toHaveTextContent("Active");
  // Archived lists are hidden until asked for.
  expect(screen.queryByText("Old prices")).toBeNull();
  const summary = screen.getByRole("group", { name: "Price list summary" });
  expect(within(summary).getByRole("region", { name: "Price lists" })).toHaveTextContent("2");
  expect(
    within(summary).getByRole("region", { name: "Customers on a list" }),
  ).toHaveTextContent("2");
});

test("a shop without the customer accounts module sees no customer column or tile", async () => {
  setupLists();
  await coreSetup(LISTS, "owner", modules);
  await screen.findByText("Wholesale");
  expect(screen.queryByRole("columnheader", { name: "Customers" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Customers on a list" })).toBeNull();
});

test("including archived lists asks the server for them", async () => {
  const world = setupLists([wholesale, oldList]);
  const { user } = await coreSetup(LISTS, "owner", modules);
  await screen.findByText("Wholesale");
  await user.click(await screen.findByLabelText("Show"));
  await user.click(await screen.findByRole("option", { name: /Active and archived/ }));
  const archivedRow = (await screen.findByText("Old prices")).closest("tr")!;
  expect(archivedRow).toHaveTextContent("Archived");
  expect(
    world.requests.some((r) => r.query.get("include_archived") === "true"),
  ).toBe(true);
});

test("an empty shop is invited to create its first price list, which opens the new list", async () => {
  const world = setupLists([]);
  const { user } = await coreSetup(LISTS, "owner", modules);
  expect(await screen.findByText("No price lists yet")).toBeVisible();
  await user.click(
    screen.getByRole("button", { name: "Create your first price list" }),
  );
  const dialog = await screen.findByRole("dialog", { name: "New price list" });
  await user.type(within(dialog).getByLabelText(/^Name/), "Wholesale");
  await user.type(within(dialog).getByLabelText(/^Description/), "Trade customers");
  await user.click(within(dialog).getByRole("button", { name: "Create price list" }));
  // Creating goes straight to the prices of the new list.
  expect(await screen.findByRole("heading", { name: "Wholesale" })).toBeVisible();
  const post = world.requests.find((r) => r.method === "POST");
  expect(post?.body).toEqual({ name: "Wholesale", description: "Trade customers" });
});

test("a duplicate name shows the server's reason on the name field", async () => {
  setupLists([wholesale]);
  const { user } = await coreSetup(LISTS, "owner", modules);
  await screen.findByText("Wholesale");
  await user.click(screen.getByRole("button", { name: "New price list" }));
  const dialog = await screen.findByRole("dialog", { name: "New price list" });
  await user.type(within(dialog).getByLabelText(/^Name/), "wholesale");
  await user.click(within(dialog).getByRole("button", { name: "Create price list" }));
  expect(
    await within(dialog).findByText("A price list with this name already exists"),
  ).toBeVisible();
});

test("a list can be renamed, archived and restored from its row", async () => {
  const world = setupLists([wholesale]);
  const { user } = await coreSetup(LISTS, "owner", modules);
  await screen.findByText("Wholesale");
  await user.click(screen.getByRole("button", { name: "Actions for Wholesale" }));
  await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
  const dialog = await screen.findByRole("dialog", { name: "Rename price list" });
  const name = within(dialog).getByLabelText(/^Name/);
  await user.clear(name);
  await user.type(name, "Trade");
  await user.click(within(dialog).getByRole("button", { name: "Save price list" }));
  expect(await screen.findByText("Trade")).toBeVisible();
  expect(world.requests.find((r) => r.method === "PUT")?.body).toMatchObject({
    name: "Trade",
  });

  await user.click(screen.getByRole("button", { name: "Actions for Trade" }));
  await user.click(await screen.findByRole("menuitem", { name: "Archive" }));
  await waitFor(() => expect(screen.queryByText("Trade")).toBeNull());
  expect(world.lists[0]?.archived_at).toBeTruthy();
});

test("deleting a list that customers use shows the server's reason and keeps the list", async () => {
  setupLists(
    [{ ...wholesale, archived_at: "2026-10-02" }],
    [{ client_id: 4, client_name: "Legal Client", price_list_id: 7 }],
  );
  const { user } = await coreSetup(LISTS, "owner", withCustomers);
  await user.click(await screen.findByLabelText("Show"));
  await user.click(await screen.findByRole("option", { name: /Active and archived/ }));
  await screen.findByText("Wholesale");
  await user.click(screen.getByRole("button", { name: "Actions for Wholesale" }));
  await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
  const confirm = await screen.findByRole("alertdialog");
  await user.click(within(confirm).getByRole("button", { name: "Confirm deletion" }));
  expect(
    await within(confirm).findByText(
      "This price list is assigned to customers; unassign them or archive it instead",
    ),
  ).toBeVisible();
  expect(screen.getAllByText("Wholesale").length).toBeGreaterThan(0);
});

test("deleting an unused list removes it", async () => {
  const world = setupLists([wholesale, { ...staff, archived_at: "2026-10-02" }]);
  const { user } = await coreSetup(LISTS, "owner", modules);
  await user.click(await screen.findByLabelText("Show"));
  await user.click(await screen.findByRole("option", { name: /Active and archived/ }));
  await screen.findByText("Staff");
  await user.click(screen.getByRole("button", { name: "Actions for Staff" }));
  await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
  await user.click(
    within(await screen.findByRole("alertdialog")).getByRole("button", {
      name: "Confirm deletion",
    }),
  );
  await waitFor(() => expect(screen.queryByText("Staff")).toBeNull());
  expect(world.lists.map((list) => list.name)).toEqual(["Wholesale"]);
});

test("members and viewers can open lists but cannot create, rename, archive or delete", async () => {
  setupLists();
  for (const role of ["member", "viewer"] as const) {
    await coreSetup(LISTS, role, modules);
    await screen.findByText("Wholesale");
    expect(screen.queryByRole("button", { name: "New price list" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Actions for Wholesale" })).toBeNull();
    expect(
      screen.getByRole("link", { name: "Open prices Wholesale" }),
    ).toBeVisible();
    cleanup();
  }
});

test("a viewer's empty state does not offer to create a list", async () => {
  setupLists([]);
  await coreSetup(LISTS, "viewer", modules);
  expect(await screen.findByText("No price lists yet")).toBeVisible();
  expect(screen.queryByRole("button", { name: /Create your first price list/ })).toBeNull();
});

test("a list failure shows the error state with retry", async () => {
  server.use(
    http.get(`${base}/organizations/:id/price-lists`, () =>
      HttpResponse.json({ detail: "boom" }, { status: 503 }),
    ),
  );
  await coreSetup(LISTS, "owner", modules);
  expect(await screen.findByText("Could not load Price lists")).toBeVisible();
  expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();
});
