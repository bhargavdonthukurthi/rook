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
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import { registerItemList, rice } from "../../test/item-fixtures";
import { chooseOption } from "../../test/select";

// Workers are a browser boundary: the file reader is replaced by a plain function (not a spy, whose result tracking
// would report a deliberate rejection as unhandled). The dialog's own parsing and batching stay real.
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
afterEach(() => {
  server.resetHandlers();
  vi.unstubAllGlobals();
});
afterAll(() => server.close());

type ImportBody = {
  rows: { name: string; sku?: string; price_minor: number }[];
  dry_run: boolean;
  on_duplicate: string;
};

/** Import route double: a row with SKU "BAD" is an error; every other row is created (or updated when it is "RICE-5"). */
function importHandler(
  bodies: ImportBody[],
  options: {
    refuse?: (body: ImportBody) => boolean;
    /** Names (without a SKU) that match an existing item. */
    updateNames?: string[];
    /** Receives the Idempotency-Key header of every request (null when it has none). */
    keys?: (string | null)[];
  } = {},
) {
  return http.post(
    `${base}/organizations/21/items/import`,
    async ({ request }) => {
      const body = (await request.json()) as ImportBody;
      bodies.push(body);
      options.keys?.push(request.headers.get("Idempotency-Key"));
      const errors = body.rows.flatMap((row, index) =>
        row.sku === "BAD"
          ? [{ index, field: "sku", message: "SKU is invalid" }]
          : [],
      );
      const results = body.rows.map((row, index) => ({
        index,
        action: errors.some((e) => e.index === index)
          ? ("error" as const)
          : row.sku === "RICE-5" || options.updateNames?.includes(row.name)
            ? ("update" as const)
            : ("create" as const),
        item_id: null,
      }));
      const report = {
        dry_run: body.dry_run,
        created: results.filter((r) => r.action === "create").length,
        updated: results.filter((r) => r.action === "update").length,
        skipped: 0,
        errors,
        results,
      };
      if (!body.dry_run && (errors.length > 0 || options.refuse?.(body)))
        return HttpResponse.json({ detail: report }, { status: 422 });
      return HttpResponse.json(report);
    },
  );
}

async function openDialog(sheet: string[][]) {
  reader.read = async () => ({ Sheet1: sheet });
  registerItemList([rice]);
  const setup = await coreSetup("/org/21/price_book", "owner", [
    "clients",
    "price_book",
  ]);
  await screen.findByText(rice.name);
  await setup.user.click(screen.getByRole("button", { name: "Import" }));
  const dialog = await screen.findByRole("dialog", { name: "Import items" });
  await setup.user.upload(
    within(dialog).getByLabelText(/Choose file/),
    new File(["x"], "items.csv", { type: "text/csv" }),
  );
  await within(dialog).findByText(/Match your columns/);
  return { ...setup, dialog };
}

test("maps headings automatically, checks with a dry run, then commits major-unit prices as minor units", async () => {
  const bodies: ImportBody[] = [];
  server.use(importHandler(bodies));
  const { user, dialog } = await openDialog([
    ["Product", "Selling price", "Item code"],
    ["Nails", "1.5", "NAIL-1"],
    ["Rice", "12.500", "RICE-5"],
  ]);
  expect(within(dialog).getByLabelText(/^Name/)).toHaveDisplayValue("Product");
  expect(within(dialog).getByLabelText(/^Price/)).toHaveDisplayValue(
    "Selling price",
  );
  expect(within(dialog).getByLabelText("SKU")).toHaveDisplayValue("Item code");

  await chooseOption(
    user,
    within(dialog).getByLabelText("When an item already exists"),
    "Skip the row",
  );
  await user.click(within(dialog).getByRole("button", { name: "Check file" }));
  await within(dialog).findByText(/Checked 2 rows: 1 new, 1 updated/);
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toMatchObject({ dry_run: true, on_duplicate: "skip" });
  const table = within(dialog).getByRole("table");
  expect(within(table).getByText("New item")).toBeVisible();
  expect(within(table).getByText("Update")).toBeVisible();

  await user.click(
    within(dialog).getByRole("button", { name: "Import 2 items" }),
  );
  await within(dialog).findByText(
    /Import finished: 1 item added, 1 updated, 0 already there/,
  );
  expect(bodies).toHaveLength(2);
  expect(bodies[1]).toMatchObject({ dry_run: false, on_duplicate: "skip" });
  // KWD has three decimals: 1.5 -> 1500 and 12.500 -> 12500, as integers.
  expect(bodies[1]?.rows).toEqual([
    { name: "Nails", price_minor: 1500, sku: "NAIL-1" },
    { name: "Rice", price_minor: 12500, sku: "RICE-5" },
  ]);
  await user.click(within(dialog).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("row errors from the dry run block the import until those rows are left out", async () => {
  const bodies: ImportBody[] = [];
  server.use(importHandler(bodies));
  const { user, dialog } = await openDialog([
    ["Name", "Price", "SKU"],
    ["Good", "2", "G-1"],
    ["Broken", "3", "BAD"],
    ["Free", "x", ""],
  ]);
  // A price that is not a number is caught before anything is sent.
  await within(dialog).findByText(/3 rows found, 1 with problems/);
  await user.click(within(dialog).getByRole("button", { name: "Check file" }));
  await within(dialog).findByText(
    /Checked 3 rows: 1 new, 0 updated, 0 already there, 2 with problems/,
  );
  // Problem rows are listed first, with the reason in plain words.
  const table = within(dialog).getByRole("table");
  const rows = within(table).getAllByRole("row");
  expect(rows[1]).toHaveTextContent("SKU is invalid");
  expect(rows[2]).toHaveTextContent("Price:");
  // The dry run only carried the valid rows.
  expect(bodies[0]?.rows.map((r) => r.name)).toEqual(["Good", "Broken"]);
  const submit = within(dialog).getByRole("button", { name: "Import 1 item" });
  expect(submit).toBeDisabled();
  await chooseOption(
    user,
    within(dialog).getByLabelText("Rows with problems"),
    "Leave those rows out and import the rest",
  );
  expect(submit).toBeEnabled();
  await user.click(submit);
  await within(dialog).findByText(/Import finished: 1 item added/);
  expect(bodies.at(-1)).toMatchObject({ dry_run: false });
  expect(bodies.at(-1)?.rows.map((r) => r.name)).toEqual(["Good"]);
});

test("files over 500 rows go in batches; a refused batch writes nothing and is reported with its rows", async () => {
  const bodies: ImportBody[] = [];
  let commits = 0;
  const keys: (string | null)[] = [];
  server.use(
    importHandler(bodies, {
      keys,
      // The second committing batch is refused as a whole (422); its dry run points at a row.
      refuse: (body) => !body.dry_run && ++commits === 2,
    }),
  );
  const sheet = [
    ["Name", "Price"],
    ...Array.from({ length: 1200 }, (_, i) => [`Item ${i + 1}`, "1"]),
  ];
  const { user, dialog } = await openDialog(sheet);
  await user.click(within(dialog).getByRole("button", { name: "Check file" }));
  await within(dialog).findByText(/Checked 1,200 rows: 1,200 new/);
  const sizes = bodies.map((b) => b.rows.length);
  expect(sizes).toEqual([500, 500, 200]);
  expect(bodies.every((b) => b.dry_run)).toBe(true);

  await user.click(
    within(dialog).getByRole("button", { name: "Import 1,200 items" }),
  );
  await within(dialog).findByText(/The import stopped\. So far 500 items added/);
  const committed = bodies.filter((b) => !b.dry_run);
  expect(committed.map((b) => b.rows.length)).toEqual([500, 500]);
  // Every committing batch has its own Idempotency-Key; a dry run sends none.
  const commitKeys = keys.filter((_, i) => !bodies[i]!.dry_run);
  expect(commitKeys.every((key) => key)).toBe(true);
  expect(new Set(commitKeys).size).toBe(2);
  expect(keys.filter((_, i) => bodies[i]!.dry_run).every((key) => key === null)).toBe(true);
  expect(
    within(dialog).getByText(
      /Batch 2 of 3 \(rows 502 to 1,001\) was not imported and nothing from it was saved/,
    ),
  ).toBeVisible();
  expect(
    within(dialog).getByText(/Batches before it \(1\) are saved/),
  ).toBeVisible();
  // The third batch was never attempted: no automatic retry or continue.
  expect(bodies.at(-1)?.dry_run).toBe(true);
});

test("a file without Name and Price columns cannot be checked until they are matched", async () => {
  const bodies: ImportBody[] = [];
  server.use(importHandler(bodies));
  const { user, dialog } = await openDialog([
    ["Thing", "Amount"],
    ["Nails", "1"],
  ]);
  expect(
    within(dialog).getByText("Match the Name and Price columns to continue."),
  ).toBeVisible();
  expect(
    within(dialog).getByRole("button", { name: "Check file" }),
  ).toBeDisabled();
  await chooseOption(user, within(dialog).getByLabelText(/^Name/), "Thing");
  await chooseOption(user, within(dialog).getByLabelText(/^Price/), "Amount");
  expect(
    within(dialog).getByRole("button", { name: "Check file" }),
  ).toBeEnabled();
});

test("the template download is a CSV whose headings the importer matches", async () => {
  const blobs: Blob[] = [];
  // jsdom has no object URLs; add them for this test only and remove them afterwards.
  Object.assign(URL, {
    createObjectURL: (blob: Blob) => {
      blobs.push(blob);
      return "blob:template";
    },
    revokeObjectURL: vi.fn(),
  });
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(() => undefined);
  registerItemList([rice]);
  const { user } = await coreSetup("/org/21/price_book", "owner", [
    "clients",
    "price_book",
  ]);
  await screen.findByText(rice.name);
  await user.click(screen.getByRole("button", { name: "Import" }));
  const dialog = await screen.findByRole("dialog", { name: "Import items" });
  await user.click(
    within(dialog).getByRole("button", { name: "Download CSV template" }),
  );
  expect(click).toHaveBeenCalled();
  const text = await blobs[0]!.text();
  expect(text.split("\r\n")[0]).toBe(
    "Name,SKU,Barcode,Unit,Category,Price,Cost,Tax rate,Track stock",
  );
  click.mockRestore();
  Reflect.deleteProperty(URL, "createObjectURL");
  Reflect.deleteProperty(URL, "revokeObjectURL");
});

test("an unreadable file shows the reader's message and keeps the dialog usable", async () => {
  reader.read = async () => {
    throw new Error("Choose a spreadsheet smaller than 10 MB.");
  };
  registerItemList([rice]);
  const { user } = await coreSetup("/org/21/price_book", "owner", [
    "clients",
    "price_book",
  ]);
  await screen.findByText(rice.name);
  await user.click(screen.getByRole("button", { name: "Import" }));
  const dialog = await screen.findByRole("dialog", { name: "Import items" });
  await user.upload(
    within(dialog).getByLabelText(/Choose file/),
    new File(["x"], "big.csv", { type: "text/csv" }),
  );
  expect(
    await within(dialog).findByText("Choose a spreadsheet smaller than 10 MB."),
  ).toBeVisible();
  expect(
    within(dialog).queryByRole("button", { name: "Check file" }),
  ).toBeNull();
});

type ImportRowBody = {
  name: string;
  sku?: string;
  unit?: string;
  category?: string;
};

/** suggest-sku route double: the next free number per category prefix, recording every request. */
function suggestHandler(calls: (string | null)[]) {
  const next: Record<string, string> = {
    Dairy: "DAI-0007",
    Beverages: "BEV-0003",
  };
  return http.get(
    `${base}/organizations/21/items/suggest-sku`,
    ({ request }) => {
      const category = new URL(request.url).searchParams.get("category");
      calls.push(category);
      return HttpResponse.json({
        sku: (category && next[category]) || "ITM-0001",
      });
    },
  );
}

const skuSheet = [
  ["Name", "Price", "Category", "SKU", "Unit"],
  ["Milk", "1", "Dairy", "", "Litre"],
  ["Cheese", "2", "Dairy", "", "KG"],
  ["Rice", "3", "Groceries", "GRO-0009", "nos"],
  ["Tea", "1", "Beverages", "", "carton"],
  ["Widget", "4", "", "", "Bunch"],
];

test("the SKU option is off by default: no suggestion is requested and blank SKUs stay blank", async () => {
  const bodies: ImportBody[] = [];
  const calls: (string | null)[] = [];
  server.use(importHandler(bodies), suggestHandler(calls));
  const { user, dialog } = await openDialog(skuSheet);
  const option = within(dialog).getByRole("checkbox", {
    name: "Create a SKU for rows that have none",
  });
  expect(option).not.toBeChecked();
  await user.click(within(dialog).getByRole("button", { name: "Check file" }));
  await within(dialog).findByText(/Checked 5 rows: 5 new/);
  expect(calls).toEqual([]);
  expect(bodies).toHaveLength(1);
  expect((bodies[0]?.rows as ImportRowBody[]).map((r) => r.sku)).toEqual([
    undefined,
    undefined,
    "GRO-0009",
    undefined,
    undefined,
  ]);
  // Common unit words are stored as the standard short text; unknown text is kept.
  expect((bodies[0]?.rows as ImportRowBody[]).map((r) => r.unit)).toEqual([
    "ltr",
    "kg",
    "nos",
    "carton",
    "Bunch",
  ]);
});

test("creating SKUs for blank rows asks once per prefix, counts up inside the file and sends unique SKUs", async () => {
  const bodies: ImportBody[] = [];
  const calls: (string | null)[] = [];
  server.use(importHandler(bodies), suggestHandler(calls));
  const { user, dialog } = await openDialog(skuSheet);
  await user.click(
    within(dialog).getByRole("checkbox", {
      name: "Create a SKU for rows that have none",
    }),
  );
  await user.click(within(dialog).getByRole("button", { name: "Check file" }));
  await within(dialog).findByText(/Checked 5 rows: 5 new/);
  // One suggestion per prefix (Dairy twice in the file, still one request); a row with a SKU needs none.
  expect(calls.sort()).toEqual(["Beverages", "Dairy", null].sort());
  // First a plain dry run, then one with the new SKUs so the report matches what will be sent.
  expect(bodies).toHaveLength(2);
  const skus = (bodies[1]?.rows as ImportRowBody[]).map((r) => r.sku);
  expect(skus).toEqual([
    "DAI-0007",
    "DAI-0008",
    "GRO-0009",
    "BEV-0003",
    "ITM-0001",
  ]);
  expect(new Set(skus).size).toBe(skus.length);
  const table = within(dialog).getByRole("table");
  expect(within(table).getByText("DAI-0008 (generated)")).toBeVisible();
  expect(within(table).getByText("GRO-0009")).toBeVisible();

  await user.click(
    within(dialog).getByRole("button", { name: "Import 5 items" }),
  );
  await within(dialog).findByText(/Import finished: 5 items added/);
  expect(bodies.at(-1)).toMatchObject({ dry_run: false });
  expect((bodies.at(-1)?.rows as ImportRowBody[]).map((r) => r.sku)).toEqual(
    skus,
  );
});

test("a blank-SKU row that matches an existing item by name keeps matching it and gets no SKU", async () => {
  const bodies: ImportBody[] = [];
  const calls: (string | null)[] = [];
  server.use(
    importHandler(bodies, { updateNames: ["Milk"] }),
    suggestHandler(calls),
  );
  const { user, dialog } = await openDialog(skuSheet);
  await user.click(
    within(dialog).getByRole("checkbox", {
      name: "Create a SKU for rows that have none",
    }),
  );
  await user.click(within(dialog).getByRole("button", { name: "Check file" }));
  await within(dialog).findByText(/Checked 5 rows: 4 new, 1 updated/);
  const skus = (bodies.at(-1)?.rows as ImportRowBody[]).map((r) => r.sku);
  // Milk updates the existing item; Cheese is the first new Dairy row and takes the suggested number.
  expect(skus).toEqual([
    undefined,
    "DAI-0007",
    "GRO-0009",
    "BEV-0003",
    "ITM-0001",
  ]);
});

// ---------------------------------------------------------------- opening stock (inventory module)

type StockBody = {
  rows: {
    name: string;
    price_minor: number;
    opening_stock?: string;
    track_stock?: boolean;
  }[];
  dry_run: boolean;
};

/**
 * Import route double that follows the server's opening-stock rule (docs/retail-api-contract.md, "Opening stock in item import"):
 * a movement is recorded for every row with a quantity above 0, except a row that says track_stock: false, which is
 * answered with the server's own warning text. Nothing here looks at the item's name.
 */
function stockHandler(bodies: StockBody[]) {
  return http.post(
    `${base}/organizations/21/items/import`,
    async ({ request }) => {
      const body = (await request.json()) as StockBody;
      bodies.push(body);
      const withStock = body.rows
        .map((row, index) => ({ row, index }))
        .filter(({ row }) => Number(row.opening_stock ?? 0) > 0);
      const ignored = withStock.filter(({ row }) => row.track_stock === false);
      return HttpResponse.json({
        dry_run: body.dry_run,
        created: body.rows.length,
        updated: 0,
        skipped: 0,
        errors: [],
        results: body.rows.map((_, index) => ({
          index,
          action: "create",
          item_id: null,
        })),
        opening_stock_set: withStock.length - ignored.length,
        warnings: ignored.map(({ index }) => ({
          index,
          field: "opening_stock",
          message:
            "Opening stock was ignored: this row says the item does not track stock",
        })),
      });
    },
  );
}

async function openStockDialog(sheet: string[][], modules: string[]) {
  reader.read = async () => ({ Sheet1: sheet });
  registerItemList([rice]);
  const setup = await coreSetup("/org/21/price_book", "owner", modules);
  await screen.findByText(rice.name);
  await setup.user.click(screen.getByRole("button", { name: "Import" }));
  const dialog = await screen.findByRole("dialog", { name: "Import items" });
  await setup.user.upload(
    within(dialog).getByLabelText(/Choose file/),
    new File(["x"], "items.csv", { type: "text/csv" }),
  );
  await within(dialog).findByText(/Match your columns/);
  return { ...setup, dialog };
}

const stockSheet = [
  ["Name", "Price", "Opening stock", "Track stock"],
  ["Nails", "1", "40", ""],
  ["Stocked", "2", "1,200.5", "no"],
  ["Plain", "3", "", ""],
];

test("with the inventory module on, the Opening stock column is matched, previewed, sent as a decimal and counted", async () => {
  const bodies: StockBody[] = [];
  server.use(stockHandler(bodies));
  const { user, dialog } = await openStockDialog(stockSheet, [
    "clients",
    "price_book",
    "inventory",
  ]);
  expect(within(dialog).getByLabelText("Opening stock")).toHaveDisplayValue(
    "Opening stock",
  );
  await user.click(within(dialog).getByRole("button", { name: "Check file" }));
  await within(dialog).findByText(
    /Opening stock will be recorded for 1 item\./,
  );
  expect(bodies[0]?.rows).toEqual([
    { name: "Nails", price_minor: 1000, opening_stock: "40" },
    {
      name: "Stocked",
      price_minor: 2000,
      opening_stock: "1200.5",
      track_stock: false,
    },
    { name: "Plain", price_minor: 3000 },
  ]);
  const table = within(dialog).getByRole("table");
  expect(
    within(table).getByRole("columnheader", { name: "Opening stock" }),
  ).toBeVisible();
  expect(within(table).getByText("1,200.5")).toBeVisible();
  // A row that says "no" to Track stock is sent as track_stock: false, and the server's reason for ignoring its stock is shown in plain words.
  expect(
    within(table).getByText(
      "Opening stock ignored: the row says the item does not track stock",
    ),
  ).toBeVisible();

  await user.click(
    within(dialog).getByRole("button", { name: "Import 3 items" }),
  );
  await within(dialog).findByText(
    /Import finished: 3 items added, 0 updated, 0 already there\. Opening stock recorded for 1 item\./,
  );
  expect(bodies.at(-1)).toMatchObject({ dry_run: false });
});

test("a quantity with four decimals is a problem before anything is sent", async () => {
  const bodies: StockBody[] = [];
  server.use(stockHandler(bodies));
  const { dialog } = await openStockDialog(
    [
      ["Name", "Price", "Opening stock"],
      ["Nails", "1", "1.2345"],
    ],
    ["clients", "price_book", "inventory"],
  );
  await within(dialog).findByText(/1 rows found, 1 with problems/);
  expect(
    within(dialog).getByRole("button", { name: "Check file" }),
  ).toBeDisabled();
  expect(bodies).toEqual([]);
});

test("without the inventory module the column is not offered, not read, not sent", async () => {
  const bodies: StockBody[] = [];
  server.use(stockHandler(bodies));
  const { user, dialog } = await openStockDialog(stockSheet, [
    "clients",
    "price_book",
  ]);
  expect(within(dialog).queryByLabelText("Opening stock")).toBeNull();
  await user.click(within(dialog).getByRole("button", { name: "Check file" }));
  await within(dialog).findByText(/Checked 3 rows: 3 new/);
  expect(bodies[0]?.rows.some((row) => "opening_stock" in row)).toBe(false);
  expect(
    within(within(dialog).getByRole("table")).queryByRole("columnheader", {
      name: "Opening stock",
    }),
  ).toBeNull();
});

test("the template includes Opening stock only when the inventory module is on", async () => {
  const blobs: Blob[] = [];
  Object.assign(URL, {
    createObjectURL: (blob: Blob) => {
      blobs.push(blob);
      return "blob:template";
    },
    revokeObjectURL: vi.fn(),
  });
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(() => undefined);
  registerItemList([rice]);
  const { user } = await coreSetup("/org/21/price_book", "owner", [
    "clients",
    "price_book",
    "inventory",
  ]);
  await screen.findByText(rice.name);
  await user.click(screen.getByRole("button", { name: "Import" }));
  const dialog = await screen.findByRole("dialog", { name: "Import items" });
  await user.click(
    within(dialog).getByRole("button", { name: "Download CSV template" }),
  );
  const text = await blobs[0]!.text();
  expect(text.split("\r\n")[0]).toBe(
    "Name,SKU,Barcode,Unit,Category,Price,Cost,Tax rate,Track stock,Opening stock",
  );
  click.mockRestore();
  Reflect.deleteProperty(URL, "createObjectURL");
  Reflect.deleteProperty(URL, "revokeObjectURL");
});
