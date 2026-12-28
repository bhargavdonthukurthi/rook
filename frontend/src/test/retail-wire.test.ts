// @vitest-environment node
/**
 * Wire-format check between the retail frontend and the REAL retail backend.
 *
 * Every scenario drives the real adapters in src/api (items, accounts, stock, goods) through the real `ApiClient`, with
 * `fetch` replaced by a stub that answers from a JSON file under src/test/retail-wire/. Those files are produced by
 * backend/tests/retail_wire_fixtures.py, which replays this file's recorded requests (requests.json) against the real
 * FastAPI app and saves the real responses. So:
 *   - a response file that no longer parses with the frontend zod schemas fails here (the client would throw a 502), and
 *   - the request each adapter / form payload builder produces must equal requests.json, which the backend generator
 *     replays and requires to be accepted (status = `expect`), so a payload the backend would reject fails there.
 *
 * Regenerate after changing an adapter, a payload builder or a backend response:
 *   1. WIRE_RECORD=1 pnpm exec vitest run src/test/retail-wire.test.ts   (rewrites requests.json)
 *   2. cd ../backend && python tests/retail_wire_fixtures.py             (rewrites the response files)
 *   3. pnpm exec vitest run src/test/retail-wire.test.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ApiClient, type RequestContext } from "../api/client";
import { ApiError } from "../api/errors";
import { itemsApi, itemSchema, type Item, type ItemPayload } from "../api/items";
import { accountsApi } from "../api/accounts";
import { stockApi } from "../api/stock";
import { goodsApi, goodsHoldingSchema } from "../api/goods";
import { accountPaymentsApi } from "../api/account-payments";
import { priceListsApi } from "../api/price-lists";
import { salesApi } from "../api/sales";
import { documentsApi } from "../api/documents";
import { documentDraft } from "../domain/document";
import { documentPayload, toDraft } from "../features/documents/model";
import { itemFormDefaults, itemPayload, type ItemForm } from "../features/price-book/schemas";
import {
  buildImportRows,
  matchColumns,
} from "../features/price-book/import-model";
import {
  adjustmentPayload,
  openingPayload,
  paymentPayload,
  refundPayload,
  returnPayload,
  salePayload,
  returnDefaults,
  saleDefaults,
  type ReturnForm,
  type SaleForm,
} from "../features/customer-accounts/schemas";
import { emptyLine } from "../features/customer-accounts/model";
import { movementPayload, type AdjustForm } from "../features/inventory/schemas";
import {
  editPayload,
  receivePayload,
  releasePayload,
} from "../features/goods-ledger/schemas";

const DIR = "src/test/retail-wire/";
const RECORD = process.env.WIRE_RECORD === "1";

/** Sentinel ids: the generator swaps them for the real ids of the rows it creates. */
const ORG = 910000;
const CLIENT = 910001;
const ENTRY = 910002;
const ITEM = 910003;
const ITEM_PLAIN = 910004;
const GOODS = 910005;
const CLIENT_EMPTY = 910006;
const GOODS_SPARE = 910007;
const DOCUMENT = 910008;
const PRICE_LIST = 910009;
const PRICE_LIST_SPARE = 910010;
const SALE = 910011;

const context: RequestContext = {
  sessionKey: "wire",
  generation: 1,
  userId: 1,
  orgId: ORG,
};
const api = new ApiClient("http://wire.test", {
  token: () => "token",
  current: () => true,
  refresh: async () => "token",
  unauthorized: () => undefined,
});

type Recorded = {
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
  expect: number;
};
const recorded: Record<string, Recorded> = {};
let committed: Record<string, Recorded> = {};

function readJson(name: string): unknown {
  return JSON.parse(readFileSync(`${DIR}${name}.json`, "utf8"));
}

let reply: { status: number; body: unknown } = { status: 200, body: {} };
let seen: Omit<Recorded, "expect"> | null = null;

beforeAll(() => {
  if (!RECORD) committed = readJson("requests") as Record<string, Recorded>;
  vi.stubGlobal("fetch", async (input: URL, init: RequestInit) => {
    const url = new URL(input);
    seen = {
      method: init.method ?? "GET",
      path: url.pathname,
      query: Object.fromEntries(url.searchParams.entries()),
      body: typeof init.body === "string" ? JSON.parse(init.body) : null,
    };
    if (reply.status === 204) return new Response(null, { status: 204 });
    return new Response(JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "Content-Type": "application/json" },
    });
  });
});
afterAll(() => {
  vi.unstubAllGlobals();
  if (RECORD)
    writeFileSync(`${DIR}requests.json`, JSON.stringify(recorded, null, 2) + "\n");
});

/** Runs one adapter call. `expect` is the status the real backend must answer with; its body is `${name}.json`. */
async function exchange<T>(
  name: string,
  expectStatus: number,
  run: () => Promise<T>,
): Promise<{ result?: T; error?: unknown }> {
  reply = RECORD
    ? { status: expectStatus, body: expectStatus === 204 ? null : {} }
    : {
        status: expectStatus,
        body: expectStatus === 204 ? null : readJson(name),
      };
  seen = null;
  let outcome: { result?: T; error?: unknown };
  try {
    outcome = { result: await run() };
  } catch (error) {
    outcome = { error };
  }
  expect(seen, `${name} sent no request`).not.toBeNull();
  const request = { ...seen!, expect: expectStatus } as Recorded;
  if (RECORD) recorded[name] = request;
  else expect(request, `${name} request changed; re-record`).toEqual(committed[name]);
  return outcome;
}

/** Success: the adapter parsed the real response (a schema mismatch would have thrown a 502 ApiError). */
async function ok<T>(name: string, run: () => Promise<T>, status = 200): Promise<T> {
  const { result, error } = await exchange(name, status, run);
  if (RECORD) return result as T;
  if (error) throw error;
  return result as T;
}
async function fails<T>(name: string, status: number, run: () => Promise<T>): Promise<ApiError> {
  const { error } = await exchange(name, status, run);
  if (RECORD) return new ApiError(status);
  expect(error).toBeInstanceOf(ApiError);
  expect((error as ApiError).status).toBe(status);
  return error as ApiError;
}

// ---------------------------------------------------------------------------------------------------------- items

const riceForm: ItemForm = {
  ...itemFormDefaults(),
  name: "Basmati rice 5 kg",
  sku: "RICE-5",
  barcode: "8901234567890",
  unit: "bag",
  category: "Groceries",
  price_minor: 12500,
  cost_price_minor: 9800,
  tax_rate: "5",
  track_stock: true,
  reorder_level_milli: 5000,
};
const plainForm: ItemForm = {
  ...itemFormDefaults(),
  name: "Carrier bag",
  unit: "each",
  price_minor: 10,
};
const currentRice: Item = itemSchema.parse({
  id: ITEM,
  name: "Basmati rice 5 kg",
  sku: "RICE-5",
  barcode: "8901234567890",
  unit: "bag",
  category: "Groceries",
  price_minor: 12500,
  cost_price_minor: 9800,
  tax_rate: 5,
  track_stock: true,
  reorder_level_milli: 5000,
  archived_at: null,
  stock_on_hand_milli: null,
  meta_json: { keep: 1 },
  created_at: null,
  updated_at: null,
});

const headers = ["Name", "SKU", "Barcode", "Unit", "Category", "Price", "Cost", "Tax rate", "Track stock"];
const importRows = buildImportRows(
  [
    ["Basmati rice 5 kg", "RICE-5", "8901234567890", "bag", "Groceries", "13.00", "9.80", "5", "yes"],
    // The Track stock cell is blank: an explicit "no" is now sent as track_stock: false (covered in import-model.test.ts), which this
    // recorded request does not have; re-record the wire fixtures to add it.
    ["Green tea", "TEA-1", "", "box", "Beverages", "4.50", "", "", ""],
    ["Salt 1 kg", "SALT-1", "", "", "Groceries", "0.80", "0.50", "0", "yes"],
  ],
  matchColumns(headers),
  "USD",
);
const importPayloads = importRows.map((row) => row.payload as ItemPayload);
// Same SKU twice in one file: the server reports a row error (dry run) and refuses to commit (422).
const duplicateSku: ItemPayload[] = [
  { name: "Soap A", price_minor: 300, sku: "SOAP-1" },
  { name: "Soap B", price_minor: 350, sku: "soap-1" },
];

describe("price book wire format", () => {
  it("lists, looks up and reads items", async () => {
    const list = await ok("items-list", () =>
      itemsApi.list(api, context, { q: "rice", category: "Groceries", trackStock: true, limit: 50, offset: 0 }),
    );
    if (!RECORD) {
      expect(list.total).toBeGreaterThan(0);
      const rice = list.data[0]!;
      expect(rice.sku).toBe("RICE-5");
      expect(rice.track_stock).toBe(true);
      expect(rice.stock_on_hand_milli).toBe(6500);
      expect(rice.cost_price_minor).toBe(980); // the import file said 9.80
      expect(rice.price_minor).toBe(1300);
      expect(rice.reorder_level_milli).toBe(5000);
    }
    const low = await ok("items-list-low", () =>
      itemsApi.list(api, context, { stock: "low", limit: 50, offset: 0 }),
    );
    if (!RECORD) expect(low.data.every((item) => item.track_stock)).toBe(true);
    const bySku = await ok("items-exact-sku", () => itemsApi.exact(api, context, { sku: "RICE-5" }));
    if (!RECORD) expect(bySku.data.map((item) => item.sku)).toEqual(["RICE-5"]);
    const byBarcode = await ok("items-exact-barcode-archived", () =>
      itemsApi.exact(api, context, { barcode: "6001", archived: true }),
    );
    if (!RECORD) expect(byBarcode.data[0]?.archived_at).toBeTruthy();
    const categories = await ok("items-categories", () => itemsApi.categories(api, context));
    if (!RECORD) expect(categories).toContain("Groceries");
    const one = await ok("items-get", () => itemsApi.get(api, context, ITEM));
    if (!RECORD) expect(one.name).toBe("Basmati rice 5 kg");
  });

  it("creates, updates, archives, restores and deletes", async () => {
    const created = await ok("items-create", () =>
      itemsApi.save(api, context, itemPayload(riceForm, undefined, true)),
    );
    if (!RECORD) {
      expect(created.price_minor).toBe(12500);
      expect(created.tax_rate).toBe(5);
      expect(created.unit).toBe("bag");
    }
    const bare = await ok("items-create-plain", () =>
      itemsApi.save(api, context, itemPayload(plainForm, undefined, true)),
    );
    if (!RECORD) {
      expect(bare.sku).toBeNull();
      expect(bare.cost_price_minor).toBeNull();
      expect(bare.tax_rate).toBeNull();
    }
    const updated = await ok("items-update", () =>
      itemsApi.save(
        api,
        context,
        itemPayload({ ...riceForm, price_minor: 13000 }, currentRice, true),
        ITEM,
      ),
    );
    if (!RECORD) expect(updated.price_minor).toBe(13000);
    const archived = await ok("items-archive", () => itemsApi.archive(api, context, ITEM));
    if (!RECORD) expect(archived.archived_at).toBeTruthy();
    const restored = await ok("items-restore", () => itemsApi.restore(api, context, ITEM));
    if (!RECORD) expect(restored.archived_at).toBeNull();
    await ok("items-delete", () => itemsApi.remove(api, context, ITEM_PLAIN), 204);
  });

  it("explains a SKU conflict and an undeletable item", async () => {
    const conflict = await fails("items-create-409", 409, () =>
      itemsApi.save(api, context, itemPayload(riceForm, undefined, true)),
    );
    if (!RECORD) expect(conflict.message).toMatch(/already used by another item$/);
    const blocked = await fails("items-delete-409", 409, () => itemsApi.remove(api, context, ITEM));
    if (!RECORD) expect(blocked.message).toContain("archive it instead");
  });

  it("imports: dry run, row errors, refused commit and commit", async () => {
    const dry = await ok("items-import-dry-run", () =>
      itemsApi.importBatch(api, context, importPayloads, { dryRun: true, onDuplicate: "update" }),
    );
    if (!RECORD) {
      expect(dry.dry_run).toBe(true);
      expect([dry.created, dry.updated, dry.skipped]).toEqual([2, 1, 0]);
      expect(dry.errors).toEqual([]);
      expect(dry.results.map((r) => r.action)).toEqual(["update", "create", "create"]);
      expect(typeof dry.results[0]?.item_id).toBe("number"); // matched an existing item
      expect(dry.results[1]?.item_id ?? null).toBeNull(); // nothing exists yet
    }
    const bad = await ok("items-import-dry-run-errors", () =>
      itemsApi.importBatch(api, context, duplicateSku, { dryRun: true, onDuplicate: "update" }),
    );
    if (!RECORD) {
      expect(bad.errors.length).toBeGreaterThan(0);
      expect(bad.errors[0]).toMatchObject({ index: 1, field: "sku" });
      expect(bad.errors[0]?.message).toBeTruthy();
      expect(bad.results[1]?.action).toBe("error");
    }
    const refused = await fails("items-import-422", 422, () =>
      itemsApi.importBatch(api, context, duplicateSku, { dryRun: false, onDuplicate: "update" }),
    );
    if (!RECORD) {
      // The 422 body carries the report under `detail`; ApiError drops it, so the dialog re-checks with a dry run
      // (the "items-import-dry-run-errors" exchange above) to learn which rows are at fault.
      expect(refused.fieldErrors).toEqual({});
      expect(refused.message).toBe("Check the highlighted information.");
      const body = readJson("items-import-422") as { detail: { errors: unknown[]; dry_run: boolean } };
      expect(body.detail.dry_run).toBe(false);
      expect(body.detail.errors.length).toBe(bad.errors.length);
    }
    const done = await ok("items-import-commit", () =>
      itemsApi.importBatch(api, context, importPayloads, { dryRun: false, onDuplicate: "update" }),
    );
    if (!RECORD) {
      expect(done.dry_run).toBe(false);
      expect([done.created, done.updated]).toEqual([2, 1]);
      expect(done.results.every((r) => typeof r.item_id === "number")).toBe(true);
    }
  });
});

// ------------------------------------------------------------------------------------------------ customer accounts

const line = (description: string, quantityMilli: number, price: number, itemId: number | null = null) => ({
  ...emptyLine(),
  description,
  quantity_milli: quantityMilli,
  unit_price_minor: price,
  item_id: itemId,
  picked_name: itemId === null ? "" : description,
});
const baseSale: SaleForm = {
  ...saleDefaults("2026-02-01", "2026-03-03"),
  note: "weekly shop",
  // 33.333 kg: a three-decimal quantity must survive the float round trip.
  lines: [line("Basmati rice 5 kg", 2500, 399, ITEM), line("Delivery", 1000, 12000), line("Loose tea", 33333, 150)],
};
const baseReturn: ReturnForm = {
  ...returnDefaults("2026-02-20"),
  lines: [line("Basmati rice 5 kg", 1000, 399, ITEM)],
};

describe("customer accounts wire format", () => {
  it("lists accounts and builds statements", async () => {
    const list = await ok("accounts-list", () =>
      accountsApi.list(api, context, { q: "rav", only_owing: true, limit: 50, offset: 0 }),
    );
    if (!RECORD) {
      expect(list.data[0]).toMatchObject({ name: "Ravi", balance_minor: expect.any(Number) });
      expect(list.summary.customers_owing).toBeGreaterThan(0);
      expect(list.summary.total_owed_minor).toBeGreaterThan(0);
    }
    const full = await ok("accounts-statement-all", () => accountsApi.statement(api, context, CLIENT, {}));
    if (!RECORD) {
      // No range asked for: from/to echo null, and every entry carries its derived settlement fields.
      expect(full.from).toBeNull();
      expect(full.to).toBeNull();
      const sale = full.entries.find((e) => e.entry_type === "SALE" && e.status === "active")!;
      expect(sale.settlement).not.toBeNull();
      expect(sale.lines[0]?.coverage).toMatch(/covered|partial|open/);
      const payment = full.entries.find((e) => e.entry_type === "PAYMENT")!;
      expect(payment.settles.length).toBeGreaterThan(0);
      expect(full.entries.some((e) => e.status === "void")).toBe(true);
      expect(full.summary.total_sales_minor).toBeGreaterThan(0);
    }
    const ranged = await ok("accounts-statement-range", () =>
      accountsApi.statement(api, context, CLIENT, { from: "2026-02-01", to: "2026-02-28" }),
    );
    if (!RECORD) {
      expect(ranged.from).toBe("2026-02-01");
      expect(ranged.to).toBe("2026-02-28");
      expect(ranged.opening_balance_minor).toBeGreaterThanOrEqual(0);
    }
    const walkInStatement = await ok("accounts-statement-empty", () =>
      accountsApi.statement(api, context, CLIENT_EMPTY, {}),
    );
    if (!RECORD) {
      expect(walkInStatement.entries).toEqual([]);
      expect(walkInStatement.client.phone).toBe("");
      expect(walkInStatement.client.email).toBe("");
    }
    const preview = await ok("accounts-preview", () => accountsApi.preview(api, context, CLIENT, 7000));
    if (!RECORD) {
      expect(preview.amount_minor).toBe(7000);
      expect(preview.settles.length).toBeGreaterThan(0);
      expect(preview.settles[0]?.remaining_after_minor).toEqual(expect.any(Number));
    }
  });

  it("records sales, payments and returns", async () => {
    const credit = await ok("accounts-sale", () =>
      accountsApi.recordSale(api, context, CLIENT, salePayload(baseSale)),
    );
    if (!RECORD) {
      expect(credit.payment).toBeNull();
      expect(credit.sale.lines).toHaveLength(3);
      expect(credit.sale.lines[2]).toMatchObject({ quantity: 33.333, amount_minor: 5000 });
      expect(credit.sale.lines[0]).toMatchObject({ quantity: 2.5, item_id: expect.any(Number), amount_minor: 998 });
      expect(credit.sale.settlement).toBe("open");
    }
    const cash = await ok("accounts-sale-cash", () =>
      accountsApi.recordSale(
        api,
        context,
        CLIENT,
        salePayload({ ...baseSale, paid_now_minor: 2500, method: "upi", reference_no: "S-CASH-1", due_date: "" }),
      ),
    );
    if (!RECORD) {
      expect(cash.payment?.entry_type).toBe("PAYMENT");
      expect(cash.payment?.method).toBe("upi");
      expect(cash.sale.related_entry_id).toBe(cash.payment?.id);
      expect(cash.payment?.settles).toHaveLength(1);
    }
    const total = await ok("accounts-sale-total", () =>
      accountsApi.recordSale(
        api,
        context,
        CLIENT,
        salePayload({ ...baseSale, mode: "total", lines: [], amount_minor: 5000, note: "" }),
      ),
    );
    if (!RECORD) {
      expect(total.sale.lines).toEqual([]);
      expect(total.sale.amount_minor).toBe(5000);
    }
    const payment = await ok("accounts-payment", () =>
      accountsApi.recordPayment(
        api,
        context,
        CLIENT,
        paymentPayload({ entry_date: "2026-02-10", amount_minor: 7000, method: "cash", note: "part payment" }),
      ),
    );
    if (!RECORD) {
      expect(payment.direction).toBe("CREDIT");
      expect(payment.settles.length).toBeGreaterThan(0);
      expect(payment.settlement).toBeNull();
    }
    const returned = await ok("accounts-return", () =>
      accountsApi.recordReturn(api, context, CLIENT, returnPayload(baseReturn)),
    );
    if (!RECORD) {
      expect(returned.refund).toBeNull();
      expect(returned.return.entry_type).toBe("RETURN");
    }
    const refunded = await ok("accounts-return-refund", () =>
      accountsApi.recordReturn(
        api,
        context,
        CLIENT,
        returnPayload({ ...baseReturn, refund_now: true, refund_method: "cash", note: "damaged" }),
      ),
    );
    if (!RECORD) {
      expect(refunded.refund?.entry_type).toBe("REFUND");
      expect(refunded.return.related_entry_id).toBe(refunded.refund?.id);
    }
  });

  it("records opening balances, adjustments, refunds, voids and the walk-in customer", async () => {
    const opening = await ok("accounts-opening", () =>
      accountsApi.setOpeningBalance(
        api,
        context,
        CLIENT,
        openingPayload({ entry_date: "2026-01-01", amount_minor: 15000, due_date: "2026-01-31", note: "carried over" }),
      ),
    );
    if (!RECORD) expect(opening.entry_type).toBe("OPENING");
    const adjustment = await ok("accounts-adjustment", () =>
      accountsApi.recordAdjustment(
        api,
        context,
        CLIENT,
        adjustmentPayload({ entry_date: "2026-02-15", direction: "CREDIT", amount_minor: 300, note: "rounding" }),
      ),
    );
    if (!RECORD) expect(adjustment.direction).toBe("CREDIT");
    const refund = await ok("accounts-refund", () =>
      accountsApi.recordRefund(
        api,
        context,
        CLIENT,
        refundPayload({ entry_date: "2026-02-21", amount_minor: 500, method: "bank", note: "" }),
      ),
    );
    if (!RECORD) expect(refund.entry_type).toBe("REFUND");
    const voided = await ok("accounts-void", () =>
      accountsApi.voidEntry(api, context, ENTRY, "entered by mistake"),
    );
    if (!RECORD) {
      expect(voided.status).toBe("void");
      expect(voided.void_reason).toBe("entered by mistake");
      expect(voided.voided_at).toBeTruthy();
    }
    const walkIn = await ok("accounts-walk-in", () => accountsApi.walkIn(api, context));
    if (!RECORD) expect(walkIn.client_id).toBeGreaterThan(0);
  });

  it("explains business-rule conflicts", async () => {
    const second = await fails("accounts-opening-409", 409, () =>
      accountsApi.setOpeningBalance(
        api,
        context,
        CLIENT,
        openingPayload({ entry_date: "2026-01-01", amount_minor: 100, due_date: "", note: "" }),
      ),
    );
    if (!RECORD) expect(second.message).toContain("void it first");
    const again = await fails("accounts-void-409", 409, () =>
      accountsApi.voidEntry(api, context, ENTRY, "again"),
    );
    if (!RECORD) expect(again.message).toBe("This entry is already void");
    const over = await fails("accounts-sale-422", 422, () =>
      accountsApi.recordSale(
        api,
        context,
        CLIENT,
        salePayload({ ...baseSale, mode: "total", lines: [], amount_minor: 1000, paid_now_minor: 2000, method: "cash" }),
      ),
    );
    if (!RECORD) expect(over.message).toBe("paid_now_minor cannot be more than the sale total");
    const invalid = await fails("accounts-payment-422", 422, () =>
      accountsApi.recordPayment(api, context, CLIENT, {
        entry_date: "2026-02-10",
        amount_minor: 0,
        method: "cash",
      }),
    );
    if (!RECORD) expect(invalid.fieldErrors).toHaveProperty("amount_minor");
  });
});

// ------------------------------------------------------------------------------------- invoices with price-book lines

describe("invoice lines picked from the price book", () => {
  const draft = documentDraft({
    orgId: ORG,
    clientId: CLIENT,
    kind: "invoice",
    reference: "INV-WIRE-1",
    clientName: "Ravi",
    status: "approved",
    issueDate: "2026-02-12",
    dueDate: "2026-03-12",
    items: [
      { description: "Basmati rice 5 kg", quantity: 2, unitPrice: 13, type: "standard", itemId: ITEM },
      { description: "Delivery", quantity: 1, unitPrice: 5, type: "standard" },
    ],
  });

  it("keeps the item link through save, and the issued invoice moves stock", async () => {
    const saved = await ok("documents-invoice-create", () =>
      documentsApi.save(api, context, documentPayload(draft)),
    );
    if (!RECORD) {
      const back = toDraft(saved, "");
      expect(back.items[0]?.itemId).toEqual(expect.any(Number));
      expect(back.items[1]?.itemId).toBeUndefined();
      expect(saved.status).toBe("approved");
    }
    const voided = await ok("documents-invoice-void", () =>
      documentsApi.status(api, context, DOCUMENT, "void"),
    );
    if (!RECORD) expect(voided.status).toBe("void");
  });
});

// ------------------------------------------------------------------------------------------------------- inventory

const stockIn: AdjustForm = {
  reason: "purchase",
  direction: "in",
  quantity_milli: 10000,
  unit_cost_minor: 9800,
  note: "supplier delivery",
  movement_date: "2026-02-02",
};

describe("inventory wire format", () => {
  it("lists, records and summarises stock", async () => {
    const recordedMovement = await ok("stock-record", () =>
      stockApi.record(api, context, movementPayload(ITEM, stockIn)),
    );
    if (!RECORD) {
      expect(recordedMovement.quantity_milli).toBe(10000);
      expect(recordedMovement.reason).toBe("purchase");
      expect(recordedMovement.item_name).toBe("Basmati rice 5 kg");
      expect(recordedMovement.unit_cost_minor).toBe(9800);
    }
    const out = await ok("stock-record-out", () =>
      stockApi.record(
        api,
        context,
        movementPayload(ITEM, { ...stockIn, reason: "adjustment", direction: "out", quantity_milli: 500, note: "", unit_cost_minor: null }),
      ),
    );
    if (!RECORD) expect(out.quantity_milli).toBe(-500);
    const all = await ok("stock-movements", () =>
      stockApi.movements(api, context, { item_id: ITEM, reason: "", date_from: "2026-01-01", date_to: "2026-12-31", limit: 50, offset: 0 }),
    );
    if (!RECORD) {
      expect(all.total).toBeGreaterThan(1);
      expect(all.data.map((m) => m.reason)).toContain("sale");
      expect(
        all.data.filter((m) => m.reason === "sale").map((m) => m.reference_type),
      ).toEqual(["document", "account_entry", "account_entry"]);
      expect(all.data.map((m) => m.reason)).toContain("void_restore");
    }
    const purchases = await ok("stock-movements-purchase", () =>
      stockApi.movements(api, context, { reason: "purchase", limit: 50, offset: 0 }),
    );
    if (!RECORD) expect(purchases.data.every((m) => m.reason === "purchase")).toBe(true);
    const summary = await ok("stock-summary", () => stockApi.summary(api, context));
    if (!RECORD) {
      expect(summary.tracked_items).toBeGreaterThan(0);
      expect(summary.stock_value_minor).toBeGreaterThan(0);
    }
  });

  it("refuses stock for an item that does not track it", async () => {
    const error = await fails("stock-record-422", 422, () =>
      stockApi.record(api, context, movementPayload(ITEM_PLAIN, { ...stockIn, reason: "opening", unit_cost_minor: null })),
    );
    if (!RECORD) expect(error.message).toContain("does not track stock");
  });
});

// ------------------------------------------------------------------------------------------------------ goods ledger

describe("goods ledger wire format", () => {
  it("receives, releases, edits, lists and deletes", async () => {
    const received = await ok("goods-receive", () =>
      goodsApi.receive(
        api,
        context,
        receivePayload({
          client_id: String(CLIENT),
          description: "Basmati rice sack",
          quantity_milli: 10000,
          unit: "kg",
          entry_date: "2026-02-01",
          ticket_ref: "T-1",
          note: "left at the counter",
        }),
      ),
    );
    if (!RECORD) {
      expect(received).toMatchObject({ direction: "IN", status: "held", held_milli: 10000, released_milli: 0, releases: [] });
      expect(received.client_name).toBe("Ravi");
    }
    const released = await ok("goods-release", () =>
      goodsApi.release(api, context, GOODS, releasePayload({ quantity_milli: 4000, entry_date: "2026-02-05", note: "collected" })),
    );
    if (!RECORD) {
      expect(released.status).toBe("partially_released");
      expect(released.held_milli).toBe(6000);
      expect(released.releases[0]).toMatchObject({ parent_entry_id: expect.any(Number), quantity_milli: 4000 });
    }
    const holding = goodsHoldingSchema.parse(
      RECORD ? { id: 1, client_id: 1, description: "x", quantity_milli: 1, entry_date: "2026-01-01", released_milli: 0, held_milli: 1, status: "held", releases: [] } : readJson("goods-release"),
    );
    const edited = await ok("goods-update", () =>
      goodsApi.update(api, context, GOODS, editPayload(
        { description: holding.description, unit: holding.unit, ticket_ref: "T-9", note: "moved to the back" },
        holding,
      )),
    );
    if (!RECORD) {
      expect(edited.ticket_ref).toBe("T-9");
      expect(edited.releases).toHaveLength(1);
    }
    const list = await ok("goods-list", () =>
      goodsApi.list(api, context, { clientId: CLIENT, status: "held", q: "rice", limit: 50, offset: 0 }),
    );
    if (!RECORD) {
      expect(list.data[0]?.id).toEqual(expect.any(Number));
      expect(list.total).toBe(1);
    }
    const everything = await ok("goods-list-all", () =>
      goodsApi.list(api, context, { status: "all", limit: 50, offset: 0 }),
    );
    if (!RECORD) expect(everything.data.length).toBeGreaterThanOrEqual(list.data.length);
    const summary = await ok("goods-summary", () => goodsApi.summary(api, context));
    if (!RECORD) {
      expect(summary.total_open_holdings).toBe(1);
      expect(summary.data[0]).toMatchObject({ client_name: "Ravi", open_holdings: 1 });
      expect(summary.data[0]?.held_lines).toEqual([{ description: "Basmati rice sack", unit: "kg", held_milli: 6000 }]);
    }
    await ok("goods-remove", () => goodsApi.remove(api, context, GOODS_SPARE), 204);
  });

  it("explains the goods conflicts", async () => {
    const over = await fails("goods-release-409", 409, () =>
      goodsApi.release(api, context, GOODS, { quantity_milli: 9000 }),
    );
    if (!RECORD) expect(over.message).toBe("Cannot release 9000: only 6000 is still held");
    const locked = await fails("goods-update-409", 409, () =>
      goodsApi.update(api, context, GOODS, { description: "Other goods" }),
    );
    if (!RECORD) expect(locked.message).toContain("cannot change once goods have been released");
    const undeletable = await fails("goods-remove-409", 409, () => goodsApi.remove(api, context, GOODS));
    if (!RECORD) expect(undeletable.message).toContain("delete the releases first");
  });
});

// -------------------------------------------------------------------------- overview, payments list and SKU suggestion

describe("retail dashboard, money received and SKU wire format", () => {
  it("suggests the next free SKU for a category", async () => {
    const suggestion = await ok("items-suggest-sku", () =>
      itemsApi.suggestSku(api, context, { category: "Groceries", name: "Basmati rice 5 kg" }),
    );
    if (!RECORD) expect(suggestion.sku).toMatch(/^GRO-\d{4}$/);
  });

  it("reads the customer accounts overview", async () => {
    const overview = await ok("accounts-overview", () => accountsApi.getOverview(api, context, 30));
    if (!RECORD) {
      expect(overview.trend).toHaveLength(30);
      expect(overview.totals).not.toBeNull();
      expect(overview.totals!.owed_minor).toBeGreaterThan(0);
      // "Today" is pinned to 2026-03-01 by the generator and the scenario's sales are dated in February.
      expect(overview.as_of).toBe("2026-03-01");
      expect(overview.totals!.customers_owing).toBeGreaterThan(0);
      expect(overview.top_debtors[0]?.name).toBe("Ravi");
      expect(overview.recent.length).toBeGreaterThan(0);
    }
  });

  it("lists money received through customer accounts, with and without filters", async () => {
    const all = await ok("accounts-payments", () =>
      accountPaymentsApi.list(api, context, { limit: 50, offset: 0 }),
    );
    if (!RECORD) {
      expect(all.total).toBeGreaterThan(1);
      expect(all.data.every((row) => row.client_name === "Ravi")).toBe(true);
      // A cash sale's linked payment is listed too, with the sale as its related entry.
      expect(all.data.some((row) => row.related_entry_id !== null)).toBe(true);
      expect(all.data.some((row) => row.settles.length > 0)).toBe(true);
    }
    const filtered = await ok("accounts-payments-filtered", () =>
      accountPaymentsApi.list(api, context, {
        method: "upi",
        q: "rav",
        date_from: "2026-02-01",
        date_to: "2026-02-28",
        limit: 50,
        offset: 0,
      }),
    );
    if (!RECORD) {
      expect(filtered.data.length).toBeGreaterThan(0);
      expect(filtered.data.every((row) => row.method.toLowerCase() === "upi")).toBe(true);
    }
  });
});

// ------------------------------------------------------------------------------------------------------ price lists

describe("price lists wire format", () => {
  it("creates, renames, prices, assigns, archives, restores and deletes", async () => {
    const created = await ok("price-lists-create", () =>
      priceListsApi.create(api, context, { name: "Wholesale", description: "Trade customers" }),
    );
    if (!RECORD) {
      expect(created).toMatchObject({ name: "Wholesale", item_count: 0, assigned_customer_count: 0, archived_at: null });
    }
    const renamed = await ok("price-lists-update", () =>
      priceListsApi.update(api, context, PRICE_LIST, { name: "Wholesale trade", description: "Trade customers" }),
    );
    if (!RECORD) expect(renamed.name).toBe("Wholesale trade");
    const one = await ok("price-lists-get", () => priceListsApi.get(api, context, PRICE_LIST));
    if (!RECORD) expect(one.name).toBe("Wholesale trade");

    // Bulk prices: a dry run reports what would change, a refused commit writes nothing, a commit saves.
    const rows = [{ item_id: ITEM, price_minor: 11000 }];
    const dry = await ok("price-lists-items-dry-run", () =>
      priceListsApi.updateItems(api, context, PRICE_LIST, rows, { dryRun: true }),
    );
    if (!RECORD) {
      expect(dry).toMatchObject({ dry_run: true, created: 1, updated: 0, removed: 0, errors: [] });
      expect(dry.results[0]).toMatchObject({ index: 0, action: "create" });
    }
    await fails("price-lists-items-422", 422, () =>
      priceListsApi.updateItems(api, context, PRICE_LIST, [...rows, { sku: "NO-SUCH-SKU", price_minor: 100 }], {
        dryRun: false,
      }),
    );
    const saved = await ok("price-lists-items-commit", () =>
      priceListsApi.updateItems(api, context, PRICE_LIST, rows, { dryRun: false }),
    );
    if (!RECORD) expect(saved).toMatchObject({ dry_run: false, created: 1, errors: [] });
    const items = await ok("price-lists-items", () =>
      priceListsApi.items(api, context, PRICE_LIST, { only_overridden: true, limit: 50, offset: 0 }),
    );
    if (!RECORD) {
      expect(items.total).toBe(1);
      expect(items.data[0]).toMatchObject({ price_minor: 11000, effective_price_minor: 11000, source: "list" });
      expect(items.data[0]?.base_price_minor).toBeGreaterThan(0);
    }
    const priced = await ok("items-list-priced", () =>
      itemsApi.list(api, context, { q: "rice", priceListId: PRICE_LIST, limit: 50, offset: 0 }),
    );
    if (!RECORD) expect(priced.data[0]).toMatchObject({ effective_price_minor: 11000, price_source: "list" });

    const assigned = await ok("price-lists-assign", () => priceListsApi.assign(api, context, CLIENT, PRICE_LIST));
    if (!RECORD) expect(assigned).toMatchObject({ price_list_name: "Wholesale trade", price_list_archived: false });
    const assignments = await ok("price-lists-assignments", () =>
      priceListsApi.assignments(api, context, { price_list_id: PRICE_LIST, limit: 50, offset: 0 }),
    );
    if (!RECORD) {
      expect(assignments.total).toBe(1);
      expect(assignments.data[0]?.client_name).toBe("Ravi");
    }
    const blocked = await fails("price-lists-delete-409", 409, () => priceListsApi.remove(api, context, PRICE_LIST));
    if (!RECORD) expect(blocked.message).toContain("assigned to customers");
    const archived = await ok("price-lists-archive", () => priceListsApi.archive(api, context, PRICE_LIST));
    if (!RECORD) expect(archived.archived_at).toBeTruthy();
    const restored = await ok("price-lists-restore", () => priceListsApi.restore(api, context, PRICE_LIST));
    if (!RECORD) expect(restored.archived_at).toBeNull();
    const listed = await ok("price-lists-list", () =>
      priceListsApi.list(api, context, { include_archived: true, limit: 50, offset: 0 }),
    );
    if (!RECORD) {
      expect(listed.data.map((list) => list.name)).toEqual(expect.arrayContaining(["Staff", "Wholesale trade"]));
      expect(listed.data.find((list) => list.name === "Wholesale trade")).toMatchObject({
        item_count: 1,
        assigned_customer_count: 1,
      });
    }
    const unassigned = await ok("price-lists-unassign", () => priceListsApi.assign(api, context, CLIENT, null));
    if (!RECORD) expect(unassigned.price_list_id).toBeNull();
    await ok("price-lists-delete", () => priceListsApi.remove(api, context, PRICE_LIST_SPARE), 204);
  });
});

// ------------------------------------------------------------------------------------------------------------ sales

describe("sales register wire format", () => {
  it("lists the register, summarises a range and reads one sale", async () => {
    const list = await ok("sales-list", () =>
      salesApi.list(api, context, { status: "unpaid", sort: "amount_desc", include_void: false, limit: 50, offset: 0 }),
    );
    if (!RECORD) {
      expect(list.total).toBeGreaterThan(0);
      expect(list.data[0]).toMatchObject({ client_name: "Ravi", status: "unpaid" });
    }
    const everything = await ok("sales-list-all", () =>
      salesApi.list(api, context, {
        q: "ravi",
        date_from: "2026-02-01",
        date_to: "2026-02-28",
        include_void: true,
        limit: 50,
        offset: 0,
      }),
    );
    if (!RECORD) expect(everything.total).toBeGreaterThanOrEqual(list.total);
    const summary = await ok("sales-summary", () =>
      salesApi.summary(api, context, { date_from: "2026-02-01", date_to: "2026-02-28" }),
    );
    if (!RECORD) {
      expect(summary.sales_count).toBeGreaterThan(0);
      expect(summary.sales_total_minor).toBeGreaterThan(0);
      expect(summary.by_day.length).toBeGreaterThan(0);
      expect(summary.top_customers[0]?.name).toBe("Ravi");
    }
    const sale = await ok("sales-detail", () => salesApi.get(api, context, SALE));
    if (!RECORD) {
      expect(sale.lines).toHaveLength(3);
      expect(sale.client_name).toBe("Ravi");
      expect(sale.lines[0]).toMatchObject({ description: "Basmati rice 5 kg", quantity: 2.5 });
    }
  });
});
