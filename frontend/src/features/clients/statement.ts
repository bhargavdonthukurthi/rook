import type {
  Client,
  Project,
  ClientDocument,
} from "../../api/resource-schemas";
import type { PdfDocumentSpec, PdfBlock } from "../../document-engine/types";
import { splitAddressLines } from "../../domain/address";
import { customTable } from "../../domain/custom-table";
import {
  normalizeCurrency,
  exponentForCurrency,
  toMinor,
  safeMinor,
  sumMinor,
  decimalMoney,
} from "../../domain/money";
export type CurrencySummary = {
  currency: string;
  contract: number;
  billed: number;
  held: number;
  released: number;
  outstanding: number;
};
export type StatementModel = {
  groups: CurrencySummary[];
  projects: { project: Project; groups: CurrencySummary[] }[];
  invoices: {
    document: ClientDocument;
    currency: string;
    total: number;
    retention: number;
    outstanding: number;
  }[];
  currencyConflict: boolean;
};
export function transactionCurrency(
  d: ClientDocument,
  orgCurrency: string,
): string {
  const value =
    d.currency ||
    d.currency_code ||
    (typeof d.meta_json.currency === "string" ? d.meta_json.currency : "") ||
    orgCurrency;
  const currency = normalizeCurrency(value);
  if (!currency)
    throw new RangeError(
      "A transaction currency is not recognized. Review its saved currency before exporting.",
    );
  return currency;
}
export function savedMinor(
  minor: number | null | undefined,
  major: number,
  currency: string,
): number {
  return minor == null
    ? toMinor(major, exponentForCurrency(currency))
    : safeMinor(minor);
}
/** Approved presentation correction: separate currencies, preserve all invoice-kind records and stored server amounts. */
export function buildStatement(
  orgCurrency: string,
  projects: readonly Project[],
  documents: readonly ClientDocument[],
): StatementModel {
  const orgCode = normalizeCurrency(orgCurrency);
  if (!orgCode)
    throw new RangeError("Organization currency is not recognized.");
  const aggregate = (
    selected: readonly Project[],
    invoices: StatementModel["invoices"],
  ) => {
    const groups = new Map<string, CurrencySummary>();
    const group = (currency: string) => {
      let g = groups.get(currency);
      if (!g) {
        g = {
          currency,
          contract: 0,
          billed: 0,
          held: 0,
          released: 0,
          outstanding: 0,
        };
        groups.set(currency, g);
      }
      return g;
    };
    for (const p of selected) {
      const g = group(orgCode);
      g.contract = sumMinor([
        g.contract,
        savedMinor(p.contract_value_minor, p.contract_value, orgCode),
      ]);
    }
    for (const {
      document: d,
      currency,
      total,
      retention,
      outstanding,
    } of invoices) {
      const g = group(currency);
      g.billed = sumMinor([g.billed, total]);
      g.outstanding = sumMinor([g.outstanding, outstanding]);
      g.held = sumMinor([
        g.held,
        d.status === "paid_retention" && d.retention_status === "held"
          ? retention
          : 0,
      ]);
      g.released = sumMinor([
        g.released,
        d.retention_status === "released" ? retention : 0,
      ]);
    }
    return [...groups.values()].sort((a, b) =>
      a.currency.localeCompare(b.currency),
    );
  };
  const invoices = documents
    .filter((d) => d.kind === "invoice")
    .map((d) => {
      const currency = transactionCurrency(d, orgCurrency);
      return {
        document: d,
        currency,
        total: savedMinor(d.total_minor, d.total, currency),
        retention: savedMinor(
          d.retention_amount_minor,
          d.retention_amount,
          currency,
        ),
        outstanding: savedMinor(d.balance_due_minor, d.balance_due, currency),
      };
    });
  const currencyConflict = invoices.some(({ document: d, currency }) => {
    const meta = d.meta_json.currency;
    return (
      !!(d.currency || d.currency_code) &&
      typeof meta === "string" &&
      !!meta.trim() &&
      normalizeCurrency(meta) !== currency
    );
  });
  return {
    groups: aggregate(projects, invoices),
    projects: projects.map((project) => ({
      project,
      groups: aggregate(
        [project],
        invoices.filter((i) => i.document.project_id === project.id),
      ),
    })),
    invoices,
    currencyConflict,
  };
}
export const statementCurrencyWarning =
  "Some display currency metadata differs from the stored document currency. Stored document currency is used.";
export function statementPdfSpec(
  org: { id: number; name: string; email?: unknown; phone?: unknown },
  client: Client,
  model: StatementModel,
  date: string,
): PdfDocumentSpec {
  const amount = (value: number, currency: string) =>
    `${currency} ${decimalMoney(value, exponentForCurrency(currency))}`;
  const blocks: PdfBlock[] = [
    { type: "text", text: `Date: ${date}` },
    { type: "text", text: "CLIENT / CONTRACTOR:", bold: true },
    { type: "text", text: client.name, bold: true, size: 13 },
    ...[client.email, client.phone, ...splitAddressLines(client.address)]
      .filter(Boolean)
      .map((text) => ({ type: "text" as const, text, size: 9 })),
  ];
  if (model.currencyConflict)
    blocks.push({ type: "text", text: statementCurrencyWarning });
  blocks.push({
    type: "table",
    currency: model.groups[0]?.currency ?? "USD",
    table: customTable({
      label: "SUMMARY BY CURRENCY",
      headers: [
        "CURRENCY",
        "TOTAL CONTRACTED",
        "GROSS BILLED",
        "RETENTION HELD",
        "RELEASED",
        "OUTSTANDING",
      ],
      rows: model.groups.map((g) => [
        g.currency,
        ...(
          ["contract", "billed", "held", "released", "outstanding"] as const
        ).map((key) => amount(g[key], g.currency)),
      ]),
      showSubtotal: false,
      showTotal: false,
      fontSize: 8,
    }),
  });
  blocks.push(
    { type: "text", text: "PROJECTS SUMMARY", bold: true },
    {
      type: "table",
      currency: model.groups[0]?.currency ?? "USD",
      table: customTable({
        headers: [
          "PROJECT NAME",
          "CURRENCY",
          "CONTRACT VALUE",
          "GROSS BILLED",
          "RETENTION HELD",
          "RELEASED",
          "OUTSTANDING",
        ],
        rows: model.projects.flatMap(({ project, groups }) =>
          groups.map((g) => [
            project.name,
            g.currency,
            amount(g.contract, g.currency),
            amount(g.billed, g.currency),
            amount(g.held, g.currency),
            amount(g.released, g.currency),
            amount(g.outstanding, g.currency),
          ]),
        ),
        fontSize: 8,
        cellPadding: 4,
        showSubtotal: false,
        showTotal: false,
      }),
    },
  );
  blocks.push(
    {
      type: "text",
      text: "DETAILED INVOICING & RETENTION HISTORY",
      bold: true,
    },
    {
      type: "table",
      currency: model.groups[0]?.currency ?? "USD",
      table: customTable({
        headers: [
          "REF #",
          "DATE",
          "PROJECT",
          "GROSS AMOUNT",
          "RETENTION",
          "PAID STATUS",
          "RETENTION STATUS",
        ],
        rows: model.invoices.map(
          ({ document: d, currency, total, retention }) => [
            d.reference,
            d.issue_date.slice(0, 10),
            d.project || "—",
            amount(total, currency),
            amount(retention, currency),
            d.status,
            retention > 0 ? d.retention_status.toUpperCase() : "N/A",
          ],
        ),
        fontSize: 8,
        cellPadding: 4,
        showSubtotal: false,
        showTotal: false,
      }),
    },
  );
  return {
    orgId: org.id,
    title: "STATEMENT OF ACCOUNT",
    reference: "",
    branding: {
      orgId: org.id,
      name: org.name.toUpperCase() || "SUBCONTRACTOR",
      details: [org.email, org.phone].filter(
        (v): v is string => typeof v === "string" && !!v,
      ),
    },
    blocks,
    page: { margin: 40 },
  };
}
