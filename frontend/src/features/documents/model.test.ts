import { describe, it, expect } from "vitest";
import {
  filterDocuments,
  newDocument,
  duplicateDocument,
  documentPayload,
  documentRowSchema,
  toDraft,
  financialSummary,
  paymentFormSchema,
  paymentRowSchema,
  paymentSummary,
} from "./model";
const org = {
  id: 21,
  currency: "KWD",
  bank_details: "Bank",
  default_due_days: 0,
  default_payment_terms: "Own wording",
  meta_json: { default_retention_percent: 5 },
};
const row = (extra: Record<string, unknown> = {}) =>
  documentRowSchema.parse({
    id: 7,
    org_id: 21,
    kind: "invoice",
    status: "approved",
    reference: "I7",
    recipient: "Client",
    issue_date: "2026-10-10",
    currency: "JPY",
    total_minor: 10,
    balance_due_minor: 8,
    items_json: "[]",
    meta_json: { currency: "KWD", unknown: { keep: 1 } },
    ...extra,
  });
describe("source financial contracts", () => {
  it("starts invoices from organization defaults but quotes hide subtotal", () => {
    const d = newDocument(org, "invoice", "2026-10-10");
    expect(d.dueDate).toBe("2026-10-10");
    expect(d.retentionReleaseDate).toBe("2027-10-10");
    expect(d.paymentTerms).toBe("Own wording");
    expect(d.bankDetails).toBe("");
    expect(newDocument(org, "quote", "2026-10-10").showSubtotal).toBe(false);
  });
  it("reads server currency and preserves conflicting metadata in exact payload", () => {
    const d = toDraft(row(), org.currency);
    expect(d.currencyCode).toBe("JPY");
    const p = documentPayload(d, "version");
    expect(p.currency).toBe("JPY");
    expect(p.meta_json).toMatchObject({
      currency: "KWD",
      unknown: { keep: 1 },
    });
    expect(p).not.toHaveProperty("total_minor");
    expect(p.expected_updated_at).toBe("version");
  });
  it("duplicates independently and clears server identity/storage with clamped due gap", () => {
    const d = toDraft(
      row({ due_date: "2030-01-01", storage_key: "old", retention_percent: 5 }),
      org.currency,
    );
    const copy = duplicateDocument(d, "2026-02-28");
    expect(copy.id).toBeNull();
    expect(copy.reference).toBe("");
    expect(copy.status).toBe("draft");
    expect(copy.storageKey).toBeNull();
    expect(copy.dueDate).toBe("2027-02-28");
    copy.metaJson.unknown = { keep: 2 };
    expect(d.metaJson.unknown).toEqual({ keep: 1 });
  });
  it("groups currencies and preserves source overdue/today/inclusive 30-day predicates", () => {
    const docs = [
      row({ due_date: "2026-10-09" }),
      row({ id: 8, due_date: "2026-10-10" }),
      row({ id: 9, due_date: "2026-11-09" }),
      row({ id: 10, status: "draft" }),
      row({
        id: 11,
        currency: "KWD",
        total_minor: 1250,
        balance_due_minor: 500,
        due_date: "2026-11-10",
      }),
    ];
    const g = financialSummary(docs, "KWD", "2026-10-10");
    expect(g).toHaveLength(2);
    expect(g[0]).toMatchObject({
      currency: "JPY",
      outstanding: 24,
      overdue: 8,
      dueToday: 8,
      due30: 8,
    });
    expect(g[1]).toMatchObject({ currency: "KWD", outstanding: 500, due30: 0 });
  });
  it("rejects payments that round below one minor unit or exceed saved balance", () => {
    const schema = paymentFormSchema("KWD", 1000);
    expect(
      schema.safeParse({
        amount: "0.0004",
        payment_date: "2026-10-10",
        method: "Cash",
        notes: "",
      }).success,
    ).toBe(false);
    expect(
      schema.safeParse({
        amount: "1.001",
        payment_date: "2026-10-10",
        method: "Cash",
        notes: "",
      }).success,
    ).toBe(false);
    expect(
      schema.safeParse({
        amount: "0.9995",
        payment_date: "2026-10-10",
        method: "Cash",
        notes: "",
      }).success,
    ).toBe(true);
  });
});

it("quote defaults share configured retention and terms and retain 15-day zero-days validity", () => {
  const d = newDocument(org, "quote", "2026-10-10");
  expect(d.retentionPercent).toBe(5);
  expect(d.paymentTerms).toBe("Own wording");
  expect(d.dueDate).toBe("2026-10-25");
});
it("uses source pending quote predicate including draft and rejected totals and excludes void outstanding", () => {
  const g = financialSummary(
    [
      row({ status: "void" }),
      row({ kind: "quote", status: "rejected" }),
      row({ kind: "quote", status: "draft" }),
    ],
    "JPY",
    "2026-10-10",
  )[0];
  expect(g?.outstanding).toBe(0);
  expect(g?.pending).toBe(30);
});
it("paid average uses elapsed UTC days including leap day and ignores negative elapsed", () => {
  const g = financialSummary(
    [
      row({
        status: "paid",
        issue_date: "2024-02-28",
        updated_at: "2024-03-01 00:00:00",
      }),
      row({
        status: "paid",
        issue_date: "2024-03-02",
        updated_at: "2024-02-29T23:59:59Z",
      }),
    ],
    "JPY",
    "2024-03-01",
  )[0];
  expect(g?.paidDays).toBe(2);
  expect(g?.paidCount).toBe(1);
});
it("source list filters include paid legacy quotes, outstanding void unpaid and calendar overdue independently of summary", () => {
  const docs = [
    row({ status: "void", balance_due_minor: 8 }),
    row({ kind: "quote", status: "paid" }),
    row({ status: "draft", due_date: "2026-10-09" }),
    row({ status: "approved", due_date: "2026-10-10" }),
  ];
  expect(
    filterDocuments(docs, "quote", "approved", "2026-10-10").map(
      (d) => d.status,
    ),
  ).toContain("paid");
  expect(
    filterDocuments(docs, "invoice", "unpaid", "2026-10-10").map(
      (d) => d.status,
    ),
  ).toContain("void");
  expect(
    filterDocuments(docs, "invoice", "overdue", "2026-10-10").map(
      (d) => d.status,
    ),
  ).toContain("draft");
});
it("payments summarize by stored currency and source calendar month without mixed totals", () => {
  const rows = [
    paymentRowSchema.parse({
      id: 1,
      invoice_id: 7,
      amount: 1,
      amount_minor: 1000,
      currency: "KWD",
      payment_date: "2026-10-01",
    }),
    paymentRowSchema.parse({
      id: 2,
      invoice_id: 8,
      amount: 2,
      amount_minor: 2,
      currency: "JPY",
      payment_date: "2026-09-30",
    }),
    paymentRowSchema.parse({
      id: 3,
      invoice_id: 7,
      amount: 3,
      amount_minor: 3000,
      currency: "KWD",
      payment_date: "2026-10-31T23:59:00",
    }),
  ];
  expect(paymentSummary(rows, "USD", "2026-10")).toEqual([
    { currency: "KWD", total: 4000, thisMonth: 4000, count: 2 },
    { currency: "JPY", total: 2, thisMonth: 0, count: 1 },
  ]);
});
