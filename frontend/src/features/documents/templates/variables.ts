import type { DocumentDraft } from "../../../domain/document";
import { documentBreakdown } from "../../../domain/document";
import { decimalMoney, exponentForCurrency } from "../../../domain/money";
import { savedMinor, type DocumentRow } from "../model";

/**
 * The `{{key}}` merge fields a template's text can use. The canvas shows sample values (`sampleVariableContext`), a
 * printed document shows the real ones (`buildVariableContext`), and `resolveVariables` is the one replacement both use.
 */

export interface TemplateVariable {
  key: string;
  label: string;
  group: "Document" | "Client" | "Company" | "Project" | "Totals";
}

export const TEMPLATE_VARIABLES: readonly TemplateVariable[] = [
  { key: "doc.reference", label: "Reference number", group: "Document" },
  { key: "doc.kind", label: "Document type", group: "Document" },
  { key: "doc.issue_date", label: "Issue date", group: "Document" },
  { key: "doc.due_date", label: "Due / valid until date", group: "Document" },
  { key: "doc.status", label: "Status", group: "Document" },
  { key: "doc.valuation_period", label: "Valuation period", group: "Document" },
  { key: "doc.contract_ref", label: "Contract reference", group: "Document" },
  { key: "doc.notes", label: "Notes", group: "Document" },
  { key: "doc.payment_terms", label: "Payment terms", group: "Document" },
  { key: "doc.bank_details", label: "Bank details", group: "Document" },
  { key: "doc.salutation", label: "Salutation", group: "Document" },
  { key: "client.name", label: "Client name", group: "Client" },
  { key: "client.address", label: "Client address", group: "Client" },
  { key: "client.email", label: "Client email", group: "Client" },
  { key: "project.name", label: "Project name", group: "Project" },
  { key: "project.subject", label: "Subject", group: "Project" },
  { key: "project.plot_number", label: "Plot number", group: "Project" },
  { key: "project.consultant", label: "Consultant", group: "Project" },
  { key: "company.name", label: "Company name", group: "Company" },
  { key: "company.address", label: "Company address", group: "Company" },
  { key: "company.email", label: "Company email", group: "Company" },
  { key: "company.phone", label: "Company phone", group: "Company" },
  { key: "company.tax_id", label: "Company tax number", group: "Company" },
  { key: "totals.subtotal", label: "Subtotal", group: "Totals" },
  { key: "totals.tax", label: "Tax", group: "Totals" },
  { key: "totals.total", label: "Total", group: "Totals" },
  { key: "totals.retention", label: "Retention", group: "Totals" },
  { key: "totals.balance", label: "Balance due", group: "Totals" },
  { key: "totals.currency", label: "Currency", group: "Totals" },
];

export type VariableContext = Record<string, string>;

type OrgLike = { name?: unknown; [key: string]: unknown };

const str = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

function companyContext(org: OrgLike): VariableContext {
  return {
    "company.name": str(org.name),
    "company.address": str(org.address),
    "company.email": str(org.email),
    "company.phone": str(org.phone),
    "company.tax_id": str(org.tax_id),
  };
}

const KIND_LABEL: Record<string, string> = {
  quote: "Quote",
  invoice: "Invoice",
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
  return {
    "doc.reference": draft.reference,
    "doc.kind": KIND_LABEL[draft.kind] ?? draft.kind,
    "doc.issue_date": draft.issueDate,
    "doc.due_date": draft.dueDate ?? "",
    "doc.status": draft.status,
    "doc.valuation_period": str(meta.valuation_period),
    "doc.contract_ref": str(meta.contract_ref),
    "doc.notes": draft.notes,
    "doc.payment_terms": draft.paymentTerms,
    "doc.bank_details": draft.bankDetails,
    "doc.salutation": draft.salutation,
    "client.name": draft.clientName,
    "client.address": draft.clientAddress,
    "client.email": draft.clientEmail,
    "project.name": draft.project,
    "project.subject": draft.subject,
    "project.plot_number": str(meta.plot_number),
    "project.consultant": str(meta.consultant),
    ...companyContext(org),
    "totals.subtotal": money(b.subtotal),
    "totals.tax": money(b.tax),
    "totals.total": money(b.total),
    "totals.retention": money(b.retention),
    "totals.balance": money(b.balance),
    "totals.currency": currency,
  };
}

/** Sample values for the canvas and the preview; the company side is real where the organization has set it. */
export function sampleVariableContext(
  kind: string,
  org?: OrgLike,
): VariableContext {
  const today = new Date().toISOString().slice(0, 10);
  const real = org
    ? Object.fromEntries(
        Object.entries(companyContext(org)).filter(([, v]) => v),
      )
    : {};
  return {
    "doc.reference": kind === "letter" ? "LTR-2026-001" : "SAMPLE-001",
    "doc.kind": KIND_LABEL[kind] ?? "Document",
    "doc.issue_date": today,
    "doc.due_date": "2026-11-29",
    "doc.status": "draft",
    "doc.valuation_period": "01 Nov 2026 - 30 Nov 2026",
    "doc.contract_ref": "CONTRACT-001",
    "doc.notes": "Sample note for the customer.",
    "doc.payment_terms": "Payment due within 30 days of invoice date.",
    "doc.bank_details": "Sample Bank, Account 0000000000",
    "doc.salutation": "Dear Sir/Madam,",
    "client.name": "Sample Client",
    "client.address": "Sample address, Sample city",
    "client.email": "sample.client@example.com",
    "project.name": "Sample project",
    "project.subject": "Sample subject",
    "project.plot_number": "Plot 421-B, Downtown",
    "project.consultant": "Consultant Engineer LLC",
    "company.name": "Sample Company LLC",
    "company.address": "Sample company address",
    "company.email": "info@example.com",
    "company.phone": "+000 000 0000",
    "company.tax_id": "000000000000000",
    ...real,
    "totals.subtotal": "6,800.00",
    "totals.tax": "340.00",
    "totals.total": "7,140.00",
    "totals.retention": "357.00",
    "totals.balance": "7,140.00",
    "totals.currency": "AED",
  };
}

/** Replaces `{{key}}` anywhere in the text (whitespace inside the braces is fine); an unknown key is left as written. */
export function resolveVariables(text: string, ctx: VariableContext): string {
  return text.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (whole, key: string) =>
    Object.prototype.hasOwnProperty.call(ctx, key) ? ctx[key]! : whole,
  );
}
