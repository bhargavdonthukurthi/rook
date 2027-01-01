import { isRatesOnly } from "../../domain/quote-pricing";
import { z } from "zod";
import {
  metadataSchema,
  rowText,
  rowNumber,
  minorSchema,
} from "../../api/resource-schemas";
import { idSchema } from "../../api/contracts";
import type { SaveDocumentBody } from "../../api/documents";
import { documentDraft, lineItemSchema, type DocumentDraft } from "../../domain/document";
import { customTable, customTableSchema, defaultTable, type CustomTable } from "../../domain/custom-table";
import { dateOnlySchema } from "../../domain/dates";
import {
  normalizeCurrency,
  toMinor,
  fromMinor,
  exponentForCurrency,
  sumMinor,
  safeMinor,
} from "../../domain/money";

// Editor-only recovery data. Only the active representation in items_json affects financials or PDFs.
const alternateContentSchema = z.discriminatedUnion("kind", [
  z.object({ version: z.literal(1), kind: z.literal("items"), items: z.array(lineItemSchema) }),
  z.object({ version: z.literal(1), kind: z.literal("tables"), tables: z.array(customTableSchema) }),
]);
const ALTERNATE_CONTENT_KEY = "rook_editor_alternate_content";
export const documentRowSchema = z.object({
  id: idSchema,
  org_id: idSchema,
  client_id: idSchema.nullish(),
  project_id: idSchema.nullish(),
  contract_id: idSchema.nullish(),
  kind: z.enum(["quote", "invoice"]),
  credited_document_id: idSchema.nullish(),
  prices_include_tax: z
    .union([z.boolean(), z.number()])
    .optional()
    .transform((v) => v === true || v === 1),
  tax_summary_json: z
    .union([z.string(), z.record(z.string(), z.unknown())])
    .nullish()
    .transform((v) => {
      if (typeof v === "string") {
        try {
          return JSON.parse(v) as Record<string, unknown>;
        } catch {
          return null;
        }
      }
      return v ?? null;
    }),
  credit_notes: z.array(z.record(z.string(), z.unknown())).optional(),
  debit_note_source_id: idSchema.nullish(),
  credited_invoice: z.record(z.string(), z.unknown()).optional(),
  reference: rowText,
  recipient: rowText,
  client_email: rowText,
  client_address: rowText,
  status: z.string(),
  archived_at: z.string().nullish(),
  issue_date: z.string(),
  due_date: z.string().nullish(),
  notes: rowText,
  tax_percent: rowNumber,
  items_json: z
    .union([z.string(), z.array(z.unknown()), z.record(z.string(), z.unknown())])
    .default("[]")
    .transform((v) => (typeof v === "string" ? v : JSON.stringify(v))),
  project: rowText,
  payment_terms: rowText,
  bank_details: rowText,
  pdf_layout: z.string().default("letterhead"),
  retention_percent: rowNumber,
  retention_amount: rowNumber,
  retention_amount_minor: minorSchema,
  retention_remaining_minor: minorSchema,
  retention_release_invoice_id: idSchema.nullish(),
  retention_release_date: z.string().nullish(),
  retention_status: z.string().default("held"),
  discount_value: rowNumber,
  discount_is_percent: z
    .union([z.boolean(), z.number()])
    .default(true)
    .transform((v) => v === true || v === 1),
  shipping_charges: rowNumber,
  shipping_charges_minor: minorSchema,
  adjustment: rowNumber,
  adjustment_minor: minorSchema,
  round_off: rowNumber,
  round_off_minor: minorSchema,
  currency: rowText,
  currency_code: rowText,
  total: rowNumber,
  total_minor: minorSchema,
  balance_due: rowNumber,
  balance_due_minor: minorSchema,
  subtotal_minor: minorSchema,
  discount_amount_minor: minorSchema,
  tax_amount_minor: minorSchema,
  storage_key: z.string().nullish(),
  pdf_reference: z.string().nullish(),
  quote_family_id: idSchema.nullish(),
  revision_number: z.number().int().default(1),
  supersedes_document_id: idSchema.nullish(),
  is_latest_revision: z
    .union([z.boolean(), z.number()])
    .default(1)
    .transform((v) => v === true || v === 1),
  quote_expires_at: z.string().nullish(),
  issued_at: z.string().nullish(),
  source_quote_revision: z.number().int().nullish(),
  commercial_stage: z.string().nullish(),
  assigned_user_id: z.number().int().nullish(),
  next_follow_up_at: z.string().nullish(),
  follow_up_revision: z.number().int().nonnegative().safe().default(0),
  internal_notes: z.string().nullish(),
  withdrawn_at: z.string().nullish(),
  withdrawn_reason: z.string().nullish(),
  meta_json: metadataSchema,
  company_snapshot_json: z.unknown().transform((value): Record<string, unknown> | null => {
    if (typeof value === "string") {
      try { value = JSON.parse(value) as unknown; } catch { return null; }
    }
    return value && typeof value === "object" && !Array.isArray(value)
      ? value as Record<string, unknown> : null;
  }).optional(),
  quote_pricing_valid: z.union([z.boolean(), z.number()]).nullish(),
  created_at: rowText,
  updated_at: rowText,
  content_revision: z.number().int().positive().safe().default(1),
});
export type DocumentRow = z.infer<typeof documentRowSchema>;
export const anyDocumentRowSchema = documentRowSchema.omit({ kind: true }).extend({
  kind: z.enum(["quote", "invoice", "credit_note"]),
});
export type AnyDocumentRow = z.infer<typeof anyDocumentRowSchema>;
export const transitionsSchema = z.object({
  kind: z.enum(["invoice", "quote", "credit_note"]),
  status: z.string(),
  allowed: z.array(z.string()),
  money_locked: z.boolean(),
  can_record_payment: z.boolean(),
});
export const paymentRowSchema = z.object({
  id: idSchema,
  invoice_id: idSchema,
  client_id: idSchema.nullish(),
  org_id: idSchema.optional(),
  amount: rowNumber,
  amount_minor: minorSchema,
  unapplied_minor: minorSchema.optional(),
  legacy_credit_id: idSchema.nullish(),
  payment_group_id: z.string().nullish(),
  payment_date: z.string(),
  method: rowText,
  notes: rowText,
  currency: rowText,
  invoice_ref: rowText,
  client_name: rowText,
  meta_json: metadataSchema,
});
export type PaymentRow = z.infer<typeof paymentRowSchema>;
export function calendarToday() {
  const n = new Date();
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, "0")}-${String(n.getDate()).padStart(2, "0")}`;
}
export function addDays(day: string, days: number) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
export function preIssue(status: string) {
  return ["draft", "open", "pending_approval"].includes(status);
}
export function effectiveCurrency(
  row: Pick<DocumentRow, "currency" | "currency_code" | "meta_json">,
  fallback: string,
) {
  const v =
    row.currency ||
    row.currency_code ||
    (typeof row.meta_json.currency === "string"
      ? row.meta_json.currency
      : "") ||
    fallback;
  const code = normalizeCurrency(v);
  if (!code) throw new Error("Review the saved transaction currency.");
  return code;
}
export function currencyConflict(
  row: Pick<AnyDocumentRow, "currency" | "currency_code" | "meta_json">,
) {
  const stored = normalizeCurrency(row.currency || row.currency_code);
  const meta =
    typeof row.meta_json.currency === "string"
      ? normalizeCurrency(row.meta_json.currency)
      : null;
  return !!stored && !!meta && stored !== meta;
}
export function savedMinor(
  minor: number | null | undefined,
  major: number,
  currency: string,
) {
  return minor == null
    ? toMinor(major, exponentForCurrency(currency))
    : safeMinor(minor);
}
export function suggestedTerms(days: number, retention = 0) {
  return retention > 0
    ? `${Math.round(100 - retention)}% Progress payment due ${days === 0 ? "on receipt" : `within ${days} days`}.\n${Math.round(retention)}% Retention upon final inspection & handover.`
    : days === 0
      ? "Payment due on receipt."
      : `Payment due within ${days} days from invoice date.`;
}
export function newDocument(
  org: {
    id: number;
    currency: string;
    meta_json: Record<string, unknown>;
    [key: string]: unknown;
  },
  kind: "quote" | "invoice",
  today = calendarToday(),
) {
  const days = Math.max(
      0,
      typeof org.default_due_days === "number" ? org.default_due_days : 15,
    ),
    retention = Math.max(
      0,
      typeof org.meta_json.default_retention_percent === "number"
        ? org.meta_json.default_retention_percent
        : 0,
    );
  const terms =
    typeof org.default_payment_terms === "string"
      ? org.default_payment_terms.trim()
      : "";
  return documentDraft({
    orgId: org.id,
    kind,
    issueDate: today,
    dueDate: addDays(today, kind === "quote" && days === 0 ? 15 : days),
    currencyCode: normalizeCurrency(org.currency) || "",
    retentionPercent: retention,
    retentionReleaseDate: retention > 0 ? addDays(today, 365) : null,
    paymentTerms: terms || suggestedTerms(days, retention),
    bankDetails: "",
    items: [{ description: "", quantity: 1, unitPrice: 0, type: "standard" }],
  });
}
export function toDraft(row: AnyDocumentRow, fallback: string): DocumentDraft {
  const currencyCode = effectiveCurrency(row, fallback);
  const exponent = exponentForCurrency(currencyCode);
  const amount = (minor: number | null | undefined, major: number) =>
    minor == null ? major : fromMinor(minor, exponent);
  const raw: unknown = JSON.parse(row.items_json);
  const object =
    raw && !Array.isArray(raw) && typeof raw === "object"
      ? (raw as Record<string, unknown>)
      : null;
  const metaJson =
    row.kind === "credit_note" && !row.meta_json?.document_title
      ? { ...row.meta_json, document_title: "TAX CREDIT NOTE" }
      : row.meta_json;
  const alternate = alternateContentSchema.safeParse(metaJson[ALTERNATE_CONTENT_KEY]);
  const alternateItems = alternate.success && alternate.data.kind === "items" ? alternate.data.items : [];
  const alternateTables = alternate.success && alternate.data.kind === "tables" ? alternate.data.tables : [];
  return documentDraft({
    id: row.id,
    orgId: row.org_id,
    clientId: row.client_id ?? null,
    projectId: row.project_id ?? null,
    contractId: row.contract_id ?? null,
    kind: row.kind === "quote" ? "quote" : "invoice",
    creditedDocumentId: row.credited_document_id ?? null,
    pricesIncludeTax: Boolean(row.prices_include_tax),
    reference: row.reference,
    clientName: row.recipient,
    clientEmail: row.client_email,
    clientAddress: row.client_address,
    status: row.status,
    issueDate: row.issue_date.slice(0, 10),
    dueDate: row.due_date?.slice(0, 10) ?? null,
    notes: row.notes,
    taxPercent: row.tax_percent,
    items: Array.isArray(raw)
      ? raw.map((i) => ({
          description: i.description,
          quantity: i.quantity,
          unitPrice: i.unit_price ?? i.unitPrice,
          type: i.type,
          ...((i.itemId ?? i.item_id) ? { itemId: i.itemId ?? i.item_id } : {}),
          ...((i.taxCategory ?? i.tax_category)
            ? { taxCategory: i.taxCategory ?? i.tax_category }
            : {}),
          ...(typeof (i.taxRate ?? i.tax_rate) === "number"
            ? { taxRate: i.taxRate ?? i.tax_rate }
            : {}),
          ...(typeof (i.discountPercent ?? i.discount_percent) === "number"
            ? { discountPercent: i.discountPercent ?? i.discount_percent }
            : {}),
        }))
      : alternateItems,
    project: row.project,
    paymentTerms: row.payment_terms,
    bankDetails: row.bank_details,
    pdfLayout: row.pdf_layout,
    subject: row.meta_json.subject ?? "",
    salutation: row.meta_json.salutation ?? "",
    metaJson,
    isCustomTable: !!object,
    customTable: object ? customTable(object) : (alternateTables[0] ?? null),
    additionalTables:
      object && Array.isArray(object.additionalTables)
        ? object.additionalTables.map((t) => customTable(t))
        : alternateTables.length > 1 ? alternateTables.slice(1) : null,
    retentionPercent: row.retention_percent,
    retentionAmount: amount(row.retention_amount_minor, row.retention_amount),
    retentionReleaseDate: row.retention_release_date?.slice(0, 10) ?? null,
    retentionStatus: row.retention_status,
    discountValue: row.discount_value,
    discountIsPercent: row.discount_is_percent,
    shippingCharges: amount(row.shipping_charges_minor, row.shipping_charges),
    adjustment: amount(row.adjustment_minor, row.adjustment),
    roundOff: amount(row.round_off_minor, row.round_off),
    showSubtotal:
      typeof row.meta_json.show_subtotal === "boolean"
        ? row.meta_json.show_subtotal
        : row.kind !== "quote",
    currencyCode,
    storageKey: row.storage_key ?? null,
  });
}
export function duplicateDocument(
  d: DocumentDraft,
  today = calendarToday(),
): DocumentDraft {
  const gap = d.dueDate
    ? Math.min(
        365,
        Math.max(
          0,
          Math.trunc(
            (Date.parse(d.dueDate) - Date.parse(d.issueDate)) / 86400000,
          ),
        ),
      )
    : 15;
  const copy = structuredClone(d);
  if (copy.kind === "invoice") {
    if (copy.metaJson.document_type === "debit_note") {
      delete copy.metaJson.document_type;
      delete copy.metaJson.document_title;
      delete copy.metaJson.source_invoice_id;
      delete copy.metaJson.source_invoice_reference;
    }
    // A duplicate is a new draft, not another conversion of the source quotation.
    delete copy.metaJson.source_quote_id;
    delete copy.metaJson.source_quote_revision;
    delete copy.metaJson.source_quote_reference;
    delete copy.metaJson.source_rates_quote_id;
    // The original keeps its reservation; a copy must never claim it again.
    delete copy.metaJson.is_retention_release;
    delete copy.metaJson.retention_release_for_invoice_id;
  }
  return documentDraft({
    ...copy,
    id: null,
    reference: "",
    status: "draft",
    issueDate: today,
    dueDate: addDays(today, gap),
    retentionReleaseDate: d.retentionPercent > 0 ? addDays(today, 365) : null,
    retentionStatus: "held",
    retentionAmount: 0,
    storageKey: null,
  });
}
export function tablePayload(t: CustomTable) {
  return {
    headers: t.headers,
    rows: t.rows,
    amount_column_index: t.amountColumnIndex,
    quantity_column_index: t.quantityColumnIndex,
    rate_column_index: t.rateColumnIndex,
    column_widths: t.columnWidths ?? null,
    row_heights: t.rowHeights ?? null,
    label: t.label,
    hide_headers: t.hideHeaders,
    show_subtotal: t.showSubtotal,
    show_total: t.showTotal,
    boxed_total: t.boxedTotal,
    font_size: t.fontSize,
    cell_padding: t.cellPadding,
    orientation: t.orientation ?? null,
    center_merged_cells: t.centerMergedCells,
  };
}
export function extraFields(meta: Record<string, unknown>) {
  return Array.isArray(meta.custom_fields)
    ? meta.custom_fields
        .filter(
          (v): v is { label: string; value: string } =>
            !!v &&
            typeof v === "object" &&
            typeof v.label === "string" &&
            typeof v.value === "string" &&
            !!v.label.trim() &&
            !!v.value.trim(),
        )
        .map((v) => ({ label: v.label.trim(), value: v.value.trim() }))
    : [];
}
export function documentPayload(
  d: DocumentDraft,
  version?: string | null,
): SaveDocumentBody {
  const previousAlternate = d.metaJson[ALTERNATE_CONTENT_KEY];
  if (previousAlternate !== undefined && !alternateContentSchema.safeParse(previousAlternate).success)
    throw new Error("The saved alternate item format could not be read. Reload the document before saving to avoid losing it.");
  const alternateContent = d.isCustomTable
    ? { version: 1 as const, kind: "items" as const, items: d.items }
    : { version: 1 as const, kind: "tables" as const, tables: [d.customTable, ...(d.additionalTables ?? [])].filter((table): table is CustomTable => table !== null) };
  const hasAlternate = alternateContent.kind === "items" || alternateContent.tables.length > 1 ||
    (alternateContent.tables.length === 1 && JSON.stringify(alternateContent.tables[0]) !== JSON.stringify(defaultTable()));
  const payload: SaveDocumentBody = {
    client_id: d.clientId,
    project_id: d.projectId,
    kind: d.kind,
    reference: d.reference.trim(),
    recipient: d.clientName.trim(),
    client_email: d.clientEmail.trim(),
    client_address: d.clientAddress.trim(),
    status: d.status,
    issue_date: d.issueDate,
    due_date: d.dueDate,
    notes: d.notes.trim(),
    tax_percent: d.taxPercent,
    ...(d.pricesIncludeTax ? { prices_include_tax: true } : {}),
    ...(d.creditedDocumentId ? { credited_document_id: d.creditedDocumentId } : {}),
    items: d.items
      .filter((i) => i.description.trim() || i.unitPrice !== 0)
      .map((i) => ({
        description: i.description,
        quantity: i.quantity,
        unit_price: i.unitPrice,
        type: i.type,
        // Only lines picked from the price book carry an item id.
        ...(i.itemId ? { item_id: i.itemId } : {}),
        ...(i.taxCategory ? { taxCategory: i.taxCategory } : {}),
        ...(i.taxRate !== undefined ? { taxRate: i.taxRate } : {}),
        ...(i.discountPercent !== undefined ? { discountPercent: i.discountPercent } : {}),
      })),
    custom_table:
      d.isCustomTable && d.customTable ? tablePayload(d.customTable) : null,
    additional_tables: d.isCustomTable
      ? (d.additionalTables?.map(tablePayload) ?? null)
      : null,
    project: d.project.trim(),
    payment_terms: d.paymentTerms.trim(),
    bank_details: d.bankDetails,
    pdf_layout: d.pdfLayout,
    retention_percent: d.retentionPercent,
    retention_release_date: d.retentionReleaseDate,
    retention_status: d.retentionStatus,
    discount_value: d.discountValue,
    discount_is_percent: d.discountIsPercent,
    shipping_charges: d.shippingCharges,
    adjustment: d.adjustment,
    round_off: d.roundOff,
    currency: d.currencyCode,
    expected_updated_at: version || null,
    meta_json: {
      ...d.metaJson,
      ...(hasAlternate ? { [ALTERNATE_CONTENT_KEY]: alternateContent } : {}),
      subject: d.subject.trim(),
      salutation: d.salutation,
      show_subtotal: d.showSubtotal,
      custom_fields: extraFields(d.metaJson),
      // A snapshot of the client's tax number; absent when the document has none (a stale stored one is dropped).
      ...(d.clientTaxId.trim() ? { client_tax_id: d.clientTaxId.trim() } : {}),
    },
  };
  if (!hasAlternate) delete payload.meta_json?.[ALTERNATE_CONTENT_KEY];
  if (!d.clientTaxId.trim()) delete payload.meta_json?.client_tax_id;
  return payload;
}
export function financialSummary(
  rows: readonly AnyDocumentRow[],
  fallback: string,
  today = calendarToday(),
) {
  const groups = new Map<
    string,
    {
      currency: string;
      total: number;
      approved: number;
      pending: number;
      outstanding: number;
      overdue: number;
      dueToday: number;
      due30: number;
      paidDays: number;
      paidCount: number;
    }
  >();
  for (const r of rows) {
    // A superseded quotation revision is history, not another business opportunity.
    if (r.archived_at || (r.kind === "quote" && !r.is_latest_revision) || (r.kind === "credit_note" && r.status === "void") || isRatesOnly(r.kind, r.meta_json)) continue;
    const c = effectiveCurrency(r, fallback);
    let g = groups.get(c);
    if (!g) {
      g = {
        currency: c,
        total: 0,
        approved: 0,
        pending: 0,
        outstanding: 0,
        overdue: 0,
        dueToday: 0,
        due30: 0,
        paidDays: 0,
        paidCount: 0,
      };
      groups.set(c, g);
    }
    const total = savedMinor(r.total_minor, r.total, c),
      balance = savedMinor(r.balance_due_minor, r.balance_due, c);
    g.total = sumMinor([g.total, total]);
    if (["approved", "paid"].includes(r.status))
      g.approved = sumMinor([g.approved, total]);
    else g.pending = sumMinor([g.pending, total]);
    if (r.kind === "invoice" && !["paid", "draft", "open", "pending_approval", "void"].includes(r.status) && balance > 0) {
      g.outstanding = sumMinor([g.outstanding, balance]);
      const due = r.due_date?.slice(0, 10);
      if (due && dateOnlySchema.safeParse(due).success) {
        if (due < today) g.overdue = sumMinor([g.overdue, balance]);
        else if (due === today) g.dueToday = sumMinor([g.dueToday, balance]);
        else if (due <= addDays(today, 30))
          g.due30 = sumMinor([g.due30, balance]);
      }
    }
    if (r.status === "paid") {
      const instant = (s: string) =>
        Date.parse(
          s.length === 10
            ? `${s}T00:00:00Z`
            : s.replace(" ", "T") + (/Z$|[+-]\d\d:\d\d$/.test(s) ? "" : "Z"),
        );
      const days = Math.trunc(
        (instant(r.updated_at) - instant(r.issue_date)) / 86400000,
      );
      if (Number.isFinite(days) && days >= 0) {
        g.paidDays += days;
        g.paidCount++;
      }
    }
  }
  return [...groups.values()];
}
export const paymentMethods = [
  "Bank Transfer",
  "Cash",
  "Check",
  "Card",
  "Other",
];
export function paymentFormSchema(currency: string, balance: number) {
  return z.object({
    amount: z
      .string()
      .refine(
        (v) => v.trim() !== "" && Number.isFinite(Number(v)) && Number(v) > 0,
        "Enter a positive payment amount",
      )
      .refine((v) => {
        try {
          const minor = toMinor(Number(v), exponentForCurrency(currency));
          return minor > 0 && minor <= balance;
        } catch {
          return false;
        }
      }, "Payment must round to at least one minor unit and not exceed the outstanding amount"),
    payment_date: dateOnlySchema,
    method: z.string().min(1),
    notes: z.string(),
  });
}

/** Preserve source list predicates separately from source summary inclusion. Calendar overdue compares due-day midnight to now. */
export function filterDocuments(
  rows: readonly AnyDocumentRow[],
  kind: "quote" | "invoice" | "credit_note",
  filter: string,
  today = calendarToday(),
) {
  return rows.filter((r) => {
    if (filter === "all") return true;
    if (kind === "quote") {
      if (filter === "pending")
        return ["open", "pending_approval"].includes(r.status);
      if (filter === "approved") return ["approved", "paid"].includes(r.status);
    } else if (kind === "invoice") {
      if (filter === "unpaid")
        return (
          (r.balance_due_minor ?? r.balance_due) > 0 && !["draft", "open", "pending_approval", "void", "paid"].includes(r.status)
        );

      if (filter === "paid")
        return (
          r.status === "paid" || (!["draft", "open", "pending_approval", "void"].includes(r.status) && (r.balance_due_minor ?? r.balance_due) === 0)
        );
      if (filter === "overdue")
        return (
          !["draft", "open", "pending_approval", "paid", "void"].includes(r.status) &&

          (r.balance_due_minor ?? r.balance_due) > 0 &&
          !!r.due_date &&
          r.due_date.slice(0, 10) < today
        );
    }
    return r.status === filter;
  });
}
export function paymentSummary(
  rows: readonly PaymentRow[],
  fallback: string,
  month = calendarToday().slice(0, 7),
) {
  const groups = new Map<
    string,
    { currency: string; total: number; thisMonth: number; count: number }
  >();
  for (const row of rows) {
    const currency = normalizeCurrency(row.currency || fallback);
    if (!currency) throw Error("Review payment currency.");
    let g = groups.get(currency);
    if (!g) {
      g = { currency, total: 0, thisMonth: 0, count: 0 };
      groups.set(currency, g);
    }
    const minor = savedMinor(row.amount_minor, row.amount, currency);
    g.total = sumMinor([g.total, minor]);
    if (row.payment_date.slice(0, 7) === month)
      g.thisMonth = sumMinor([g.thisMonth, minor]);
    g.count++;
  }
  return [...groups.values()];
}
