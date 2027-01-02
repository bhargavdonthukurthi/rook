import type { DocumentDraft, MoneyBreakdown } from "../../domain/document";
import { discountedLineMinor, documentBreakdown, linePricingNotes } from "../../domain/document";
import { customTable, visibleCustomTable, type CustomTable } from "../../domain/custom-table";
import { ratesOnlyTable } from "../../domain/quote-pricing";
import {
  decimalMoney,
  lineTotalMinor,
  exponentForCurrency,
} from "../../domain/money";
import type { PdfBlock, PdfTable } from "../../document-engine/types";
import { savedMinor, type DocumentRow } from "./model";
import { ApiError } from "../../api/errors";
import { getColumnWidth } from "./table-editor";

/**
 * The parts of a printed document that do not depend on how the page is laid out: the money (saved server amounts win),
 * the tables and the rule for when the totals print. The fixed-section path (`documentPdfSpec`) and the canvas path
 * (`schemaToPdfBlocks`) both build from these, so a document's numbers never differ between the two.
 */

/** The document's breakdown with the amounts the server saved laid over it (previews never replace saved money). */
export function breakdownWithSaved(
  d: DocumentDraft,
  saved?: Partial<DocumentRow>,
): MoneyBreakdown {
  const b = documentBreakdown(d);
  if (saved) {
    for (const [key, minor, major] of [
      ["subtotal", "subtotal_minor", null],
      ["discount", "discount_amount_minor", null],
      ["tax", "tax_amount_minor", null],
      ["total", "total_minor", "total"],
      ["retention", "retention_amount_minor", "retention_amount"],
      ["balance", "balance_due_minor", "balance_due"],
    ] as const) {
      if (saved[minor] != null) b[key] = saved[minor]!;
      else if (major && saved[major] != null)
        b[key] = savedMinor(null, saved[major]!, d.currencyCode);
    }
  }
  return b;
}

/** Parse persisted amounts without inventing values for malformed snapshots. */
export function savedPostTaxAdjustments(meta: Record<string, unknown>): { rows: Array<{ label: string; amountMinor: number }>; invalid: boolean } {
  const source = meta.post_tax_adjustments;
  if (source == null) return { rows: [], invalid: false };
  if (!Array.isArray(source) || source.length > 20) return { rows: [], invalid: true };
  const rows: Array<{ label: string; amountMinor: number }> = [];
  for (const entry of source) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return { rows: [], invalid: true };
    const row = entry as Record<string, unknown>;
    if (typeof row.label !== "string" || !row.label.trim() || typeof row.amount_minor !== "number" || !Number.isSafeInteger(row.amount_minor)) return { rows: [], invalid: true };
    rows.push({ label: row.label.trim(), amountMinor: row.amount_minor });
  }
  return { rows, invalid: false };
}

/** Use server-saved adjustment amounts for a saved document; calculate only unsaved previews. */
export function postTaxAdjustmentsWithSaved(
  draft: DocumentDraft,
  saved?: Partial<DocumentRow>,
): Array<{ label: string; amountMinor: number }> {
  if (!saved?.meta_json) return documentBreakdown(draft).postTaxAdjustments ?? [];
  const result = savedPostTaxAdjustments(saved.meta_json);
  if (result.invalid) throw new ApiError(422, "Review the saved post-tax adjustments before rendering this document.");
  return result.rows;
}

/** The tables the document prints: its custom tables, or its line items as the standard five-column table. */
export function documentTables(
  d: DocumentDraft,
  ratesOnly: boolean,
): CustomTable[] {
  const currency = d.currencyCode;
  // The document's own flag is the authoritative copy of the template's setting (the studio and every preset write
  // both), so un-ticking "Hide table headers" on the document is not overridden by a stale template value.
  const docHideHeaders = d.hideTableHeaders;
  const resolveCustomTable = (raw: CustomTable) => {
    const t = visibleCustomTable(raw);
    return {
      ...t,
      columnWidths:
        t.columnWidths?.length === t.headers.length &&
        t.columnWidths.every((w) => Number.isFinite(w) && w > 0)
          ? t.columnWidths
          : t.headers.map((_, i) => getColumnWidth(t, i)),
      hideHeaders: Boolean(t.hideHeaders || docHideHeaders),
    };
  };
  const hiddenStandard = new Set(
    Array.isArray(d.metaJson.hidden_columns)
      ? d.metaJson.hidden_columns.filter(
          (c): c is string => typeof c === "string",
        )
      : [],
  );
  const standardSpec = [
    { key: "sn", header: "#" },
    { key: "description", header: "Description" },
    { key: "quantity", header: "Quantity" },
    { key: "rate", header: "Rate" },
    { key: "amount", header: "Amount" },
  ].filter((c) => c.key === "description" || !hiddenStandard.has(c.key));
  const amountPos = standardSpec.findIndex((c) => c.key === "amount");
  const filteredItems = d.items.filter(
    (i) => i.description.trim() || i.unitPrice > 0,
  );
  const sourceTables =
    d.isCustomTable && d.customTable
      ? [d.customTable, ...(d.additionalTables ?? [])].map(resolveCustomTable)
      : [
          customTable({
            label:
              typeof d.metaJson.table_label === "string"
                ? d.metaJson.table_label
                : null,
            headers: standardSpec.map((c) => c.header),
            amountColumnIndex: ratesOnly && amountPos >= 0 ? amountPos : null,
            rows: filteredItems.map((i, n) =>
              standardSpec.map((c) => {
                if (c.key === "sn") return String(n + 1);
                if (c.key === "description") return [i.description, ...linePricingNotes(i)].join("\n");
                if (c.key === "quantity")
                  return i.type === "descriptionOnly"
                    ? ""
                    : i.type === "flatFee"
                      ? "—"
                      : String(i.quantity);
                if (c.key === "rate")
                  return i.type === "descriptionOnly"
                    ? ""
                    : decimalMoney(
                        lineTotalMinor(
                          "flatFee",
                          1,
                          i.unitPrice,
                          exponentForCurrency(currency),
                        ),
                        exponentForCurrency(currency),
                      );
                return i.type === "descriptionOnly"
                  ? ""
                  : decimalMoney(
                      discountedLineMinor(i, exponentForCurrency(currency)),
                      exponentForCurrency(currency),
                    );
              }),
            ),
            showSubtotal: false,
            showTotal: false,
            hideHeaders: docHideHeaders,
          }),
        ];
  return ratesOnly
    ? sourceTables
        .map(ratesOnlyTable)
        .filter((table) => table.headers.length > 0)
    : sourceTables;
}

/** Headings of a money column: "Amount", "Total", "Line total", "Net amount", "Total amount", optionally "(AED)". */
const MONEY_HEADING =
  /^(?:(?:line|net|gross|total)\s+)?(?:amount|total)(?:\s*\([^)]*\))?$/i;

/**
 * Right-aligns the amount/total columns of a table by heading, whether or not the table flags an amount column (the
 * standard item table of an invoice or quote does not outside rates-only mode, so its Amount column used to be centred).
 * Other columns keep the engine default; `undefined` when no column is a money column.
 */
export function moneyColumnAlign(
  headers: readonly string[],
): PdfTable["columnAlign"] {
  const align = headers.map((h) =>
    MONEY_HEADING.test(h.replace(/\s+/g, " ").trim()) ? ("right" as const) : null,
  );
  return align.some(Boolean) ? align : undefined;
}

/** The table blocks of the "items" section: the totals are separate money blocks, so the tables carry none. */
export function tableBlocks(
  d: DocumentDraft,
  tables: CustomTable[],
): PdfBlock[] {
  return tables.map((t) => {
    const columnAlign = moneyColumnAlign(t.headers);
    return {
      type: "table" as const,
      currency: d.currencyCode,
      table: {
        ...t,
        showTotal: false,
        showSubtotal: d.showSubtotal && t.showSubtotal,
      },
      ...(columnAlign ? { columnAlign } : {}),
    };
  });
}

/** Whether the totals print at all, and whether the Subtotal line is part of them. */
export function totalsGate(
  d: DocumentDraft,
  tables: CustomTable[],
  ratesOnly: boolean,
): { showTotal: boolean; showSubtotal: boolean } {
  const showTotal =
    !ratesOnly && (!d.isCustomTable || Boolean(tables.at(-1)?.showTotal));
  const showSubtotal =
    !ratesOnly &&
    d.showSubtotal &&
    (!d.isCustomTable || Boolean(tables.at(-1)?.showSubtotal && showTotal));
  return { showTotal, showSubtotal };
}
