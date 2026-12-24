import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import type { Role } from "../../api/contracts";
import { chooseOption, optionLabels, shownOption } from "../../test/select";
import {
  flour,
  item,
  lentils,
  movement,
  openStock,
  rice,
  salt,
  sugar,
} from "../../test/inventory-fixtures";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const itemField = (dialog: HTMLElement) =>
  within(dialog).getByLabelText(/^Item/);
const reasonField = (dialog: HTMLElement) =>
  within(dialog).getByLabelText(/^Reason/);
const openingLabel = "Opening stock (what you already have)";
const purchaseLabel = "Purchase / received from supplier";
const adjustmentLabel = "Adjustment (count correction)";
const onlyAddHint = "Opening stock, purchases and customer returns can only add stock.";

async function openAddStock(
  role: Role = "owner",
  rows: unknown[] = [rice, lentils, sugar, salt, flour],
  movementTotal = 3,
) {
  const setup = await openStock(role, rows, movementTotal);
  await setup.user.click(
    await screen.findByRole("button", { name: "Add stock" }),
  );
  const dialog = await screen.findByRole("dialog", { name: "Add stock" });
  return { ...setup, dialog };
}

test("Add stock opens with no item chosen and offers tracked and untracked items alike", async () => {
  const { user, dialog } = await openAddStock();
  expect(shownOption(itemField(dialog))).toBe("");
  expect(await optionLabels(user, itemField(dialog))).toEqual([
    "Rice",
    "Lentils",
    "Sugar",
    "Salt",
    "Flour",
  ]);
  await user.click(itemField(dialog));
  const listbox = await screen.findByRole("listbox");
  // Each option shows the SKU and either the on-hand quantity or that it is not tracked yet.
  expect(
    within(listbox).getByRole("option", {
      name: /Rice.*SKU-1.*12\.5 kg on hand/,
    }),
  ).toBeVisible();
  expect(
    within(listbox).getByRole("option", {
      name: /Salt.*SALT-1.*bag.*not tracked yet/,
    }),
  ).toBeVisible();
});

test("the item list is searched on the server as you type, so items beyond the first page are found", async () => {
  const bulk = Array.from({ length: 60 }, (_, index) =>
    item(100 + index, { name: `Bulk ${index}`, sku: `B-${index}` }),
  );
  const zucchini = item(200, {
    name: "Zucchini",
    sku: "ZUC-1",
    track_stock: false,
    stock_on_hand_milli: null,
  });
  const { user, dialog, requests } = await openAddStock("owner", [
    ...bulk,
    zucchini,
  ]);
  await user.click(itemField(dialog));
  expect(await screen.findByRole("listbox")).toBeVisible();
  // 50 of the 61 are offered, and the field says so.
  expect(
    within(dialog).getByText(/Showing the first 50 of 61 items/),
  ).toBeVisible();
  expect(screen.queryByRole("option", { name: /Zucchini/ })).toBeNull();
  await user.clear(itemField(dialog));
  await user.type(itemField(dialog), "zuc");
  expect(
    await screen.findByRole("option", { name: /Zucchini.*not tracked yet/ }),
  ).toBeVisible();
  const searches = requests.filter(
    (url) => url.searchParams.get("q") === "zuc",
  );
  expect(searches.length).toBeGreaterThan(0);
  expect(searches[0]!.searchParams.get("limit")).toBe("50");
  // The search is not restricted to tracked items.
  expect(searches[0]!.searchParams.has("track_stock")).toBe(false);
});

test("picking an item that is not tracked yet shows a notice, then submit turns tracking on before recording the movement", async () => {
  const order: string[] = [];
  let put: Record<string, unknown> | undefined;
  let movementBody: Record<string, unknown> | undefined;
  const { user, dialog } = await openAddStock();
  server.use(
    http.put(`${base}/organizations/21/items/4`, async ({ request }) => {
      order.push("put");
      put = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({
        ...salt,
        track_stock: true,
        stock_on_hand_milli: 0,
      });
    }),
    http.post(
      `${base}/organizations/21/stock-movements`,
      async ({ request }) => {
        order.push("movement");
        movementBody = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(
          movement(11, { item_id: 4, item_name: "Salt", reason: "opening" }),
          { status: 201 },
        );
      },
    ),
  );
  // Nothing to say before an item is chosen.
  expect(within(dialog).queryByText(/is not tracked yet/)).toBeNull();
  await chooseOption(user, itemField(dialog), "Salt");
  expect(
    within(dialog).getByText(
      "Salt is not tracked yet. Adding stock will start tracking it.",
    ),
  ).toBeVisible();
  // No movements can exist for it yet, so it starts on Opening stock.
  expect(shownOption(reasonField(dialog))).toBe(openingLabel);
  await user.type(within(dialog).getByLabelText(/^Quantity/), "12");
  expect(
    within(dialog).getByText("On hand after this change: 12 bag"),
  ).toBeVisible();
  await user.click(
    within(dialog).getByRole("button", { name: "Record movement" }),
  );
  await waitFor(() => expect(movementBody).toBeDefined());
  expect(order).toEqual(["put", "movement"]);
  // Every other field is sent back unchanged, including meta_json, cost and tax.
  expect(put).toEqual({
    name: "Salt",
    sku: "SALT-1",
    barcode: null,
    unit: "bag",
    category: "Produce",
    price_minor: 1500,
    cost_price_minor: 250,
    tax_rate: 5,
    track_stock: true,
    reorder_level_milli: null,
    // The item dialog's re-save also stamps the explicit item type (no type stored means product).
    meta_json: { keep: { nested: 1 }, item_type: "product" },
  });
  expect(movementBody).toEqual({
    item_id: 4,
    quantity_milli: 12000,
    reason: "opening",
    movement_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
  });
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "Add stock" })).toBeNull(),
  );
});

test("a tracked item is recorded directly, with no item update", async () => {
  let puts = 0;
  let movementBody: Record<string, unknown> | undefined;
  const { user, dialog } = await openAddStock();
  server.use(
    http.put(`${base}/organizations/21/items/1`, () => {
      puts += 1;
      return HttpResponse.json(rice);
    }),
    http.post(
      `${base}/organizations/21/stock-movements`,
      async ({ request }) => {
        movementBody = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(movement(14), { status: 201 });
      },
    ),
  );
  await chooseOption(user, itemField(dialog), "Rice");
  expect(within(dialog).queryByText(/is not tracked yet/)).toBeNull();
  await user.type(within(dialog).getByLabelText(/^Quantity/), "2");
  await user.click(
    within(dialog).getByRole("button", { name: "Record movement" }),
  );
  await waitFor(() => expect(movementBody).toBeDefined());
  expect(movementBody).toMatchObject({
    item_id: 1,
    quantity_milli: 2000,
    reason: "purchase",
  });
  expect(puts).toBe(0);
});

test("a failed attempt to start tracking shows the error and records no movement", async () => {
  let movements = 0;
  let puts = 0;
  const { user, dialog } = await openAddStock();
  server.use(
    http.put(`${base}/organizations/21/items/4`, () => {
      puts += 1;
      return HttpResponse.json(
        { detail: "SKU or barcode is already used by another item" },
        { status: 409 },
      );
    }),
    http.post(`${base}/organizations/21/stock-movements`, () => {
      movements += 1;
      return HttpResponse.json(movement(12), { status: 201 });
    }),
  );
  await chooseOption(user, itemField(dialog), "Salt");
  await user.type(within(dialog).getByLabelText(/^Quantity/), "3");
  await user.click(
    within(dialog).getByRole("button", { name: "Record movement" }),
  );
  await waitFor(() => expect(puts).toBe(1));
  expect(
    await within(dialog).findByText(
      "Could not start tracking Salt, so no stock was recorded.",
    ),
  ).toBeVisible();
  expect(
    within(dialog).getAllByText(
      "SKU or barcode is already used by another item",
    ).length,
  ).toBeGreaterThan(0);
  expect(movements).toBe(0);
  expect(screen.getByRole("dialog", { name: "Add stock" })).toBeVisible();
});

test("if the movement fails after tracking started, a retry does not update the item again", async () => {
  let puts = 0;
  let movements = 0;
  const { user, dialog } = await openAddStock();
  server.use(
    http.put(`${base}/organizations/21/items/4`, () => {
      puts += 1;
      return HttpResponse.json({
        ...salt,
        track_stock: true,
        stock_on_hand_milli: 0,
      });
    }),
    http.post(`${base}/organizations/21/stock-movements`, () => {
      movements += 1;
      return movements === 1
        ? HttpResponse.json({ detail: "boom" }, { status: 503 })
        : HttpResponse.json(movement(15), { status: 201 });
    }),
  );
  await chooseOption(user, itemField(dialog), "Salt");
  await user.type(within(dialog).getByLabelText(/^Quantity/), "3");
  const submit = () =>
    user.click(within(dialog).getByRole("button", { name: "Record movement" }));
  await submit();
  await waitFor(() => expect(movements).toBe(1));
  expect(
    within(dialog).queryByText(/Could not start tracking/),
  ).toBeNull();
  await waitFor(() =>
    expect(
      within(dialog).getByRole("button", { name: "Record movement" }),
    ).toBeEnabled(),
  );
  await submit();
  await waitFor(() => expect(movements).toBe(2));
  expect(puts).toBe(1);
});

test("submitting without choosing an item asks for one and sends nothing", async () => {
  let sent = 0;
  const { user, dialog } = await openAddStock();
  server.use(
    http.post(`${base}/organizations/21/stock-movements`, () => {
      sent += 1;
      return HttpResponse.json(movement(13), { status: 201 });
    }),
  );
  await user.type(within(dialog).getByLabelText(/^Quantity/), "3");
  await user.click(
    within(dialog).getByRole("button", { name: "Record movement" }),
  );
  expect(
    (await within(dialog).findAllByText("Choose an item.")).length,
  ).toBeGreaterThan(0);
  expect(sent).toBe(0);
});

test("every manual reason has a clear label and the default follows the item's history", async () => {
  const { user, dialog } = await openAddStock();
  expect(await optionLabels(user, reasonField(dialog))).toEqual([
    openingLabel,
    purchaseLabel,
    adjustmentLabel,
    "Customer return",
  ]);
  // A tracked item with movements: Purchase.
  await chooseOption(user, itemField(dialog), "Rice");
  await waitFor(() =>
    expect(shownOption(reasonField(dialog))).toBe(purchaseLabel),
  );
  // An untracked item has no movements: Opening stock.
  await chooseOption(user, itemField(dialog), "Flour");
  await waitFor(() =>
    expect(shownOption(reasonField(dialog))).toBe(openingLabel),
  );
  // A reason the person picked is not overwritten by choosing another item.
  await chooseOption(user, reasonField(dialog), "Customer return");
  await chooseOption(user, itemField(dialog), "Rice");
  expect(shownOption(reasonField(dialog))).toBe("Customer return");
});

test("a tracked item with no movements yet starts on Opening stock", async () => {
  const { user, dialog } = await openAddStock("owner", undefined, 0);
  await chooseOption(user, itemField(dialog), "Rice");
  await waitFor(() =>
    expect(shownOption(reasonField(dialog))).toBe(openingLabel),
  );
});

test("Remove is unavailable for opening stock and purchases and the dialog says why", async () => {
  const { user, dialog } = await openAddStock();
  await chooseOption(user, itemField(dialog), "Rice");
  const add = () => within(dialog).getByRole("button", { name: "Add" });
  const remove = () => within(dialog).getByRole("button", { name: "Remove" });
  await waitFor(() =>
    expect(shownOption(reasonField(dialog))).toBe(purchaseLabel),
  );
  expect(remove()).toBeDisabled();
  expect(add()).toHaveAttribute("aria-pressed", "true");
  expect(within(dialog).getByText(onlyAddHint)).toBeVisible();
  await chooseOption(user, reasonField(dialog), adjustmentLabel);
  expect(remove()).toBeEnabled();
  expect(within(dialog).queryByText(onlyAddHint)).toBeNull();
  await user.click(remove());
  expect(remove()).toHaveAttribute("aria-pressed", "true");
  // Going back to a reason that cannot remove puts the toggle back on Add.
  await chooseOption(user, reasonField(dialog), openingLabel);
  expect(remove()).toBeDisabled();
  expect(add()).toHaveAttribute("aria-pressed", "true");
  // The server only lets an adjustment take stock out (a negative return is a 422).
  await chooseOption(user, reasonField(dialog), "Customer return");
  expect(remove()).toBeDisabled();
});

test("quantities in the dialog use the item's unit and negative stock is warned about", async () => {
  const { user, dialog } = await openAddStock();
  await chooseOption(user, itemField(dialog), "Lentils");
  expect(await within(dialog).findByText("On hand now: 4 kg")).toBeVisible();
  await chooseOption(user, reasonField(dialog), adjustmentLabel);
  await user.click(within(dialog).getByRole("button", { name: "Remove" }));
  await user.type(within(dialog).getByLabelText(/^Quantity/), "6");
  expect(
    within(dialog).getByText(/On hand after this change: -2 kg/),
  ).toBeVisible();
  expect(within(dialog).getByText(/negative stock/)).toBeVisible();
});

test("the list can show the items that are not tracked yet and Track stock opens the dialog for one", async () => {
  const { user, requests } = await openStock();
  const link = await screen.findByRole("button", {
    name: "Not tracked yet (2)",
  });
  await user.click(link);
  expect(await screen.findByRole("link", { name: "Salt" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Flour" })).toBeVisible();
  expect(screen.queryByRole("link", { name: "Rice" })).toBeNull();
  const listRequest = requests
    .filter((url) => url.searchParams.get("limit") === "20")
    .at(-1)!;
  expect(listRequest.searchParams.get("track_stock")).toBe("false");
  // Tracked-only columns and the stock level filter are gone; the way back is clear.
  expect(screen.queryByRole("columnheader", { name: "On hand" })).toBeNull();
  expect(screen.queryByLabelText("Stock level")).toBeNull();
  expect(
    screen.getByRole("button", { name: "Not tracked yet (2)" }),
  ).toHaveAttribute("aria-pressed", "true");
  expect(
    screen.getByRole("button", { name: "Tracked items" }),
  ).toHaveAttribute("aria-pressed", "false");
  await user.click(screen.getByRole("button", { name: "Track stock Salt" }));
  const dialog = await screen.findByRole("dialog", { name: "Add stock" });
  expect(
    within(dialog).getByText(
      "Salt is not tracked yet. Adding stock will start tracking it.",
    ),
  ).toBeVisible();
  expect(shownOption(itemField(dialog))).toBe("Salt");
  expect(itemField(dialog)).toBeDisabled();
});

test("the untracked view keeps the category filter and goes back to tracked items", async () => {
  const { user, requests } = await openStock();
  const lastList = () =>
    requests.filter((url) => url.searchParams.get("limit") === "20").at(-1)!
      .searchParams;
  await user.click(
    await screen.findByRole("button", { name: "Not tracked yet (2)" }),
  );
  await screen.findByRole("link", { name: "Salt" });
  await user.click(screen.getByRole("button", { name: "Filters" }));
  await chooseOption(user, screen.getByLabelText("Category"), "Dairy");
  await user.click(screen.getByRole("button", { name: "Done" }));
  await waitFor(() => expect(lastList().get("category")).toBe("Dairy"));
  expect(lastList().get("track_stock")).toBe("false");
  await user.click(screen.getByRole("button", { name: "Tracked items" }));
  await waitFor(() => expect(lastList().get("track_stock")).toBe("true"));
});

test("when every item is tracked there is no untracked link", async () => {
  await openStock("owner", [rice, lentils, sugar]);
  await screen.findByRole("link", { name: "Rice" });
  expect(
    screen.queryByRole("button", { name: /^Not tracked yet/ }),
  ).toBeNull();
});

test("viewers can see untracked items but get no Track stock or Add stock action", async () => {
  const { user } = await openStock("viewer");
  await user.click(
    await screen.findByRole("button", { name: "Not tracked yet (2)" }),
  );
  expect(await screen.findByRole("link", { name: "Salt" })).toBeVisible();
  expect(screen.queryByRole("button", { name: /^Track stock/ })).toBeNull();
  expect(screen.queryByRole("button", { name: "Add stock" })).toBeNull();
});
