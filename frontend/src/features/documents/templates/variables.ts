import { matchesCapability, type CapabilitySpec } from "../../../app/capabilities";
import type { DocumentDraft } from "../../../domain/document";
import type { TemplateCapabilityContext } from "./template-model";
import type { TemplateBlock, TemplateLayoutSchema } from "./types/template-schema";
import { documentBreakdown } from "../../../domain/document";
import { decimalMoney, exponentForCurrency } from "../../../domain/money";
import { extraFields, savedMinor, type DocumentRow } from "../model";
import {
  letterSampleValues,
  LETTER_VARIABLES,
  isLetterSchemaKind,
} from "./letter-variables";

/**
 * The `{{key}}` merge fields a template's text can use. The canvas shows sample values (`sampleVariableContext`), a
 * printed document shows the real ones (`buildVariableContext`), and `resolveVariables` is the one replacement both use.
 */

export interface TemplateVariable {
  key: string;
  label: string;
  group:
    | "Document"
    | "Client"
    | "Company"
    | "Project"
    | "Totals"
    // Letters only (`LETTER_VARIABLES`): never part of `TEMPLATE_VARIABLES`, so quotes and invoices do not see them.
    | "Person"
    | "Letter"
    | "Organization"
    | "Pay and role"
    | "Undertaking"
    | "Custom fields";
  /**
   * Still resolved (old templates use it) but left out of the "Insert variable" list: no editor field fills it, so it
   * would always print empty.
   */
  hidden?: boolean;
  /** A pattern the user completes (`custom.<label>`), not one concrete value: it has no sample or real value of its own. */
  generic?: boolean;
  /** Capability required to offer this variable in picker lists; known variables stay valid in saved templates. */
  requiredCapabilities?: CapabilitySpec;
  /** Semantic type used by the template-driven composer when generating inputs. */
  dataType?: "text" | "date" | "money" | "email" | "number";
  /** True for sensitive personal identity variables that require explicit reveal before printing. */
  pii?: boolean;
}

export const TEMPLATE_VARIABLES: readonly TemplateVariable[] = [
  { key: "doc.reference", label: "Reference number", group: "Document" },
  { key: "doc.kind", label: "Document type", group: "Document" },
  { key: "doc.issue_date", label: "Issue date", group: "Document" },
  { key: "doc.due_date", label: "Due / valid until date", group: "Document" },
  { key: "doc.status", label: "Status", group: "Document" },
  { key: "doc.valuation_period", label: "Valuation period", group: "Document", hidden: true },
  { key: "doc.contract_ref", label: "Contract reference", group: "Document", hidden: true },
  {
    key: "doc.subcontract_no",
    label: "Subcontract / PO #",
    group: "Document",
    requiredCapabilities: { allOf: ["projects"] },
  },
  {
    key: "doc.billing_period",
    label: "Billing period",
    group: "Document",
    requiredCapabilities: { allOf: ["projects"] },
  },
  {
    key: "doc.variation_ref",
    label: "Variation / RFI ref",
    group: "Document",
    requiredCapabilities: { allOf: ["projects"] },
  },
  {
    key: "custom.field_name",
    label: "Additional detail (replace field_name with its label, lower case, words joined by _)",
    group: "Document",
    generic: true,
  },
  { key: "doc.notes", label: "Notes", group: "Document" },
  { key: "doc.payment_terms", label: "Payment terms", group: "Document" },
  { key: "doc.bank_details", label: "Bank details", group: "Document" },
  { key: "doc.salutation", label: "Salutation", group: "Document" },
  {
    key: "doc.payment_method",
    label: "Payment mode",
    group: "Document",
    requiredCapabilities: { anyOf: ["sales", "customer_accounts", "payments"] },
  },
  {
    key: "doc.payment_ref",
    label: "Payment reference",
    group: "Document",
    requiredCapabilities: { anyOf: ["sales", "customer_accounts", "payments"] },
  },
  {
    key: "doc.outlet",
    label: "Counter / outlet",
    group: "Document",
    requiredCapabilities: { anyOf: ["sales", "customer_accounts"] },
  },
  {
    key: "doc.salesperson",
    label: "Salesperson",
    group: "Document",
    requiredCapabilities: { anyOf: ["sales", "customer_accounts"] },
  },
  {
    key: "doc.vehicle",
    label: "Delivery vehicle",
    group: "Document",
    requiredCapabilities: { anyOf: ["sales", "customer_accounts"] },
  },
  {
    key: "doc.settlement_status",
    label: "Settlement status",
    group: "Document",
    requiredCapabilities: { anyOf: ["sales", "customer_accounts", "payments"] },
  },
  { key: "client.name", label: "Client name", group: "Client" },
  { key: "client.short_name", label: "Client short name / initials", group: "Client" },
  { key: "client.address", label: "Client address", group: "Client" },
  { key: "client.po_box", label: "Client P.O. Box", group: "Client" },
  { key: "client.attn", label: "Client attention / contact", group: "Client" },
  { key: "client.email", label: "Client email", group: "Client" },
  { key: "client.tax_id", label: "Client tax number", group: "Client" },
  { key: "project.name", label: "Project name", group: "Project", requiredCapabilities: { allOf: ["projects"] } },
  { key: "project.subject", label: "Subject", group: "Project", requiredCapabilities: { allOf: ["projects"] } },
  {
    key: "project.site_address",
    label: "Work site address",
    group: "Project",
    requiredCapabilities: { allOf: ["projects"] },
  },
  { key: "project.plot_number", label: "Plot number", group: "Project", hidden: true, requiredCapabilities: { allOf: ["projects"] } },
  { key: "project.consultant", label: "Consultant", group: "Project", hidden: true, requiredCapabilities: { allOf: ["projects"] } },
  { key: "company.name", label: "Company name", group: "Company" },
  { key: "company.short_name", label: "Company short name / initials", group: "Company" },
  { key: "company.arabic_name", label: "Company Arabic name", group: "Company" },
  { key: "company.address", label: "Company address", group: "Company" },
  { key: "company.email", label: "Company email", group: "Company" },
  { key: "company.phone", label: "Company phone", group: "Company" },
  { key: "company.tax_id", label: "Company tax number", group: "Company" },
  { key: "company.bank_details", label: "Company bank details", group: "Company" },
  { key: "totals.subtotal", label: "Subtotal", group: "Totals" },
  { key: "totals.tax", label: "Tax", group: "Totals" },
  { key: "totals.total", label: "Total", group: "Totals" },
  { key: "totals.retention", label: "Retention", group: "Totals", requiredCapabilities: { allOf: ["projects"], features: ["milestone_billing"] } },
  {
    key: "totals.previous_billed",
    label: "Previously certified / billed",
    group: "Totals",
    requiredCapabilities: { allOf: ["payment_applications", "projects", "invoices"] },
  },
  {
    key: "totals.paid",
    label: "Amount paid",
    group: "Totals",
    requiredCapabilities: { anyOf: ["sales", "customer_accounts", "payments"] },
  },
  { key: "totals.balance", label: "Balance due", group: "Totals" },
  { key: "totals.currency", label: "Currency", group: "Totals" },
];

/** The variables the "Insert variable" list offers: every catalogue entry except the ones nothing fills in. */
export const PICKER_VARIABLES: readonly TemplateVariable[] = TEMPLATE_VARIABLES.filter(
  (v) => !v.hidden,
);

export function filterVariablesByCapabilities(
  variables: readonly TemplateVariable[],
  capabilityContext?: TemplateCapabilityContext,
): readonly TemplateVariable[] {
  if (!capabilityContext?.modules) return variables;
  return variables.filter((v) =>
    matchesCapability(
      v.requiredCapabilities,
      capabilityContext.modules!,
      capabilityContext.organization,
      capabilityContext.role,
    ),
  );
}

/**
 * The catalogue a design of this canvas kind offers in "Insert variable": the common list for quotes and invoices, and
 * for the letter kinds only the letter variables (`letter-variables.ts`): a letter has no totals, tax, payment terms or
 * due date. Labels are unique within the list.
 */
export function variablesForSchemaKind(
  kind: string | null | undefined,
  capabilityContext?: TemplateCapabilityContext,
): readonly TemplateVariable[] {
  if (isLetterSchemaKind(kind)) {
    return filterVariablesByCapabilities(LETTER_VARIABLES, capabilityContext);
  }
  return filterVariablesByCapabilities(TEMPLATE_VARIABLES, capabilityContext);
}

/**
 * Every key a design of this canvas kind may use without the unknown-variable warning: the picker list and, for the
 * letter kinds, the common document keys too, so a saved letter that used one of them stays valid though the picker no
 * longer offers it.
 */
export function knownVariablesForSchemaKind(
  kind: string | null | undefined,
): readonly TemplateVariable[] {
  return isLetterSchemaKind(kind)
    ? [...TEMPLATE_VARIABLES, ...LETTER_VARIABLES]
    : TEMPLATE_VARIABLES;
}

export type VariableContext = Record<string, string>;

/**
 * Present in the context of a real document: its additional details are known, so `{{custom.<label>}}` for a label the
 * document does not hold is empty rather than left as written. (The canvas sample context lacks it, so the token shows.)
 * The `*` cannot appear in a variable name, so a template cannot collide with it.
 */
const CUSTOM_FIELDS_KNOWN = "custom.*";

/**
 * The variable name of an additional detail's label: lower case, every run of characters that are not letters or digits
 * (any script) becomes one underscore, none at the ends. "Valuation period" is `custom.valuation_period`.
 */
export function customFieldSlug(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "_")
    .replace(/^_+|_+$/g, "");
}

/** `custom.<slug>` for each additional detail of the document and structured custom field map (first equal label wins). */
function customFieldContext(meta: Record<string, unknown>): VariableContext {
  const out: VariableContext = { [CUSTOM_FIELDS_KNOWN]: "1" };
  const typedValues =
    meta.custom_values && typeof meta.custom_values === "object"
      ? (meta.custom_values as Record<string, unknown>)
      : null;
  if (typedValues) {
    for (const [rawKey, rawVal] of Object.entries(typedValues)) {
      const slug = customFieldSlug(rawKey);
      if (slug && typeof rawVal === "string") out[`custom.${slug}`] = rawVal;
    }
  }
  for (const field of extraFields(meta)) {
    const slug = customFieldSlug(field.label);
    const key = `custom.${slug}`;
    if (slug && !Object.prototype.hasOwnProperty.call(out, key)) out[key] = field.value;
  }
  return out;
}

type OrgLike = { name?: unknown; [key: string]: unknown };

const str = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

function deriveShortName(name: string): string {
  const cleaned = name
    .replace(/\b(llc|l\.l\.c\.?|ltd|limited|inc|corp|co\.?)\b/gi, "")
    .trim();
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length >= 2 && words.length <= 5)
    return words.map((w) => w.charAt(0).toUpperCase()).join("");
  return words[0] ?? name;
}

function extractPoBox(address: string): string {
  const match = address.match(/P\.?\s*O\.?\s*Box\s*[:#]?\s*([A-Za-z0-9-]+)/i);
  return match ? `P.O. Box ${match[1]}` : "";
}

function companyContext(org: OrgLike): VariableContext {
  const meta =
    org.meta_json && typeof org.meta_json === "object"
      ? (org.meta_json as Record<string, unknown>)
      : null;
  const name = str(org.name);
  const shortName = str(org.short_name) || str(meta?.short_name) || (name ? deriveShortName(name) : "");
  const arabicName =
    str(org.name_arabic) ||
    str(org.arabic_name) ||
    str(meta?.name_arabic) ||
    str(meta?.arabic_name);
  return {
    "company.name": name,
    "company.short_name": shortName,
    "company.arabic_name": arabicName,
    "company.address": str(org.address),
    "company.email": str(org.email),
    "company.phone": str(org.phone),
    "company.tax_id": str(org.tax_id),
    "company.bank_details": str(org.bank_details),
  };
}

const KIND_LABEL: Record<string, string> = {
  quote: "Quote",
  invoice: "Invoice",
  receipt: "Receipt",
  letter: "Letter",
};

/** Real values for one document. Anything the document does not hold is an empty string, never an invented value. */
export function buildVariableContext(
  org: OrgLike,
  draft: DocumentDraft,
  saved?: Partial<DocumentRow>,
): VariableContext {
  const b = documentBreakdown(draft);
  const currency = draft.currencyCode || str(org.currency);
  if (saved) {
    for (const [key, minor, major] of [
      ["subtotal", "subtotal_minor", null],
      ["tax", "tax_amount_minor", null],
      ["total", "total_minor", "total"],
      ["retention", "retention_amount_minor", "retention_amount"],
      ["balance", "balance_due_minor", "balance_due"],
    ] as const) {
      if (saved[minor] != null) b[key] = saved[minor]!;
      else if (major && saved[major] != null)
        b[key] = savedMinor(null, saved[major]!, currency);
    }
  }
  const exp = exponentForCurrency(currency);
  const money = (minor: number) => decimalMoney(minor, exp);
  const meta = draft.metaJson;
  const paidMinor =
    typeof meta.paid_minor === "number"
      ? meta.paid_minor
      : Math.max(0, b.total - b.balance);
  const previousBilledMinor =
    typeof meta.previous_billed_minor === "number" ? meta.previous_billed_minor : 0;
  return {
    "doc.reference": draft.reference,
    "doc.kind": KIND_LABEL[draft.kind] ?? draft.kind,
    "doc.issue_date": draft.issueDate,
    "doc.due_date": draft.dueDate ?? "",
    "doc.status": draft.status,
    "doc.valuation_period": str(meta.valuation_period),
    "doc.contract_ref": str(meta.contract_ref),
    "doc.subcontract_no": str(meta.subcontract_no) || str(meta.contract_ref),
    "doc.billing_period": str(meta.billing_period) || str(meta.valuation_period),
    "doc.variation_ref": str(meta.variation_ref),
    "doc.payment_method": str(meta.payment_method),
    "doc.payment_ref": str(meta.payment_ref),
    "doc.outlet": str(meta.outlet),
    "doc.salesperson": str(meta.salesperson),
    "doc.vehicle": str(meta.vehicle),
    "doc.settlement_status": str(meta.settlement_status),
    "doc.notes": draft.notes,
    "doc.payment_terms": draft.paymentTerms,
    "doc.bank_details": draft.bankDetails.trim() || str(org.bank_details),
    "doc.salutation": draft.salutation,
    "client.name": draft.clientName,
    "client.short_name": str(meta.client_short_name) || deriveShortName(draft.clientName),
    "client.address": draft.clientAddress,
    "client.po_box": str(meta.client_po_box) || extractPoBox(draft.clientAddress),
    "client.attn": str(meta.client_attn) || str(meta.attn) || str(meta.attention),
    "client.email": draft.clientEmail,
    "client.tax_id": draft.clientTaxId,
    "project.name": draft.project,
    "project.subject": draft.subject,
    "project.site_address": str(meta.site_address) || str(meta.plot_number),
    "project.plot_number": str(meta.plot_number),
    "project.consultant": str(meta.consultant),
    ...companyContext(org),
    "totals.subtotal": money(b.subtotal),
    "totals.tax": money(b.tax),
    "totals.total": money(b.total),
    "totals.retention": money(b.retention),
    "totals.previous_billed": money(previousBilledMinor),
    "totals.paid": money(paidMinor),
    "totals.balance": money(b.balance),
    "totals.currency": currency,
    ...customFieldContext(meta),
  };
}

/** The worker roster columns that carry protected personal identity data. */
export const WORKER_PII_COLUMN_KEYS = ["document_id", "eid_expiry"] as const;
export const WORKER_PII_VARIABLE_KEYS = new Set([
  "employee.id",
  "employee.eid_expiry",
]);

function collectTexts(block: TemplateBlock): string[] {
  switch (block.type) {
    case "document_title":
      return [block.title, block.subtitle ?? "", block.referenceLabel ?? "", block.dateLabel ?? ""];
    case "party_card":
      return [block.title ?? "", block.customPartyName ?? ""];
    case "key_value_grid":
      return block.pairs.flatMap((p) => [p.label, p.value]);
    case "text":
      return [block.text];
    case "rich_text_section":
    case "callout_box":
      return [block.title ?? "", block.contentHtml];
    case "custom_table":
      return [
        block.title ?? "",
        ...block.columns.map((c) => c.label),
        ...block.rows.flatMap((r) => Object.values(r.cells)),
      ];
    case "roster_table":
      return [block.title ?? "", block.emptyMessage ?? "", ...block.columns.map((c) => c.label)];
    case "signature_matrix":
      return block.columns.flatMap((c) => [c.label, c.name ?? "", c.designation ?? ""]);
    case "payment_terms":
      return [block.title ?? "", ...block.terms];
    case "bank_details":
      return [
        block.title ?? "",
        block.intro ?? "",
        block.accountName,
        block.accountNumber,
        block.iban,
        block.bankName,
        block.branch ?? "",
        block.swiftCode ?? "",
      ];
    case "waterfall_totals":
      return block.items.map((i) => i.label);
    default:
      return [];
  }
}

/** Unique variable keys (`{{key}}`) referenced anywhere in a template schema. */
export function extractTemplateVariableKeys(
  schema: TemplateLayoutSchema | null | undefined,
): string[] {
  if (!schema) return [];
  const seen = new Set<string>();
  for (const row of schema.rows) {
    if (row.visible === false) continue;
    for (const col of row.columns) {
      for (const snippet of collectTexts(col.block)) {
        for (const m of snippet.matchAll(VARIABLE)) {
          if (m[1]) seen.add(m[1]);
        }
      }
    }
  }
  if (schema.pageConfig.footerText) {
    for (const m of schema.pageConfig.footerText.matchAll(VARIABLE)) {
      if (m[1]) seen.add(m[1]);
    }
  }
  return [...seen];
}

/**
 * True if printing/previewing a real document with this template requires revealing employee PII
 * (explicit PII roster columns or `employee.id` / `employee.eid_expiry` merge tags).
 */
export function templateRequiresWorkerPii(
  schema: TemplateLayoutSchema | null | undefined,
): boolean {
  if (!schema) return false;
  for (const row of schema.rows) {
    if (row.visible === false) continue;
    for (const col of row.columns) {
      if (col.block.type === "roster_table") {
        const hasPiiCol = col.block.columns.some(
          (c) =>
            c.visible !== false &&
            (WORKER_PII_COLUMN_KEYS as readonly string[]).includes(c.key),
        );
        if (hasPiiCol) return true;
      }
    }
  }
  return extractTemplateVariableKeys(schema).some((key) =>
    WORKER_PII_VARIABLE_KEYS.has(key),
  );
}

/**
 * Unified picker catalogue for Template Studio & Composers: exposes `company.*`, `client.*`, `project.*`,
 * `employee.*` / `letter.*` (when applicable), `doc.*` / `totals.*`, plus declared `custom.<key>` fields.
 */
export function variablesForTemplateStudio(
  schemaOrKind: TemplateLayoutSchema | string | null | undefined,
  capabilityContext?: TemplateCapabilityContext,
): readonly TemplateVariable[] {
  const schema =
    schemaOrKind && typeof schemaOrKind === "object" ? schemaOrKind : null;
  const kind: string | null | undefined = schema
    ? schema.kind
    : (schemaOrKind as string | null | undefined);
  const letterLike = isLetterSchemaKind(kind);

  const byKey = new Map<string, TemplateVariable>();
  const add = (v: TemplateVariable) => {
    if (!v.hidden && !byKey.has(v.key)) byKey.set(v.key, v);
  };

  if (letterLike) {
    for (const v of LETTER_VARIABLES) add(v);
    for (const v of filterVariablesByCapabilities(PICKER_VARIABLES, capabilityContext)) {
      if (v.group === "Company" || v.group === "Client" || v.group === "Project" || v.generic) {
        add(v);
      }
    }
  } else {
    for (const v of filterVariablesByCapabilities(PICKER_VARIABLES, capabilityContext)) {
      add(v);
    }
  }

  for (const field of schema?.customFields ?? []) {
    const slug = customFieldSlug(field.key || field.label);
    if (!slug) continue;
    const key = `custom.${slug}`;
    byKey.set(key, {
      key,
      label: field.label,
      group: "Custom fields",
      dataType: field.type === "number" ? "number" : field.type === "date" ? "date" : "text",
    });
  }

  return [...byKey.values()];
}

/**
 * Every variable known to the template validator (picker + compatibility keys + declared custom fields + static custom.1..3).
 */
export function knownVariablesForTemplate(
  schemaOrKind: TemplateLayoutSchema | string | null | undefined,
): readonly TemplateVariable[] {
  const schema =
    schemaOrKind && typeof schemaOrKind === "object" ? schemaOrKind : null;
  const kind: string | null | undefined = schema
    ? schema.kind
    : (schemaOrKind as string | null | undefined);
  const byKey = new Map<string, TemplateVariable>();
  for (const v of knownVariablesForSchemaKind(kind)) byKey.set(v.key, v);
  for (const field of schema?.customFields ?? []) {
    const slug = customFieldSlug(field.key || field.label);
    if (!slug) continue;
    const key = `custom.${slug}`;
    byKey.set(key, {
      key,
      label: field.label,
      group: "Custom fields",
    });
  }
  return [...byKey.values()];
}

/** Sample values for `schema.customFields` when previewing a template in Studio / thumbnails (no real PII). */
export function customFieldSampleContext(
  schema: TemplateLayoutSchema | null | undefined,
): VariableContext {
  const out: VariableContext = {};
  for (const field of schema?.customFields ?? []) {
    const slug = customFieldSlug(field.key || field.label);
    if (!slug) continue;
    out[`custom.${slug}`] =
      field.defaultValue?.trim() ||
      (field.type === "date"
        ? "2026-12-01"
        : field.type === "number"
          ? "10"
          : `Sample ${field.label}`);
  }
  return out;
}

/** Sample values for the canvas and the preview; the company side is real where the organization has set it. */
export function sampleVariableContext(
  kind: string,
  org?: OrgLike,
  schema?: TemplateLayoutSchema | null,
): VariableContext {
  const today = new Date().toISOString().slice(0, 10);
  const real = org
    ? Object.fromEntries(
        Object.entries(companyContext(org)).filter(([, v]) => v),
      )
    : {};
  return {
    ...customFieldSampleContext(schema),
    "doc.reference":
      kind === "letter" ? "LTR-2026-001" : kind === "receipt" ? "RCP-2026-001" : "SAMPLE-001",
    "doc.kind": KIND_LABEL[kind] ?? "Document",
    "doc.issue_date": today,
    "doc.due_date": "2026-11-29",
    "doc.status": kind === "receipt" ? "paid" : "draft",
    "doc.valuation_period": "01 Nov 2026 - 30 Nov 2026",
    "doc.contract_ref": "CONTRACT-001",
    "doc.subcontract_no": "SC-2026-014",
    "doc.billing_period": "01 Nov 2026 - 30 Nov 2026",
    "doc.variation_ref": "VO-004 / RFI-19",
    "doc.payment_method": "UPI / QR",
    "doc.payment_ref": "UTR-90421831",
    "doc.outlet": "Main Counter",
    "doc.salesperson": "Counter Staff",
    "doc.vehicle": "Dispatch Van 01",
    "doc.settlement_status": "Paid in full",
    "doc.notes": "Sample note for the customer.",
    "doc.payment_terms": "Payment due within 30 days of invoice date.",
    "doc.bank_details":
      (real["company.bank_details"] as string | undefined) ||
      "Sample Bank, Account 0000000000",
    "doc.salutation": "Dear Sir/Madam,",
    "client.name": "Sample Client",
    "client.short_name": "SC",
    "client.address": "Sample address, Sample city",
    "client.po_box": "P.O. Box 00000",
    "client.attn": "Project / Safety Manager",
    "client.email": "sample.client@example.com",
    "client.tax_id": "100000000000003",
    "project.name": "Sample project",
    "project.subject": "Sample subject",
    "project.site_address": "Plot 421-B, Industrial Zone",
    "project.plot_number": "Plot 421-B, Downtown",
    "project.consultant": "Consultant Engineer LLC",
    "company.name": "Sample Company LLC",
    "company.short_name": "SC",
    "company.arabic_name": "شركة نموذجية ذ.م.م",
    "company.address": "Sample company address",
    "company.email": "info@example.com",
    "company.phone": "+000 000 0000",
    "company.tax_id": "000000000000000",
    "company.bank_details": "Sample Bank, Account 0000000000",
    ...real,
    "totals.subtotal": "6,800.00",
    "totals.tax": "340.00",
    "totals.total": "7,140.00",
    "totals.retention": "357.00",
    "totals.previous_billed": "18,500.00",
    "totals.paid": "7,140.00",
    "totals.balance": kind === "receipt" ? "0.00" : "7,140.00",
    "totals.currency": "AED",
    "custom.field_name": "Sample detail",
    // Letters also show sample people, pay and dates; every other kind is unchanged.
    ...(isLetterSchemaKind(kind) ? letterSampleValues(real) : {}),
  };
}

const VARIABLE = /\{\{\s*([\w.\p{L}\p{N}]+)\s*\}\}/gu;

/** The value of a key, or undefined when the context does not know it. */
function lookup(key: string, ctx: VariableContext): string | undefined {
  if (Object.prototype.hasOwnProperty.call(ctx, key)) return ctx[key];
  if (
    key.startsWith("custom.") &&
    Object.prototype.hasOwnProperty.call(ctx, CUSTOM_FIELDS_KNOWN)
  )
    return "";
  return undefined;
}

/** Replaces `{{key}}` anywhere in the text (whitespace inside the braces is fine); an unknown key is left as written. */
export function resolveVariables(text: string, ctx: VariableContext): string {
  return text.replace(VARIABLE, (whole, key: string) => lookup(key, ctx) ?? whole);
}

/**
 * Like `resolveVariables`, but a line that holds variables and whose every variable resolved to empty is dropped (it
 * would print a dangling label such as "Valuation period:"). Lines with no variable, or with at least one value, are
 * kept as they are. Returns the text exactly as `resolveVariables` would when no line is dropped.
 */
export function resolveDroppingEmptyLines(text: string, ctx: VariableContext): string {
  const lines = text.split(/\r?\n/);
  const kept = lines.filter((line) => {
    let found = 0;
    let filled = 0;
    for (const match of line.matchAll(VARIABLE)) {
      found += 1;
      const value = lookup(match[1]!, ctx);
      if (value === undefined || value.trim() !== "") filled += 1;
    }
    return found === 0 || filled > 0;
  });
  return kept.length === lines.length
    ? resolveVariables(text, ctx)
    : kept.map((line) => resolveVariables(line, ctx)).join("\n");
}
