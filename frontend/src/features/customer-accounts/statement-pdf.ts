import type { AccountEntry, AccountStatement } from "../../api/accounts";
import type { PdfBlock, PdfDocumentSpec } from "../../document-engine/types";
import { customTable } from "../../domain/custom-table";
import { decimalMoney, exponentForCurrency } from "../../domain/money";
import { formatTaxRate } from "../../domain/sales-tax";
import {
  coverageText,
  entryTaxView,
  isSettleable,
  isVoid,
  methodLabel,
  quantityLabel,
  settlementWord,
  settlesText,
} from "./model";

/** What a taxed entry's PDF header says about the tax: its name ("GST", "VAT", "Tax") and the registration number. */
export type PdfTax = { label: string; registrationNumber: string };

export type PdfOrg = {
  id: number;
  name: string;
  currency: string;
  email?: unknown;
  phone?: unknown;
  /** Only used by a PDF of an entry recorded with tax; every other PDF is the same with or without it. */
  tax?: PdfTax;
};

/** "GST No.: 29ABCDE1234F1Z5" for the header of a taxed PDF; null when the shop has no registration number. */
export function taxRegistrationLine(tax: PdfTax | undefined): string | null {
  return tax && tax.registrationNumber
    ? `${tax.label} No.: ${tax.registrationNumber}`
    : null;
}

/** Plain decimal with the currency code in front, as in the invoice statement PDF. */
export function pdfAmount(minor: number, currency: string): string {
  return `${currency} ${decimalMoney(minor, exponentForCurrency(currency))}`;
}

const typeWord: Record<string, string> = {
  SALE: "Sale",
  PAYMENT: "Payment",
  RETURN: "Return",
  REFUND: "Refund",
  OPENING: "Opening balance",
  ADJUSTMENT: "Adjustment",
};

/** The "details" cell of a statement row: what it is, its lines, what it settled and the note. */
export function entryDetails(
  entry: AccountEntry,
  all: readonly AccountEntry[],
): string {
  const parts: string[] = [typeWord[entry.entry_type] ?? entry.entry_type];
  if (entry.method) parts[0] += ` (${methodLabel(entry.method)})`;
  if (entry.lines.length > 0)
    parts.push(
      entry.lines
        .map((line) => {
          const covered = coverageText(line);
          return `${line.description} x ${quantityLabel(line.quantity)}${covered ? ` [${covered}]` : ""}`;
        })
        .join("; "),
    );
  const settles = settlesText(entry, all);
  if (settles) parts.push(settles);
  if (entry.note) parts.push(entry.note);
  if (isVoid(entry))
    parts.push(`VOID${entry.void_reason ? `: ${entry.void_reason}` : ""}`);
  return parts.join(" - ");
}

/** " - Subtotal ...; GST 18% ..." for a statement row of an entry recorded with tax; empty for every other entry. */
function taxDetails(
  entry: AccountEntry,
  amount: (minor: number) => string,
  label: string,
): string {
  const view = entryTaxView(entry);
  if (!view) return "";
  const rates = view.breakdown
    .map((row) => `${formatTaxRate(row.rate)} ${amount(row.tax_minor)}`)
    .join(", ");
  return ` - Subtotal ${amount(view.subtotalMinor)}; ${label}${view.inclusive ? " (included)" : ""} ${rates || amount(view.taxMinor)}`;
}

/** The "status" cell: Paid / Partly paid / Open with the amount left, and Overdue. */
export function entryStatus(entry: AccountEntry, currency: string): string {
  if (isVoid(entry)) return "VOID";
  if (!isSettleable(entry)) return "";
  const word = settlementWord(entry);
  const left =
    entry.remaining_minor > 0
      ? ` (${pdfAmount(entry.remaining_minor, currency)} left)`
      : "";
  return `${word}${left}${entry.overdue ? " - OVERDUE" : ""}`;
}

/**
 * Customer account statement in the style of the invoice statement (`clients/statement.ts`): organization header,
 * customer block, summary table and one row per entry with running balance. Amounts are the server's saved minor
 * units; nothing is recomputed here.
 */
export function accountStatementPdfSpec(
  org: PdfOrg,
  statement: AccountStatement,
  date: string,
): PdfDocumentSpec {
  const currency = statement.currency || org.currency;
  const amount = (minor: number) => pdfAmount(minor, currency);
  const { client, summary, entries } = statement;
  // Tax appears only when the statement carries some; otherwise the document is exactly what it was without tax support.
  const taxCharged = summary.total_tax_minor ?? 0;
  const taxed =
    taxCharged > 0 || entries.some((entry) => entryTaxView(entry) !== null);
  const tax: PdfTax | undefined = statement.tax
    ? {
        label: statement.tax.label || "Tax",
        registrationNumber: statement.tax.registration_number,
      }
    : org.tax;
  const taxLabel = tax?.label || "Tax";
  const period =
    statement.from || statement.to
      ? `Period: ${statement.from ?? "start"} to ${statement.to ?? "today"}`
      : "Period: all entries";
  const blocks: PdfBlock[] = [
    { type: "text", text: `Date: ${date}` },
    { type: "text", text: "CUSTOMER:", bold: true },
    { type: "text", text: client.name, bold: true, size: 13 },
    ...[client.phone, client.email]
      .filter(Boolean)
      .map((text) => ({ type: "text" as const, text, size: 9 })),
    { type: "text", text: period, size: 9 },
  ];
  blocks.push({
    type: "table",
    currency,
    table: customTable({
      label: "SUMMARY",
      headers: [
        "BALANCE DUE",
        "OVERDUE",
        "TOTAL SALES",
        ...(taxCharged > 0 ? ["TAX CHARGED"] : []),
        "TOTAL RECEIVED",
        "CREDIT ON ACCOUNT",
      ],
      rows: [
        [
          amount(summary.balance_due_minor),
          amount(summary.overdue_minor),
          amount(summary.total_sales_minor),
          ...(taxCharged > 0 ? [amount(taxCharged)] : []),
          amount(summary.total_received_minor),
          amount(summary.credit_balance_minor),
        ],
      ],
      showSubtotal: false,
      showTotal: false,
      fontSize: 8,
    }),
  });
  if (statement.from)
    blocks.push({
      type: "text",
      text: `Balance brought forward: ${amount(statement.opening_balance_minor)}`,
      size: 9,
    });
  blocks.push(
    { type: "text", text: "ACCOUNT ENTRIES", bold: true },
    {
      type: "table",
      currency,
      table: customTable({
        headers: [
          "DATE",
          "REF #",
          "DETAILS",
          "DEBIT",
          "CREDIT",
          "BALANCE",
          "STATUS",
        ],
        rows: entries.map((entry) => {
          const live = !isVoid(entry);
          return [
            entry.entry_date,
            entry.reference_no || "—",
            entryDetails(entry, entries) + taxDetails(entry, amount, taxLabel),
            live && entry.direction === "DEBIT"
              ? amount(entry.amount_minor)
              : "",
            live && entry.direction === "CREDIT"
              ? amount(entry.amount_minor)
              : "",
            live && entry.running_balance_minor !== null
              ? amount(entry.running_balance_minor)
              : "",
            entryStatus(entry, currency),
          ];
        }),
        fontSize: 8,
        cellPadding: 4,
        showSubtotal: false,
        showTotal: false,
      }),
    },
  );
  const closing = statement.closing_balance_minor;
  blocks.push({
    type: "money",
    label: closing < 0 ? "CREDIT ON ACCOUNT" : "BALANCE DUE",
    minor: Math.abs(closing),
    currency,
    boxed: true,
  });
  return {
    orgId: org.id,
    title: "STATEMENT OF ACCOUNT",
    reference: "",
    branding: {
      orgId: org.id,
      name: org.name.toUpperCase() || "STATEMENT",
      details: [
        ...[org.email, org.phone].filter(
          (v): v is string => typeof v === "string" && !!v,
        ),
        ...(taxed ? [taxRegistrationLine(tax) ?? ""].filter(Boolean) : []),
      ],
    },
    blocks,
    page: { margin: 40 },
  };
}
