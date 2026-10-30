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
  options: { refuse?: (body: ImportBody) => boolean } = {},
) {
  return http.post(
    `${base}/organizations/21/items/import`,
    async ({ request }) => {
      const body = (await request.json()) as ImportBody;
      bodies.push(body);
      const errors = body.rows.flatMap((row, index) =>
        row.sku === "BAD"
          ? [{ index, field: "sku", message: "SKU is invalid" }]
          : [],
      );
      const results = body.rows.map((row, index) => ({
        index,
        action: errors.some((e) => e.index === index)
          ? ("error" as const)
          : row.sku === "RICE-5"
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
    /Import finished: 1 created, 1 updated, 0 skipped/,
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
    /Checked 3 rows: 1 new, 0 updated, 0 skipped, 2 with problems/,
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
  await within(dialog).findByText(/Import finished: 1 created/);
  expect(bodies.at(-1)).toMatchObject({ dry_run: false });
  expect(bodies.at(-1)?.rows.map((r) => r.name)).toEqual(["Good"]);
});

test("files over 500 rows go in batches; a refused batch writes nothing and is reported with its rows", async () => {
  const bodies: ImportBody[] = [];
  let commits = 0;
  server.use(
    importHandler(bodies, {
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
  await within(dialog).findByText(/The import stopped\. 500 created/);
  const committed = bodies.filter((b) => !b.dry_run);
  expect(committed.map((b) => b.rows.length)).toEqual([500, 500]);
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
