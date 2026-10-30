import {
  beforeAll,
  afterAll,
  afterEach,
  beforeEach,
  expect,
  test,
  vi,
} from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import { bag, registerItemList, rice, type ItemRow } from "../../test/item-fixtures";
import {
  oldList,
  priceListWorld,
  registerPriceLists,
  wholesale,
} from "../../test/price-list-fixtures";
import { chooseOption } from "../../test/select";
import { formatMoney } from "../../domain/money";

// Workers are a browser boundary: the file reader is replaced by a plain function; parsing, mapping and batching stay real.
const reader = vi.hoisted(() => ({
  read: async (): Promise<Record<string, string[][]>> => ({}),
}));
vi.mock("../../import-engine", async (original) => ({
  ...(await original<typeof import("../../import-engine")>()),
  parseSpreadsheetWorker: () => reader.read(),
}));

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
beforeEach(() => {
  reader.read = async () => ({});
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const modules = ["clients", "price_book"];
const withCustomers = [...modules, "customer_accounts"];
const PAGE = "/org/21/price_book/price-lists/7";
const money = (minor: number) => formatMoney(minor, "KWD").replace(/\s/g, " ");
const nuts: ItemRow = { ...bag, id: 3, name: "Almonds", sku: "ALM-1", category: "Snacks", price_minor: 2000 };

function setup(
  prices: Record<number, number> = { 1: 11000 },
  extra: Partial<Parameters<typeof priceListWorld>[0]> = {},
) {
  const items = extra.items ?? [rice, bag, nuts];
  registerItemList(items);
  return registerPriceLists(
    priceListWorld({
      lists: extra.lists ?? [wholesale],
      items,
      prices: { 7: prices },
      assignments: extra.assignments,
    }),
  );
}
const puts = (world: ReturnType<typeof setup>) =>
  world.requests.filter((r) => r.method === "PUT" && r.path.endsWith("/items"));
const rowOf = async (name: string) =>
  (await screen.findByText(name)).closest("tr") as HTMLElement;
const priceInput = (name: string) =>
  screen.getByRole("textbox", { name: `Price in this list for ${name}` });

test("the grid shows each item's base price, this list's price and the difference; an unpriced item uses the base price", async () => {
  setup();
  await coreSetup(PAGE, "owner", modules);
  const row = await rowOf(rice.name);
  expect(row).toHaveTextContent("RICE-5");
  expect(row).toHaveTextContent("Groceries");
  expect(row).toHaveTextContent(money(12500));
  expect(within(row).getByRole("textbox", { name: `Price in this list for ${rice.name}` })).toHaveValue("11.000");
  expect(row).toHaveTextContent("-12%");
  const other = await rowOf(bag.name);
  const input = within(other).getByRole("textbox", { name: `Price in this list for ${bag.name}` });
  expect(input).toHaveValue("");
  expect(input).toHaveAttribute("placeholder", "Uses base price");
  expect(screen.getByRole("columnheader", { name: "Difference vs base" })).toBeVisible();
  expect(screen.getByRole("heading", { name: "Wholesale" })).toBeVisible();
});

test("typing a price marks the row as changed and shows the action bar; Discard drops every change", async () => {
  const world = setup();
  const { user } = await coreSetup(PAGE, "owner", modules);
  await rowOf(rice.name);
  expect(screen.queryByRole("region", { name: "Unsaved price changes" })).toBeNull();
  await user.clear(priceInput(bag.name));
  await user.type(priceInput(bag.name), "0.08");
  await user.clear(priceInput(rice.name));
  await user.type(priceInput(rice.name), "10");
  const bar = screen.getByRole("region", { name: "Unsaved price changes" });
  expect(bar).toHaveTextContent("2 changes");
  expect(within(await rowOf(bag.name)).getByText("Changed")).toBeVisible();
  expect(await rowOf(rice.name)).toHaveTextContent("-20%");
  await user.click(within(bar).getByRole("button", { name: "Discard" }));
  expect(screen.queryByRole("region", { name: "Unsaved price changes" })).toBeNull();
  expect(priceInput(rice.name)).toHaveValue("11.000");
  expect(puts(world)).toHaveLength(0);
});

test("typing the stored price again is not a change", async () => {
  setup();
  const { user } = await coreSetup(PAGE, "owner", modules);
  await rowOf(rice.name);
  await user.clear(priceInput(rice.name));
  await user.type(priceInput(rice.name), "11");
  expect(screen.queryByRole("region", { name: "Unsaved price changes" })).toBeNull();
});

test("Save changes sends only the changed rows as a committing update and clears the bar", async () => {
  const world = setup();
  const { user } = await coreSetup(PAGE, "owner", modules);
  await rowOf(rice.name);
  await user.type(priceInput(bag.name), "0.08");
  await user.clear(priceInput(rice.name));
  await user.type(priceInput(rice.name), "10.5");
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "Unsaved price changes" })).toBeNull(),
  );
  const saved = puts(world);
  expect(saved).toHaveLength(1);
  expect(saved[0]?.body).toEqual({
    rows: [
      { item_id: 2, price_minor: 80 },
      { item_id: 1, price_minor: 10500 },
    ],
    dry_run: false,
  });
  expect(world.prices.get(7)?.get(1)).toBe(10500);
  expect(await screen.findByText("2 prices saved.")).toBeVisible();
  // The grid reads the saved prices back.
  await waitFor(() => expect(priceInput(bag.name)).toHaveValue("0.080"));
});

test("Reset to base price sends a removal (null) and the cell goes back to the placeholder", async () => {
  const world = setup();
  const { user } = await coreSetup(PAGE, "owner", modules);
  await rowOf(rice.name);
  await user.click(screen.getByRole("button", { name: `Actions for ${rice.name}` }));
  await user.click(await screen.findByRole("menuitem", { name: "Reset to base price" }));
  expect(priceInput(rice.name)).toHaveValue("");
  expect(screen.getByRole("region", { name: "Unsaved price changes" })).toHaveTextContent("1 change");
  // An item that already uses the base price has nothing to reset.
  expect(screen.queryByRole("button", { name: `Actions for ${bag.name}` })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(world.prices.get(7)?.has(1)).toBe(false));
  expect(puts(world)[0]?.body).toEqual({
    rows: [{ item_id: 1, price_minor: null }],
    dry_run: false,
  });
});

test("search, category and 'only items with a price' go to the server, 50 rows per page by default", async () => {
  const world = setup();
  const { user } = await coreSetup(PAGE, "owner", modules);
  await rowOf(rice.name);
  const first = world.requests.find((r) => r.path.endsWith("/items"));
  expect(first?.query.get("limit")).toBe("50");
  expect(first?.query.get("offset")).toBe("0");
  const lastItems = () => world.requests.filter((r) => r.path.endsWith("/price-lists/7/items")).at(-1)!;

  await chooseOption(user, screen.getByLabelText("Category"), "Snacks");
  await waitFor(() => expect(lastItems().query.get("category")).toBe("Snacks"));
  await rowOf("Almonds");
  expect(screen.queryByText(rice.name)).toBeNull();

  await chooseOption(user, screen.getByLabelText("Category"), "All categories");
  await chooseOption(user, screen.getByLabelText("Show"), "Only items with a price in this list");
  await waitFor(() => expect(lastItems().query.get("only_overridden")).toBe("true"));
  await waitFor(() => expect(screen.queryByText("Almonds")).toBeNull());
  expect(screen.getByText(rice.name)).toBeVisible();

  await chooseOption(user, screen.getByLabelText("Show"), "All items");
  await user.type(screen.getByRole("searchbox", { name: "Search Prices" }), "alm");
  await waitFor(() => expect(lastItems().query.get("q")).toBe("alm"));
});

test("unsaved changes survive paging and filtering", async () => {
  const many: ItemRow[] = Array.from({ length: 60 }, (_, index) => ({
    ...bag,
    id: 100 + index,
    name: `Item ${String(index).padStart(2, "0")}`,
    sku: `SKU-${index}`,
  }));
  setup({}, { items: many });
  const { user } = await coreSetup(PAGE, "owner", modules);
  await rowOf("Item 00");
  expect(screen.getByText("1–50 of 60")).toBeVisible();
  await user.type(priceInput("Item 00"), "1");
  await user.click(screen.getByRole("button", { name: "Next page" }));
  await rowOf("Item 50");
  expect(screen.getByRole("region", { name: "Unsaved price changes" })).toHaveTextContent("1 change");
  await user.click(screen.getByRole("button", { name: "Previous page" }));
  await rowOf("Item 00");
  expect(priceInput("Item 00")).toHaveValue("1.000");
});

test("a refused save keeps every unsaved row and lists the rows the server rejected", async () => {
  const world = setup();
  const { user } = await coreSetup(PAGE, "owner", modules);
  await rowOf(rice.name);
  await user.clear(priceInput(rice.name));
  await user.type(priceInput(rice.name), "10");
  await user.type(priceInput(bag.name), "0.08");
  // Someone deletes the carrier bag meanwhile: the server refuses the whole batch and writes nothing.
  world.items = world.items.filter((item) => item.id !== bag.id);
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  const list = await screen.findByRole("list", { name: "Rows with problems" });
  expect(within(list).getByText(`${bag.name}: Unknown item`)).toBeVisible();
  expect(screen.getByText(/Some prices could not be saved/)).toBeVisible();
  const bar = screen.getByRole("region", { name: "Unsaved price changes" });
  expect(bar).toHaveTextContent("2 changes");
  expect(world.prices.get(7)?.get(1)).toBe(11000);
  // Save changes is available again for a retry.
  expect(within(bar).getByRole("button", { name: "Save changes" })).toBeEnabled();
});

test("fill from base price previews the first rows and applies them as unsaved changes to the filtered rows only", async () => {
  const world = setup({});
  const { user } = await coreSetup(PAGE, "owner", modules);
  await rowOf(rice.name);
  await chooseOption(user, screen.getByLabelText("Category"), "Groceries");
  await waitFor(() => expect(screen.queryByText("Almonds")).toBeNull());
  await user.click(screen.getByRole("button", { name: "Fill from base price" }));
  const dialog = await screen.findByRole("dialog", { name: "Fill from base price" });
  expect(await within(dialog).findByText(/Applies to 1 item matching/)).toBeVisible();
  await user.type(within(dialog).getByLabelText(/^Percentage/), "10");
  const preview = within(dialog).getByRole("region", { name: "Preview of new prices table" });
  expect(await within(preview).findByText(rice.name)).toBeVisible();
  expect(preview).toHaveTextContent(money(12500));
  expect(preview).toHaveTextContent(money(11250));
  await chooseOption(user, within(dialog).getByLabelText("Rounding"), "Nearest whole number");
  expect(preview).toHaveTextContent(money(11000));
  await user.click(within(dialog).getByRole("button", { name: "Apply to 1 item" }));
  expect(priceInput(rice.name)).toHaveValue("11.000");
  expect(screen.getByRole("region", { name: "Unsaved price changes" })).toHaveTextContent("1 change");
  // Nothing is sent until Save changes.
  expect(puts(world)).toHaveLength(0);
});

test("fill from base price needs a valid percentage", async () => {
  setup({});
  const { user } = await coreSetup(PAGE, "owner", modules);
  await rowOf(rice.name);
  await user.click(screen.getByRole("button", { name: "Fill from base price" }));
  const dialog = await screen.findByRole("dialog", { name: "Fill from base price" });
  await within(dialog).findByText(/Applies to 3 items/);
  await user.click(within(dialog).getByRole("button", { name: "Apply to 3 items" }));
  expect(await within(dialog).findAllByText(/Enter a percentage above 0/)).not.toHaveLength(0);
  expect(screen.queryByRole("region", { name: "Unsaved price changes" })).toBeNull();
});

test("a change to more than 500 rows is saved in batches of 500", async () => {
  const many: ItemRow[] = Array.from({ length: 501 }, (_, index) => ({
    ...bag,
    id: 1000 + index,
    name: `Item ${String(index).padStart(3, "0")}`,
    sku: `S-${index}`,
    price_minor: 1000,
  }));
  const world = setup({}, { items: many });
  const { user } = await coreSetup(PAGE, "owner", modules);
  await rowOf("Item 000");
  await user.click(screen.getByRole("button", { name: "Fill from base price" }));
  const dialog = await screen.findByRole("dialog", { name: "Fill from base price" });
  await within(dialog).findByText(/Applies to 501 items/);
  await user.type(within(dialog).getByLabelText(/^Percentage/), "10");
  await user.click(within(dialog).getByRole("button", { name: "Apply to 501 items" }));
  expect(screen.getByRole("region", { name: "Unsaved price changes" })).toHaveTextContent("501 changes");
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(world.prices.get(7)?.size).toBe(501), { timeout: 15000 });
  const sizes = puts(world).map((r) => (r.body as { rows: unknown[] }).rows.length);
  expect(sizes).toEqual([500, 1]);
  expect(puts(world).every((r) => (r.body as { dry_run: boolean }).dry_run === false)).toBe(true);
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "Unsaved price changes" })).toBeNull(),
  );
}, 60000);

test("import prices checks the file with a dry run (will change, same, not found), then saves the rest", async () => {
  const world = setup();
  reader.read = async () => ({
    Sheet1: [
      ["SKU", "Price"],
      ["RICE-5", "9.5"],
      ["ALM-1", "1.5"],
      ["NOPE-1", "2"],
      ["BAG-NONE", ""],
    ],
  });
  const { user } = await coreSetup(PAGE, "owner", modules);
  await rowOf(rice.name);
  await user.click(screen.getByRole("button", { name: "Import prices" }));
  const dialog = await screen.findByRole("dialog", { name: "Import prices" });
  await user.upload(
    within(dialog).getByLabelText(/Choose file/),
    new File(["x"], "prices.csv", { type: "text/csv" }),
  );
  await within(dialog).findByText(/Match your columns/);
  await user.click(within(dialog).getByRole("button", { name: "Check file" }));
  expect(
    await within(dialog).findByText(
      /Checked 4 rows: 2 will change, 0 stay the same, 1 not found, 0 with other problems, 1 left out/,
    ),
  ).toBeVisible();
  // The check changed nothing.
  const dry = puts(world);
  expect(dry.length).toBeGreaterThan(0);
  expect(dry.every((r) => (r.body as { dry_run: boolean }).dry_run === true)).toBe(true);
  expect(world.prices.get(7)?.size).toBe(1);
  const preview = within(dialog).getByRole("region", { name: "Import preview table" });
  expect(within(preview).getByText("Not found")).toBeVisible();
  // A SKU that is not in the price book blocks the import until the person chooses to leave it out.
  expect(within(dialog).getByRole("button", { name: "Save 2 prices" })).toBeDisabled();
  await chooseOption(user, within(dialog).getByLabelText("Rows with problems"), "Leave those rows out and save the rest");
  await user.click(within(dialog).getByRole("button", { name: "Save 2 prices" }));
  expect(await within(dialog).findByText(/Import finished: 1 new prices, 1 changed, 0 unchanged/)).toBeVisible();
  const committed = puts(world).at(-1)!.body as { rows: unknown[]; dry_run: boolean };
  expect(committed.dry_run).toBe(false);
  expect(committed.rows).toEqual([
    { sku: "RICE-5", price_minor: 9500 },
    { sku: "ALM-1", price_minor: 1500 },
  ]);
  expect(world.prices.get(7)?.get(1)).toBe(9500);
  expect(world.prices.get(7)?.get(3)).toBe(1500);
});

test("import prices needs the SKU and Price columns matched", async () => {
  setup();
  reader.read = async () => ({ Sheet1: [["Thing", "Cost"], ["Rice", "9"]] });
  const { user } = await coreSetup(PAGE, "owner", modules);
  await rowOf(rice.name);
  await user.click(screen.getByRole("button", { name: "Import prices" }));
  const dialog = await screen.findByRole("dialog", { name: "Import prices" });
  await user.upload(
    within(dialog).getByLabelText(/Choose file/),
    new File(["x"], "prices.csv", { type: "text/csv" }),
  );
  expect(await within(dialog).findByText(/Match the SKU and Price columns to continue/)).toBeVisible();
  expect(within(dialog).getByRole("button", { name: "Check file" })).toBeDisabled();
});

test("members can edit prices, fill and import but not rename, archive or delete the list", async () => {
  setup();
  await coreSetup(PAGE, "member", modules);
  await rowOf(rice.name);
  expect(priceInput(rice.name)).toBeEnabled();
  expect(screen.getByRole("button", { name: "Fill from base price" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Import prices" })).toBeVisible();
  for (const name of ["Rename", "Archive", "Delete"])
    expect(screen.queryByRole("button", { name })).toBeNull();
});

test("viewers see prices as text with no editing actions", async () => {
  setup();
  await coreSetup(PAGE, "viewer", modules);
  const row = await rowOf(rice.name);
  expect(screen.queryByRole("textbox", { name: /^Price in this list for/ })).toBeNull();
  expect(row).toHaveTextContent(money(11000));
  expect(within(await rowOf(bag.name))).toBeTruthy();
  expect(screen.getAllByText("Uses base price").length).toBeGreaterThan(0);
  for (const name of ["Fill from base price", "Import prices", "Rename", "Archive", "Delete"])
    expect(screen.queryByRole("button", { name })).toBeNull();
  expect(screen.queryByRole("button", { name: `Actions for ${rice.name}` })).toBeNull();
});

test("an archived list is read-only with a notice, and a manager can restore it", async () => {
  const world = setup({ 1: 11000 }, { lists: [{ ...oldList, id: 7 }] });
  const { user } = await coreSetup(PAGE, "owner", modules);
  await rowOf(rice.name);
  expect(screen.getByText(/This price list is archived/)).toBeVisible();
  expect(screen.queryByRole("textbox", { name: /^Price in this list for/ })).toBeNull();
  expect(screen.queryByRole("button", { name: "Import prices" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Fill from base price" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Restore" }));
  await waitFor(() => expect(world.lists[0]?.archived_at).toBeNull());
  expect(await screen.findByRole("textbox", { name: `Price in this list for ${rice.name}` })).toBeEnabled();
});

test("the record page names the customers on the list and links each statement", async () => {
  setup(
    { 1: 11000 },
    { assignments: [{ client_id: 4, client_name: "Legal Client", price_list_id: 7 }] },
  );
  await coreSetup(PAGE, "owner", withCustomers);
  const related = await screen.findByRole("region", { name: /Customers on this list/ });
  const link = await within(related).findByRole("link", { name: "Legal Client" });
  expect(link).toHaveAttribute("href", "/org/21/customer_accounts/4");
});

test("without customer accounts the customers list is not shown", async () => {
  setup();
  await coreSetup(PAGE, "owner", modules);
  await rowOf(rice.name);
  expect(screen.queryByText("Customers on this list")).toBeNull();
});

test("an unknown list shows a clear error with a way back", async () => {
  setup();
  await coreSetup("/org/21/price_book/price-lists/99", "owner", modules);
  expect(await screen.findByText("Could not load the price list")).toBeVisible();
  expect(screen.getByRole("link", { name: "Back to price lists" })).toBeVisible();
});

test("leaving the page with unsaved prices asks first; paging and filtering do not", async () => {
  setup();
  const { user, router } = await coreSetup(PAGE, "owner", modules);
  await rowOf(rice.name);
  await user.type(priceInput(bag.name), "0.08");
  await chooseOption(user, screen.getByLabelText("Category"), "Groceries");
  await waitFor(() => expect(screen.queryByText(bag.name)).toBeNull());
  expect(screen.queryByText("Leave without saving?")).toBeNull();
  await user.click(screen.getByRole("link", { name: "Price lists" }));
  const confirm = await screen.findByRole("alertdialog");
  expect(within(confirm).getByText("Leave without saving?")).toBeVisible();
  await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
  expect(router.state.location.pathname).toBe(PAGE);
  await user.click(screen.getByRole("link", { name: "Price lists" }));
  await user.click(
    within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Leave page" }),
  );
  await waitFor(() => expect(router.state.location.pathname).toBe("/org/21/price_book/price-lists"));
});
