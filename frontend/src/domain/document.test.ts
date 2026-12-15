import { expect, it } from "vitest";
import {
  dateOnly,
  documentDraft,
  draftToJson,
  draftFromJson,
  itemsJson,
  documentBreakdown,
} from "./document";
import { customTable } from "./custom-table";
import { DraftStore, draftKey } from "./draft-store";
const scope = { userId: 7, orgId: 1, kind: "invoice" as const, documentId: 9 };
const full = () =>
  documentDraft({
    id: 9,
    orgId: 1,
    kind: "invoice",
    issueDate: "2026-03-01",
    dueDate: "2026-03-31",
    reference: "INV-9",
    currencyCode: "KWD",
    clientId: 11,
    projectId: 3,
    clientName: "Client",
    clientEmail: "ap@example.test",
    clientAddress: "1 Main",
    notes: "Thanks",
    taxPercent: 5,
    items: [
      { description: "survey", quantity: 2.5, unitPrice: 100, type: "flatFee" },
    ],
    project: "Tower",
    paymentTerms: "Net30",
    bankDetails: "IBAN1",
    subject: "Phase2",
    salutation: "Dear Client",
    metaJson: {
      currency: "KWD",
      custom_fields: [{ label: "PO", value: "42" }],
      unknown: { kept: true },
    },
    isCustomTable: true,
    customTable: customTable({
      headers: ["Item", "Qty", "Rate", "Amount"],
      rows: [
        ["Wall", "2", "50", ""],
        ["Section", "<<", "<<", "<<"],
      ],
      amountColumnIndex: 3,
      quantityColumnIndex: 1,
      rateColumnIndex: 2,
    }),
    additionalTables: [
      customTable({
        headers: ["A", "Amount"],
        rows: [["x", "1.234"]],
        amountColumnIndex: 1,
      }),
    ],
    retentionPercent: 10,
    retentionReleaseDate: "2027-03-01",
    discountValue: 3,
    discountIsPercent: false,
    shippingCharges: 4,
    adjustment: -2,
    roundOff: 0.5,
    storageKey: "a/b.pdf",
  });
it("uses validated Gregorian date-only fields without timezone conversion", () => {
  expect(dateOnly("2024-02-29")).toBe("2024-02-29");
  for (const value of [
    "2023-02-29",
    "2026-04-31",
    "2026-13-01",
    "2026-03-01T00:00:00Z",
    "2026-1-1",
  ])
    expect(() => dateOnly(value)).toThrow();
  expect(() =>
    documentDraft({ orgId: 1, kind: "invoice", issueDate: "2026-02-30" }),
  ).toThrow();
});
it("round-trips every editable field, source serialization/defaults and unknown metadata", () => {
  const original = full(),
    restored = draftFromJson(JSON.parse(JSON.stringify(draftToJson(original))));
  expect(restored).toEqual(original);
  expect(restored.metaJson.unknown).toEqual({ kept: true });
  expect(JSON.parse(itemsJson(restored))).toMatchObject({
    isCustomTable: true,
    centerMergedCells: true,
    additionalTables: [{ headers: ["A", "Amount"] }],
  });
  expect(documentBreakdown(restored)).toMatchObject({
    subtotal: 101234,
    discount: 3000,
    net: 98234,
    tax: 4912,
    total: 105646,
    retention: 10565,
    balance: 95081,
  });
  expect(
    documentDraft({ orgId: 1, kind: "quote", issueDate: "2026-03-01" })
      .showSubtotal,
  ).toBe(false);
  expect(
    documentDraft({ orgId: 1, kind: "invoice", issueDate: "2026-03-01" })
      .showSubtotal,
  ).toBe(true);
});
it("isolates recovery by user, tenant, kind and document, with stale drafts never auto-restored", () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => {
      values.set(k, v);
    },
    removeItem: (k: string) => {
      values.delete(k);
    },
  };
  let current = true;
  const store = new DraftStore(storage, scope, () => current);
  expect(store.save(full(), "base", new Date("2026-03-01T09:30:00Z"))).toBe(
    true,
  );
  expect(store.load("base")).toMatchObject({
    status: "ready",
    entry: {
      savedAt: "2026-03-01T09:30:00.000Z",
      draft: { reference: "INV-9" },
    },
  });
  expect(store.load("changed")).toMatchObject({ status: "stale" });
  for (const other of [
    { ...scope, userId: 8 },
    { ...scope, orgId: 2 },
    { ...scope, kind: "quote" as const },
    { ...scope, documentId: 10 },
  ])
    expect(new DraftStore(storage, other, () => true).load("base").status).toBe(
      "missing",
    );
  current = false;
  expect(store.load("base").status).toBe("inactive");
  expect(store.save(full(), "base")).toBe(false);
  current = true;
  values.set(draftKey(scope), "{bad");
  expect(store.load("base").status).toBe("corrupt");
  values.set(
    draftKey(scope),
    JSON.stringify({ version: 1, scope, saved_at: "yesterday", doc: full() }),
  );
  expect(store.load("base").status).toBe("corrupt");
  const leaked = { ...scope, userId: 8 };
  const other = new DraftStore(storage, leaked, () => true);
  other.save(full(), "base");
  values.set(draftKey(scope), values.get(draftKey(leaked))!);
  expect(store.load("base").status).toBe("corrupt");
});
it("tolerates all storage failures and validates document compatibility", () => {
  const store = new DraftStore(
    {
      getItem: () => {
        throw Error("blocked");
      },
      setItem: () => {
        throw Error("quota");
      },
      removeItem: () => {
        throw Error("blocked");
      },
    },
    scope,
    () => true,
  );
  expect(store.save(full(), null)).toBe(false);
  expect(store.load(null).status).toBe("unavailable");
  expect(store.clear()).toBe(false);
  const values = new Map<string, string>();
  const good = new DraftStore(
    {
      getItem: (k) => values.get(k) ?? null,
      setItem: (k, v) => {
        values.set(k, v);
      },
      removeItem: (k) => {
        values.delete(k);
      },
    },
    scope,
    () => true,
  );
  expect(good.save({ ...full(), orgId: 2 }, null)).toBe(false);
  expect(good.save({ ...full(), kind: "quote" }, null)).toBe(false);
  expect(good.save({ ...full(), id: 10 }, null)).toBe(false);
});

it("keeps source fallback status/line type defaults for legacy local content", () => {
  const d = documentDraft({
    orgId: 1,
    kind: "invoice",
    issueDate: "2026-03-01",
    status: "nonsense",
    items: [{ type: "nonsense" }],
  });
  expect(d.status).toBe("draft");
  expect(d.items[0]?.type).toBe("standard");
  expect(d.items[0]?.quantity).toBe(1);
});

it("calculates tax-inclusive document totals and discounts from line gross prices", () => {
  const d = documentDraft({
    orgId: 1,
    kind: "invoice",
    issueDate: "2026-03-01",
    currencyCode: "USD",
    taxPercent: 5,
    pricesIncludeTax: true,
    discountValue: 10,
    items: [{ quantity: 1, unitPrice: 105, type: "standard" }],
  });
  expect(documentBreakdown(d)).toMatchObject({
    subtotal: 10000,
    discount: 1000,
    net: 9000,
    tax: 450,
    total: 9450,
  });
});

it("honors line tax categories and rates in the document preview", () => {
  const d = documentDraft({
    orgId: 1,
    kind: "quote",
    issueDate: "2026-03-01",
    currencyCode: "USD",
    taxPercent: 5,
    items: [
      { quantity: 1, unitPrice: 100, type: "standard", taxRate: 10 },
      { quantity: 1, unitPrice: 100, type: "standard", taxCategory: "exempt" },
    ],
  });
  expect(documentBreakdown(d)).toMatchObject({
    subtotal: 20000,
    net: 20000,
    tax: 1000,
    total: 21000,
  });
});

it("carries a price-book item id only on lines that were picked from it", () => {
  const d = documentDraft({
    orgId: 1,
    kind: "invoice",
    issueDate: "2026-03-01",
    items: [
      {
        description: "Rice",
        quantity: 2,
        unitPrice: 12.5,
        type: "standard",
        itemId: 5,
      },
      {
        description: "Site visit",
        quantity: 1,
        unitPrice: 40,
        type: "standard",
      },
    ],
  });
  // Free-text lines keep the exact legacy shape, so stored items_json does not change for them.
  const stored = JSON.parse(itemsJson(d)) as Record<string, unknown>[];
  expect(stored[0]).toMatchObject({ itemId: 5 });
  expect(stored[1]).toEqual({
    description: "Site visit",
    quantity: 1,
    unitPrice: 40,
    type: "standard",
  });
  expect("itemId" in d.items[1]!).toBe(false);
  const wire = draftToJson(d).items as Record<string, unknown>[];
  expect(wire[0]).toMatchObject({ item_id: 5 });
  expect(wire[1]).not.toHaveProperty("item_id");
  expect(draftFromJson(draftToJson(d)).items.map((i) => i.itemId)).toEqual([
    5,
    undefined,
  ]);
});

it("computes retention pre-VAT for contract invoices and post-VAT for non-contract invoices", () => {
  const base = {
    orgId: 1,
    kind: "invoice" as const,
    issueDate: "2026-04-01",
    currencyCode: "AED",
    taxPercent: 5,
    retentionPercent: 10,
    items: [{ description: "Labour", quantity: 1, unitPrice: 10000, type: "standard" as const }],
  };
  const contractInvoice = documentDraft({ ...base, contractId: 12 });
  const standaloneInvoice = documentDraft({ ...base, contractId: null });
  expect(documentBreakdown(contractInvoice)).toMatchObject({
    net: 1000000,
    tax: 50000,
    total: 1050000,
    retention: 100000,
    balance: 950000,
  });
  expect(documentBreakdown(standaloneInvoice)).toMatchObject({
    net: 1000000,
    tax: 50000,
    total: 1050000,
    retention: 105000,
    balance: 945000,
  });
});
