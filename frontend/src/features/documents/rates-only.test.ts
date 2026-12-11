import { test, expect } from "vitest";
import { documentDraft } from "../../domain/document";
import {
  documentPayload,
  documentRowSchema,
  financialSummary,
  toDraft,
} from "./model";
import { formDefaults, formDraft } from "./schemas";
import { quoteInvoiceDraft } from "../billing/public";

const row = (meta_json: Record<string, unknown> = {}) =>
  documentRowSchema.parse({
    id: 8,
    org_id: 21,
    kind: "quote",
    status: "approved",
    issue_date: "2026-10-27",
    reference: "Q8",
    currency: "AED",
    total_minor: 10000,
    items_json:
      '[{"description":"Cable tray","quantity":1000,"unitPrice":23.76}]',
    meta_json,
  });
test("pricing mode survives form, payload and reload without replacing metadata or reference quantities", () => {
  const base = toDraft(row({ unknown: { preserved: true } }), "AED");
  const form = formDefaults(base);
  expect(form.quotePricingMode).toBe("priced");
  form.quotePricingMode = "rates_only";
  const draft = formDraft(base, form);
  const payload = documentPayload(draft);
  expect(payload.meta_json).toMatchObject({
    quote_pricing_mode: "rates_only",
    unknown: { preserved: true },
  });
  expect(draft.items[0]).toMatchObject({ quantity: 1000, unitPrice: 23.76 });
  expect(
    formDefaults(toDraft(row(payload.meta_json ?? {}), "AED")).quotePricingMode,
  ).toBe("rates_only");
  form.quotePricingMode = "priced";
  expect(formDraft(base, form).metaJson.quote_pricing_mode).toBe("priced");
});
test("rates-only values never enter quote monetary summaries; ordinary zero quotes remain priced", () => {
  const priced = row();
  const rates = row({ quote_pricing_mode: "rates_only" });
  expect(financialSummary([priced, rates], "AED")[0]!.total).toBe(10000);
  expect(financialSummary([rates], "AED")).toEqual([]);
});
test("rates-only invoice review removes quote mode and records its source without mutating it", () => {
  const rates = row({ quote_pricing_mode: "rates_only", unknown: { keep: 1 } });
  const invoice = quoteInvoiceDraft(rates, "AED", "", "2026-10-27");
  expect(invoice.kind).toBe("invoice");
  expect(invoice.metaJson.quote_pricing_mode).toBeUndefined();
  expect(invoice.metaJson.source_rates_quote_id).toBe(8);
  expect(invoice.metaJson.unknown).toEqual({ keep: 1 });
  expect(rates.meta_json.quote_pricing_mode).toBe("rates_only");
});
test("invoice forms never acquire a quote-only pricing mode", () => {
  const base = documentDraft({
    orgId: 21,
    kind: "invoice",
    currencyCode: "AED",
    issueDate: "2026-10-27",
    metaJson: {},
  });
  const form = {
    ...formDefaults(base),
    quotePricingMode: "rates_only" as const,
  };
  expect(formDraft(base, form).metaJson.quote_pricing_mode).toBeUndefined();
});
