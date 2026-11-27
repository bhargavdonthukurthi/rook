import type { AccountEntry, AccountStatement } from "../../api/accounts";
import type {
  PdfBlock,
  PdfCellBlock,
  PdfDocumentSpec,
} from "../../document-engine/types";
import { customTable } from "../../domain/custom-table";
import { formatTaxRate, orgTaxJurisdiction } from "../../domain/sales-tax";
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
import {
  amountToIndianWords,
  buildA4A5PartyMetaColumns,
  buildBankAndUpiFooterBlocks,
  buildOrgBranding,
  isIndianCurrency,
  pdfAmount,
  receiptPages,
  taxRegistrationLine,
  type PdfOrg,
  type PdfTax,
} from "./pdf-common";

export {
  pdfAmount,
  taxRegistrationLine,
  type PdfOrg,
  type PdfTax,
} from "./pdf-common";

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

export type StatementAgingBuckets = {
  currentMinor: number;
  days1To15Minor: number;
  days16To30Minor: number;
  daysOver30Minor: number;
};

function utcDayMillis(iso: string | null | undefined): number | null {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return null;
  const ms = Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Computes overdue aging buckets (`Current | 1-15d | 16-30d | 30d+`) across open debit entries
 * relative to `asOfDate`.
 */
export function computeStatementAgingBuckets(
  entries: readonly AccountEntry[],
  asOfDate: string,
): StatementAgingBuckets {
  const asOfMs = utcDayMillis(asOfDate);
  const buckets: StatementAgingBuckets = {
    currentMinor: 0,
    days1To15Minor: 0,
    days16To30Minor: 0,
    daysOver30Minor: 0,
  };
  for (const entry of entries) {
    if (isVoid(entry) || entry.direction !== "DEBIT") continue;
    const rem = entry.remaining_minor ?? 0;
    if (rem <= 0) continue;
    const dueMs = utcDayMillis(entry.due_date || entry.entry_date);
    if (asOfMs === null || dueMs === null) {
      buckets.currentMinor += rem;
      continue;
    }
    const daysPastDue = Math.floor((asOfMs - dueMs) / 86_400_000);
    if (daysPastDue <= 0) buckets.currentMinor += rem;
    else if (daysPastDue <= 15) buckets.days1To15Minor += rem;
    else if (daysPastDue <= 30) buckets.days16To30Minor += rem;
    else buckets.daysOver30Minor += rem;
  }
  return buckets;
}

export function formatDrCrBalance(minor: number, currency: string): string {
  if (minor === 0) return pdfAmount(0, currency);
  return minor > 0
    ? `${pdfAmount(minor, currency)} Dr`
    : `${pdfAmount(-minor, currency)} Cr`;
}

function legacyAccountStatementPdfSpec(
  org: PdfOrg,
  statement: AccountStatement,
  date: string,
): PdfDocumentSpec {
  const currency = statement.currency || org.currency;
  const amount = (minor: number) => pdfAmount(minor, currency);
  const { client, summary, entries } = statement;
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

/**
 * Indian Retail Customer Statement (A4 Portrait):
 * Date range, 4-box KPI strip (`Opening | Billed | Paid | Closing Due`),
 * `Dr / Cr` running ledger starting with `Opening Balance`,
 * 1-line overdue aging strip (`Current | 1-15d | 16-30d | 30d+`),
 * and Bank + UPI QR footer when balance > 0.
 */
export function accountStatementPdfSpec(
  org: PdfOrg,
  statement: AccountStatement,
  date: string,
): PdfDocumentSpec {
  const currency = statement.currency || org.currency;
  const isUae = orgTaxJurisdiction(org) === "uae";
  if (isUae || !isIndianCurrency(currency)) {
    return legacyAccountStatementPdfSpec(org, statement, date);
  }

  const amount = (minor: number) => pdfAmount(minor, currency);
  const { client, summary, entries } = statement;
  const taxCharged = summary.total_tax_minor ?? 0;
  const fallbackLabel = "GST";
  const rawTax = statement.tax
    ? {
        label: statement.tax.label || fallbackLabel,
        registrationNumber: statement.tax.registration_number,
      }
    : org.tax;
  const tax: PdfTax | undefined = rawTax
    ? {
        ...rawTax,
        label:
          isUae && rawTax.label.trim().toUpperCase() === "GST"
            ? "VAT"
            : rawTax.label,
      }
    : undefined;
  const taxLabel = tax?.label || fallbackLabel;
  const hasGstin = Boolean(tax?.registrationNumber?.trim());
  const periodLabel =
    statement.from || statement.to
      ? `${statement.from ?? "Start"} to ${statement.to ?? date}`
      : `All entries up to ${date}`;

  const closing = statement.closing_balance_minor;
  const aging = computeStatementAgingBuckets(entries, date);

  const leftParty: PdfCellBlock[] = [
    { type: "text", text: "CUSTOMER", bold: true, size: 8, color: "muted" },
    { type: "text", text: client.name, bold: true, size: 12 },
    ...(client.phone
      ? [{ type: "text" as const, text: `Phone: ${client.phone}`, size: 8.5 }]
      : []),
    ...(client.email
      ? [{ type: "text" as const, text: `Email: ${client.email}`, size: 8.5 }]
      : []),
  ];
  const rightMeta: PdfCellBlock[] = [
    { type: "text", text: `Statement Date: ${date}`, bold: true, size: 9, align: "right" },
    { type: "text", text: `Period: ${periodLabel}`, size: 8.5, align: "right" },
    ...(client.credit_days !== null && client.credit_days !== undefined
      ? [
          {
            type: "text" as const,
            text: `Credit Terms: ${client.credit_days} days`,
            size: 8.5,
            align: "right" as const,
          },
        ]
      : []),
  ];

  const blocks: PdfBlock[] = [
    buildA4A5PartyMetaColumns(leftParty, rightMeta),
    { type: "rule", spacing: 4 },
    {
      type: "table",
      currency,
      columnAlign: ["right", "right", "right", "right"],
      table: customTable({
        label: "ACCOUNT SUMMARY",
        headers: [
          "OPENING",
          "BILLED",
          "PAID",
          closing < 0 ? "CLOSING CREDIT" : "CLOSING DUE",
        ],
        rows: [
          [
            formatDrCrBalance(statement.opening_balance_minor, currency),
            amount(summary.total_sales_minor),
            amount(summary.total_received_minor),
            amount(Math.abs(closing)),
          ],
        ],
        showSubtotal: false,
        showTotal: false,
        fontSize: 8.5,
        cellPadding: 5,
      }),
    },
    ...(taxCharged > 0
      ? [
          {
            type: "text" as const,
            text: `Total ${taxLabel} charged in period: ${amount(taxCharged)}`,
            size: 8,
            color: "muted" as const,
          },
        ]
      : []),
    {
      type: "text",
      text: `Overdue Aging — Current: ${amount(aging.currentMinor)} | 1-15d: ${amount(aging.days1To15Minor)} | 16-30d: ${amount(aging.days16To30Minor)} | 30d+: ${amount(aging.daysOver30Minor)}`,
      size: 8.5,
      bold: summary.overdue_minor > 0,
      color: summary.overdue_minor > 0 ? "warning" : "muted",
    },
    {
      type: "table",
      currency,
      columnAlign: ["left", "left", "left", "right", "right", "right"],
      table: customTable({
        label: "LEDGER (DR / CR)",
        headers: ["DATE", "REF #", "PARTICULARS", "DR", "CR", "BALANCE"],
        columnWidths: [60, 64, 215, 58, 58, 68],
        rows: [
          [
            statement.from || "—",
            "—",
            "Opening Balance",
            "",
            "",
            formatDrCrBalance(statement.opening_balance_minor, currency),
          ],
          ...entries.map((entry) => {
            const live = !isVoid(entry);
            const statusSuffix = entryStatus(entry, currency);
            const particulars = [
              entryDetails(entry, entries) + taxDetails(entry, amount, taxLabel),
              statusSuffix ? `[${statusSuffix}]` : "",
            ]
              .filter(Boolean)
              .join(" ");
            return [
              entry.entry_date,
              entry.reference_no || "—",
              particulars,
              live && entry.direction === "DEBIT"
                ? amount(entry.amount_minor)
                : "",
              live && entry.direction === "CREDIT"
                ? amount(entry.amount_minor)
                : "",
              live && entry.running_balance_minor !== null
                ? formatDrCrBalance(entry.running_balance_minor, currency)
                : isVoid(entry)
                  ? "VOID"
                  : "",
            ];
          }),
        ],
        fontSize: 7.5,
        cellPadding: 3.5,
        showSubtotal: false,
        showTotal: false,
      }),
    },
    {
      type: "money",
      label: closing < 0 ? "CREDIT ON ACCOUNT" : "BALANCE DUE",
      minor: Math.abs(closing),
      currency,
      boxed: true,
    },
  ];

  if (closing > 0) {
    blocks.push({
      type: "text",
      text: `Amount due in words: ${amountToIndianWords(closing, currency)}`,
      size: 8.5,
      bold: true,
    });
  }

  const orgWithTax: PdfOrg = { ...org, tax };
  const footer =
    closing > 0
      ? buildBankAndUpiFooterBlocks(orgWithTax, {
          qrAmountMinor: closing,
          currency,
          referenceNo: `STMT-${client.id}`,
          showUpiQr: true,
          compact: false,
        })
      : { blocks: [], qrImage: undefined };
  blocks.push(...footer.blocks);

  return {
    orgId: org.id,
    title: "STATEMENT OF ACCOUNT",
    reference: "",
    branding: buildOrgBranding(orgWithTax, "STATEMENT", hasGstin, footer.qrImage),
    blocks,
    page: receiptPages.a4,
  };
}
