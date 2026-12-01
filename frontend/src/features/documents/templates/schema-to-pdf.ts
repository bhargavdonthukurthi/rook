import { customTable, type CustomTable } from "../../../domain/custom-table";
import type { DocumentDraft } from "../../../domain/document";
import { splitGstTax } from "../../../domain/discount-math";
import { exponentForCurrency, formatMoney, toMinor } from "../../../domain/money";
import { isRatesOnly } from "../../../domain/quote-pricing";
import { formatTaxRate } from "../../../domain/sales-tax";
import type {
  PdfBlock,
  PdfBranding,
  PdfCellBlock,
  PdfColumnAlign,
  PdfTableStyle,
  PdfText,
} from "../../../document-engine/types";
import { orgBrandHex } from "../../../api/org-pdf-branding";
import { extraFields, type DocumentRow } from "../model";
import {
  breakdownWithSaved,
  documentTables,
  tableBlocks,
  totalsGate,
} from "../pdf-parts";
import type { DocumentTemplateConfig } from "../template-customization";
import {
  hasHeaderStyle,
  headerDetailLines,
  resolveHeader,
  resolveHeaderSlots,
  type HeaderSlotKey,
  type ResolvedHeaderSlotItem,
} from "./header-model";
import { computeCustomTableSubtotalMinor } from "./formula-engine";
import { amountInWords } from "./amount-in-words";
import { htmlToRichBlocks } from "./html-text";
import { fixedText, fixedTexts, labelLanguageOf } from "./label-dictionary";
import { headerPrintsOnLetterhead } from "./letterhead-rules";
import { sectionOfBlock } from "./section-order";
import type {
  CompanyHeaderBlock,
  DocumentTitleBlock,
  DynamicTableBlock,
  ImageBlockSource,
  PartyCardBlock,
  SignatureColumn,
  SignatureMatrixBlock,
  TableColumnDef,
  TemplateBlock,
  TemplateLayoutSchema,
  TextBlock,
  WaterfallTotalsBlock,
} from "./types/template-schema";
import {
  resolveDroppingEmptyLines,
  resolveVariables,
  type VariableContext,
} from "./variables";

/**
 * Prints a document from the canvas design (`TemplateLayoutSchema`): rows top to bottom, one `PdfBlock` run per canvas
 * block. The columns of a row print side by side (a `columns` block) when every block in the row is text-like (see
 * `COLUMN_PRINT_NOTE`); a row holding a table, a picture, a rule or a spacer reads as one section after the other and
 * is listed in `flattenedRowIds`. Pure: all document data arrives as arguments.
 *
 * Rich text prints as the editor shows it (bold / italic / underline, alignment, headings, nested lists). What the
 * canvas can say that the engine cannot print is dropped, not approximated: party phone,
 * progress-claim totals (advance recovery, previously certified). The client's tax number prints in a client party card
 * (`showTaxId`), the amount in words under the totals (`showAmountInWords`, from the total in minor units), and the tax
 * line can split into CGST and SGST (`taxDisplay`); each is off or unchanged by default.
 * Table column alignment is printed (`columnAlign`). The signers of a lone signature block print side by side. The header (company name, logo, title) is drawn by the engine above the
 * blocks, so it always comes first whatever row it sits in.
 */

/** Shown by the editor next to a multi-column row that prints one column under the other. */
export const COLUMN_PRINT_NOTE =
  "Columns print side by side for text, details, totals and signatures. A row with a table, picture, divider or spacer prints its columns one under the other.";

/** Block types whose print is text and money lines only, so they can sit in a side-by-side cell. */
const CELL_TYPES = new Set<TemplateBlock["type"]>([
  "party_card",
  "key_value_grid",
  "rich_text_section",
  "text",
  "image",
  "custom_table",
  "payment_terms",
  "bank_details",
  "signature_matrix",
  "waterfall_totals",
]);

const isCellBlock = (block: PdfBlock): block is PdfCellBlock =>
  block.type === "text" ||
  block.type === "money" ||
  block.type === "rich" ||
  block.type === "table" ||
  block.type === "image";

export interface SchemaPdfInput {
  schema: TemplateLayoutSchema;
  draft: DocumentDraft;
  org: { id: number; name: string; [key: string]: unknown };
  tmpl: DocumentTemplateConfig;
  ctx: VariableContext;
  saved?: Partial<DocumentRow>;
}

export interface SchemaPdf {
  blocks: PdfBlock[];
  title: string;
  reference: string;
  brandColor: string | undefined;
  brandDetails: string[];
  showLogo: boolean;
  tableStyle: PdfTableStyle;
  baseFontSize: 9 | 10 | 11;
  marginsMm: { top: number; right: number; bottom: number; left: number };
  orientation: "portrait" | "landscape";
  /** Page size in points when it is not the engine's A4 default. */
  pageSize?: { width: number; height: number };
  watermark?: { text: string; opacity: number };
  /**
   * Pre-printed stationery that keeps its printed header: pass `page.preprinted` to the engine (the company header and
   * logo are not printed and 35 mm stays clear). False when the design prints its header on the stationery.
   */
  preprinted: boolean;
  /** The header look the block asks for; absent when it asks for none (the engine then draws its original header). */
  headerStyle?: PdfBranding["header"];
  /** Pass `page.headerOverBackground` to the engine: the company header prints on top of a letterhead page. */
  headerOverBackground?: boolean;
  /** Organization pictures the design prints inline; the caller must load them into `branding`. */
  imageSources: ImageBlockSource[];
  /** Ids of multi-column rows that could not print side by side and read one column under the other. */
  flattenedRowIds: string[];
  /** The page footer line (variables resolved) the design asks for; absent when it has none or it resolved to nothing. */
  footerText?: string;
}

const MM_TO_PT = 72 / 25.4;

const text = (
  value: string,
  extra: Partial<Extract<PdfBlock, { type: "text" }>> = {},
): PdfBlock => ({ type: "text", text: value, ...extra });

const str = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

const canon = (value: string) => value.toLowerCase().replace(/[^a-z0-9#]/g, "");

/** Canvas column key -> the column of the standard item table it shows. */
const COLUMN_ALIASES: Record<string, string[]> = {
  sn: ["sn", "sno", "srno", "slno", "itemnumber", "itemno", "number", "no", "#"],
  description: [
    "description",
    "desc",
    "scope",
    "scopeofjob",
    "scopeofwork",
    "item",
    "itemdescription",
  ],
  quantity: ["quantity", "qty"],
  rate: ["rate", "unitprice", "unitrate", "price"],
  amount: ["amount", "total", "linetotal"],
};

function aliasOf(value: string): string | null {
  const c = canon(value);
  for (const [name, list] of Object.entries(COLUMN_ALIASES))
    if (list.includes(c)) return name;
  return null;
}

/**
 * The standard item table shaped by the canvas columns: the visible columns that name something the document holds,
 * in canvas order, with the canvas headings and widths. Columns that name data a line item does not have are left
 * out rather than printed empty. When none matches, the table is printed as it is. `align` is the canvas alignment of each
 * printed column (absent when the table is printed as it is).
 */
function shapeItemTable(
  table: CustomTable,
  columns: TableColumnDef[],
): { table: CustomTable; align?: PdfColumnAlign[] } {
  const sources = table.headers.map((h) => aliasOf(h));
  const picked: { source: number; column: TableColumnDef }[] = [];
  for (const column of columns) {
    if (!column.visible) continue;
    const name = aliasOf(column.key) ?? aliasOf(column.label);
    const source = name ? sources.indexOf(name) : -1;
    if (source >= 0 && !picked.some((p) => p.source === source))
      picked.push({ source, column });
  }
  if (picked.length === 0) return { table };
  const position = (index: number | null) => {
    if (index === null) return null;
    const at = picked.findIndex((p) => p.source === index);
    return at < 0 ? null : at;
  };
  const total = picked.reduce((sum, p) => sum + Math.max(1, p.column.widthPct), 0);
  return {
    table: {
      ...table,
      headers: picked.map((p) => p.column.header?.trim() || p.column.label),
      rows: table.rows.map((row) => picked.map((p) => row[p.source] ?? "")),
      columnWidths: picked.map(
        (p) => (Math.max(1, p.column.widthPct) / total) * 100,
      ),
      amountColumnIndex: position(table.amountColumnIndex),
      quantityColumnIndex: position(table.quantityColumnIndex),
      rateColumnIndex: position(table.rateColumnIndex),
    },
    align: picked.map((p) => p.column.align),
  };
}

const LIST_ITEM = /^(•|\d+\.)\s/;

function richTextBlocks(lines: { text: string; bold: boolean }[]): PdfBlock[] {
  const out: PdfBlock[] = [];
  let run: string[] = [];
  const flush = () => {
    if (run.length) out.push(text(run.join("\n")));
    run = [];
  };
  for (const line of lines) {
    if (!line.bold && LIST_ITEM.test(line.text)) run.push(line.text);
    else {
      flush();
      out.push(text(line.text, line.bold ? { bold: true } : {}));
    }
  }
  flush();
  return out;
}

function heading(title: string | undefined, ctx: VariableContext) {
  const value = title ? resolveVariables(title, ctx).trim() : "";
  return value ? [text(value, { bold: true, keepWithNext: true })] : [];
}

export function schemaToPdfBlocks(input: SchemaPdfInput): SchemaPdf {
  const { schema, draft: d, org, tmpl, ctx, saved } = input;
  const ratesOnly = isRatesOnly(d.kind, d.metaJson);
  const currency = d.currencyCode;
  const exponent = exponentForCurrency(currency);
  const b = breakdownWithSaved(d, saved);
  const tables = documentTables(d, ratesOnly);
  const gate = totalsGate(d, tables, ratesOnly);
  const layout = d.pdfLayout || "letterhead";
  const isCorporate = layout === "classic_corporate";
  const isSubcontractor = layout === "construction_subcontractor";
  const brand = schema.brandConfig;
  // The language of the fixed labels; every design saved before the choice existed prints English.
  const lang = labelLanguageOf(schema.pageConfig);

  let header: CompanyHeaderBlock | null = null;
  let title: DocumentTitleBlock | null = null;
  let tableStyle: PdfTableStyle | null = null;
  let tablesPrinted = false;
  // The page is pre-printed stationery; `headerOnPage` says whether the company header still prints on it.
  const preprintedPage = schema.pageConfig.isPreprintedLetterhead;
  const headerOnPage = headerPrintsOnLetterhead(schema.pageConfig, preprintedPage);
  const preprinted = preprintedPage && !headerOnPage;
  const imageSources: ImageBlockSource[] = [];
  const flattenedRowIds: string[] = [];
  const leading: PdfBlock[] = [];
  const blocks: PdfBlock[] = [];

  const partyBlocks = (block: PartyCardBlock): PdfBlock[] => {
    const custom = resolveVariables(block.customPartyName ?? "", ctx).trim();
    let name: string;
    let details: (string | false)[];
    if (block.partyType === "client") {
      name = d.clientName;
      details = [
        block.showAddress !== false && d.clientAddress,
        block.showEmail !== false && d.clientEmail,
        // The client's tax number, labelled like the organization's own ("TRN: ..."); nothing when the document has none.
        block.showTaxId !== false &&
          !!d.clientTaxId.trim() &&
          `${brand.trnLabel.replace(/:?\s*$/, "") || "Tax number"}: ${d.clientTaxId.trim()}`,
      ];
    } else if (custom) {
      name = custom;
      details = [];
    } else {
      name = str(org.name);
      details = [
        block.showAddress !== false && str(org.address),
        block.showEmail !== false && str(org.email),
        block.showPhone !== false && str(org.phone),
        block.showTrn !== false &&
          !!str(org.tax_id) &&
          `${brand.trnLabel.replace(/:?\s*$/, "")}: ${str(org.tax_id)}`,
      ];
    }
    const lines = details.filter((v): v is string => !!v);
    if (!name.trim() && lines.length === 0) return [];
    return [
      ...(block.title
        ? [
            text(resolveVariables(block.title, ctx), {
              keepWithNext: true,
            }),
          ]
        : []),
      ...(name.trim() ? [text(name, { bold: true, keepWithNext: lines.length > 0 })] : []),
      ...(lines.length ? [text(lines.join("\n"))] : []),
    ];
  };

  const totalsBlocks = (block: WaterfallTotalsBlock): PdfBlock[] => {
    if (!gate.showTotal) return [];
    const out: PdfBlock[] = [];
    const style =
      block.layoutStyle ?? (tmpl.totalsStyle === "boxed" ? "boxed" : "clean_ruled");
    const boxTotal =
      style === "boxed" || isCorporate || isSubcontractor || !!tables.at(-1)?.boxedTotal;
    const withPercent = (label: string, percent: number) =>
      /\d+(\.\d+)?\s*%/.test(label)
        ? label.replace(/\d+(\.\d+)?\s*%/, `${percent}%`)
        : `${label} (${percent}%)`;
    const done = new Set<string>();
    const once = (kind: string) => {
      if (done.has(kind)) return false;
      done.add(kind);
      return true;
    };
    const money = (label: string, minor: number, boxed = false) =>
      out.push({ type: "money", label, minor, currency, boxed });
    for (const item of block.items) {
      if (!item.visible) continue;
      // A release date typed into the label is the design's sample: the document's own date prints on its own line.
      const label = resolveVariables(item.label, ctx)
        .replace(/\s*\(\s*release[^)]*\)/i, "")
        .trim();
      switch (item.kind) {
        case "subtotal":
          if (gate.showSubtotal && once("subtotal"))
            money(label, b.subtotal, isCorporate || boxTotal);
          break;
        case "discount":
          if (b.discount && once("discount")) money(label, -b.discount);
          break;
        case "tax":
        case "vat":
          if (d.taxPercent && once("tax")) {
            if (block.taxDisplay === "cgst_sgst") {
              // The document's tax amount is split, never recomputed: CGST takes the ceiling half and SGST the rest (the
              // retail receipt's rule, `splitGstTax`), so the two lines always add up to the printed tax.
              const half = formatTaxRate(d.taxPercent / 2);
              const split = splitGstTax(Math.abs(b.tax), false);
              const sign = b.tax < 0 ? -1 : 1;
              money(`CGST (${half})`, sign * split.cgstMinor);
              money(`SGST (${half})`, sign * split.sgstMinor);
            } else money(withPercent(label, d.taxPercent), b.tax);
          }
          break;
        case "shipping":
          if (b.shipping && once("shipping")) money(label, b.shipping);
          break;
        case "adjustment":
          if (b.adjustment && once("adjustment")) money(label, b.adjustment);
          break;
        case "round_off":
          if (b.roundOff && once("round_off")) money(label, b.roundOff);
          break;
        case "gross_total":
        case "grand_total":
          if (once("total")) money(label, b.total, boxTotal);
          break;
        case "retention":
          if (d.retentionPercent && once("retention")) {
            money(
              withPercent(label, d.retentionPercent),
              b.retention,
              isSubcontractor || boxTotal,
            );
            if (d.retentionReleaseDate)
              out.push(
                text(
                  `${fixedText(lang, "retention_release")}: ${d.retentionReleaseDate}`,
                ),
              );
          }
          break;
        case "balance_due":
          if ((d.kind === "invoice" || schema.kind === "sales_receipt") && once("balance"))
            money(label, b.balance, isCorporate || isSubcontractor || boxTotal);
          break;
        case "custom":
          if (item.customValue !== undefined && once(`custom:${item.id}`))
            money(label, toMinor(item.customValue, exponent));
          break;
        default:
          // advance_recovery, previously_certified: a document holds no such amounts.
          break;
      }
    }
    // The document's total (saved server amount when there is one) in words, under the totals; nothing for a total that
    // is not positive or a currency the words cannot name.
    if (block.showAmountInWords === true && b.total > 0) {
      const words = amountInWords(b.total, currency, exponent);
      if (words) out.push(text(`${fixedText(lang, "amount_in_words")}: ${words}`));
    }
    return out;
  };

  const sizeFactor = schema.pageConfig.baseFontSizePt / 10;
  const textBlocks = (block: TextBlock): PdfBlock[] => {
    // A line whose every variable is empty would print a dangling label, so it is left out.
    const value = resolveDroppingEmptyLines(block.text, ctx).trim();
    if (!value) return [];
    const level = block.level ?? "paragraph";
    const heading = level !== "paragraph";
    const size = { h1: 18, h2: 14, h3: 12, paragraph: 0 }[level] * sizeFactor;
    const bold = heading ? block.bold !== false : !!block.bold;
    return [
      text(value, {
        ...(size ? { size } : {}),
        ...(bold ? { bold: true } : {}),
        ...(block.align && block.align !== "left" ? { align: block.align } : {}),
        ...(block.color && block.color !== "default" ? { color: block.color } : {}),
        ...(heading ? { keepWithNext: true } : {}),
      }),
    ];
  };

  /** The text lines of one signer: label, signature line, name and title, date line, stamp box. */
  const signerCell = (
    column: SignatureColumn,
    lineLength: number,
    dateLength: number,
  ): PdfCellBlock[] => {
    const out: PdfCellBlock[] = [];
    const label = resolveVariables(column.label, ctx).trim();
    const name = resolveVariables(column.name ?? "", ctx).trim();
    const designation = resolveVariables(column.designation ?? "", ctx).trim();
    if (label) out.push(text(label, { bold: true, keepWithNext: true }) as PdfText);
    out.push(
      text(`\n\n${"_".repeat(lineLength)}`, { keepWithNext: true }) as PdfText,
    );
    const who = [name, designation].filter(Boolean);
    if (who.length)
      out.push(
        text(who.join("\n"), {
          keepWithNext: Boolean(column.date || column.stamp),
        }) as PdfText,
      );
    if (column.date)
      out.push(
        text(`${fixedText(lang, "date")}: ${"_".repeat(dateLength)}`, {
          keepWithNext: Boolean(column.stamp),
        }) as PdfText,
      );
    if (column.stamp)
      out.push(text(`[ ${tmpl.stampBoxLabel} ]`, { align: "right" }) as PdfText);
    return out;
  };
  /** Signature line and date line lengths (underscores) that fit a cell when 1 to 4 signers share a row. */
  const SIGNER_LINES: Record<number, [number, number]> = {
    1: [36, 20],
    2: [36, 20],
    3: [26, 20],
    4: [18, 12],
  };
  /**
   * The signers side by side like the editor shows them (up to 4 to a row, more wrap into further rows); one signer
   * prints as plain lines. `solo` is false when the matrix shares its row with other blocks: those cells are text lines.
   */
  const signatureBlocks = (
    block: SignatureMatrixBlock,
    solo: boolean,
  ): PdfBlock[] => {
    const count = block.columns.length;
    if (!solo || count < 2)
      return block.columns.flatMap((column) => signerCell(column, 36, 20));
    const rows = Math.ceil(count / 4),
      perRow = Math.ceil(count / rows),
      [lineLength, dateLength] = SIGNER_LINES[perRow]!;
    const out: PdfBlock[] = [];
    for (let at = 0; at < count; at += perRow)
      out.push({
        type: "columns",
        cells: block.columns.slice(at, at + perRow).map((column) => ({
          widthPct: 100 / perRow,
          blocks: signerCell(column, lineLength, dateLength),
        })),
      });
    return out;
  };

  const blockToPdf = (block: TemplateBlock, solo = false): PdfBlock[] => {
    switch (block.type) {
      case "company_header":
        header ??= block;
        return [];
      case "document_title":
        if (!title) {
          title = block;
          if (block.subtitle?.trim()) {
            // A subtitle whose every variable is empty is dropped rather than printed as a dangling label.
            const line = resolveDroppingEmptyLines(block.subtitle, ctx).trim();
            if (line || !resolveVariables(block.subtitle, ctx).trim())
              leading.push(text(line));
          }
          if (block.showDate)
            leading.push(
              text(
                `${block.dateLabel?.trim() || `${fixedText(lang, "date")}:`} ${d.issueDate}`.trim(),
              ),
            );
        }
        return [];
      case "party_card":
        return partyBlocks(block);
      case "key_value_grid": {
        const lines = block.pairs
          .map((pair) => {
            const value = resolveVariables(pair.value, ctx).trim();
            const label = resolveVariables(pair.label, ctx).trim();
            return value ? (label ? `${label}: ${value}` : value) : "";
          })
          .filter(Boolean);
        return lines.length ? [text(lines.join("\n"))] : [];
      }
      case "rich_text_section": {
        // Styled paragraphs: bold / italic / underline runs, alignment, headings and lists with a hanging indent.
        const rich = htmlToRichBlocks(block.contentHtml, ctx);
        if (rich.length > 0) return [...heading(block.title, ctx), ...rich];
        // An empty body of a notes / terms section prints what the document itself holds for it.
        const section = sectionOfBlock(block);
        const own = section === "notes" ? d.notes : section === "terms" ? d.paymentTerms : "";
        const lines = own
          ? own.split(/\r?\n/).filter((l) => l.trim()).map((t) => ({ text: t, bold: false }))
          : [];
        if (lines.length === 0) return [];
        return [...heading(block.title, ctx), ...richTextBlocks(lines)];
      }
      case "dynamic_table": {
        tableStyle ??= {
          header: block.headerStyle,
          grid: block.gridStyle,
          density: block.density,
        };
        if (tablesPrinted) return [];
        tablesPrinted = true;
        const shaped = tables.map((t) =>
          d.isCustomTable
            ? { table: t }
            : shapeItemTable(t, (block as DynamicTableBlock).columns),
        );
        // The canvas column alignment is printed as the editor shows it; a table printed as it is keeps the engine's.
        return tableBlocks(
          d,
          shaped.map((s) => s.table),
        ).map((printed, i) =>
          printed.type === "table" && shaped[i]!.align
            ? { ...printed, columnAlign: shaped[i]!.align }
            : printed,
        );
      }
      case "custom_table": {
        const cols = block.columns;
        if (cols.length === 0) return [];
        const curr = block.currency || currency;
        const exponent = exponentForCurrency(curr);
        const headers = cols.map((c) => resolveVariables(c.label, ctx));
        const rows = block.rows.map((r) =>
          cols.map((c) => resolveVariables(r.cells[c.id] ?? "", ctx)),
        );
        const amountCol = block.amountColumnId
          ? cols.find((c) => c.id === block.amountColumnId)
          : undefined;
        if (block.showSubtotal && amountCol) {
          const { totalMinor } = computeCustomTableSubtotalMinor(
            block.rows,
            amountCol.id,
            exponent,
            (raw) => resolveVariables(raw, ctx),
          );
          const formatted = formatMoney(totalMinor, curr);
          const labelIdx = cols.findIndex((c) => c.id !== amountCol.id);
          rows.push(
            cols.map((c, idx) =>
              c.id === amountCol.id
                ? formatted
                : idx === labelIdx
                  ? block.subtotalLabel?.trim() || "Subtotal"
                  : "",
            ),
          );
        }
        const totalW = cols.reduce((s, c) => s + (c.widthPct || 1), 0) || 1;
        const columnWidths = cols.map((c) => (c.widthPct || 1) / totalW);
        const columnAlign = cols.map((c) => c.align ?? "left") as PdfColumnAlign[];
        return [
          ...heading(block.title, ctx),
          {
            type: "table",
            table: customTable({
              headers,
              rows,
              columnWidths,
              showSubtotal: false,
              showTotal: false,
            }),
            currency: curr,
            columnAlign,
          },
        ];
      }
      case "waterfall_totals": {
        const totals = totalsBlocks(block);
        if (
          solo &&
          (block.totalsAlign ?? "right_compact") === "right_compact" &&
          totals.length > 0
        ) {
          const cellBlocks = totals.filter(isCellBlock);
          if (cellBlocks.length > 0) {
            return [
              {
                type: "columns",
                cells: [
                  { widthPct: 55, blocks: [{ type: "text", text: " " }] },
                  { widthPct: 45, blocks: cellBlocks },
                ],
              },
            ];
          }
        }
        return totals;
      }
      case "text":
        return textBlocks(block);
      case "image":
        if (preprintedPage && (block.source === "logo" || block.source === "letterhead"))
          return [];
        if (!imageSources.includes(block.source)) imageSources.push(block.source);
        return [
          {
            type: "image",
            source: block.source,
            ...(block.size ? { size: block.size } : {}),
            ...(block.align ? { align: block.align } : {}),
          },
        ];
      case "divider":
        return [
          {
            type: "rule",
            thickness: block.thickness ?? 0.5,
            spacing: (block.spacingMm ?? 3) * MM_TO_PT,
            ...(block.color && block.color !== "default" ? { color: block.color } : {}),
          },
        ];
      case "spacer":
        return [{ type: "spacer", height: block.heightMm * MM_TO_PT }];
      case "signature_matrix":
        return signatureBlocks(block, solo);
      case "bank_details": {
        // The settings panel's Bank details switch has no block of its own: off hides every bank block.
        if (tmpl.showBankDetails === false) return [];
        const own = [
          [fixedText(lang, "account_name"), block.accountName],
          [fixedText(lang, "account_number"), block.accountNumber],
          [fixedText(lang, "iban"), block.iban],
          [fixedText(lang, "bank"), block.bankName],
          [fixedText(lang, "branch"), block.branch ?? ""],
          [fixedText(lang, "swift"), block.swiftCode ?? ""],
        ]
          .filter(([, v]) => v?.trim())
          .map(([k, v]) => `${k}: ${v}`)
          .join("\n");
        const body = d.bankDetails.trim() || own;
        if (!body) return [];
        return [
          text(resolveVariables(block.title?.trim() || fixedText(lang, "bank_details"), ctx), {
            bold: true,
            keepWithNext: true,
          }),
          text(body),
        ];
      }
      case "payment_terms": {
        const body =
          d.paymentTerms.trim() ||
          block.terms
            .map((t) => resolveVariables(t, ctx).trim())
            .filter(Boolean)
            .join("\n");
        if (!body) return [];
        return [
          text(resolveVariables(block.title?.trim() || tmpl.termsTitle, ctx), {
            bold: true,
            keepWithNext: true,
          }),
          text(body),
        ];
      }
      default:
        return [];
    }
  };

  let signaturesAt: number | null = null;
  // Where the document's additional details print: after the last details grid, else before the notes.
  let detailsGridEnd: number | null = null;
  let notesAt: number | null = null;
  for (const row of schema.rows) {
    if (row.visible === false) continue;
    const perColumn = row.columns.map((column) =>
      blockToPdf(column.block, row.columns.length === 1),
    );
    let rowBlocks: PdfBlock[] = perColumn.flat();
    if (rowBlocks.length === 0) continue;
    if (
      notesAt === null &&
      row.columns.some((column) => sectionOfBlock(column.block) === "notes")
    )
      notesAt = blocks.length;
    if (row.columns.length > 1) {
      const sideBySide =
        row.columns.every((column) => CELL_TYPES.has(column.block.type)) &&
        rowBlocks.every(isCellBlock);
      if (sideBySide) {
        const cells = row.columns
          .map((column, i) => ({
            widthPct: column.widthPct,
            blocks: perColumn[i]!.filter(isCellBlock),
          }))
          .filter((cell) => cell.blocks.length > 0);
        rowBlocks = cells.length > 1 ? [{ type: "columns", cells }] : rowBlocks;
      } else if (perColumn.filter((blocks) => blocks.length > 0).length > 1)
        flattenedRowIds.push(row.id);
    }
    if (row.pageBreakBefore && blocks.length > 0 && blocks.at(-1)?.type !== "page-break")
      blocks.push({ type: "page-break" });
    if (
      signaturesAt === null &&
      row.columns.some((column) => column.block.type === "signature_matrix")
    )
      signaturesAt = blocks.length;
    blocks.push(...rowBlocks);
    if (row.columns.some((column) => column.block.type === "key_value_grid"))
      detailsGridEnd = blocks.length;
  }
  // The document's own additional details (custom fields) are part of what it holds: they print as a short block of
  // "label: value" lines unless the design switches them off.
  const customFields = schema.pageConfig.printCustomFields === false ? [] : extraFields(d.metaJson);
  if (customFields.length) {
    const details: PdfBlock[] = [
      text(fixedText(lang, "additional_details"), { bold: true, keepWithNext: true }),
      text(customFields.map((field) => `${field.label}: ${field.value}`).join("\n")),
    ];
    const at = detailsGridEnd ?? notesAt ?? signaturesAt ?? blocks.length;
    blocks.splice(at, 0, ...details);
  }
  // The document's own notes and payment terms print only where the design has a notes or terms block (see the
  // `rich_text_section` and `payment_terms` cases above): a design without one prints neither, whatever the document holds.
  const headerBlock = header as CompanyHeaderBlock | null;
  const isSlotsHeader =
    headerBlock?.settings?.layoutMode === "slots" && headerOnPage;
  const resolved = resolveHeader({
    organization: org,
    settings: headerBlock?.settings,
    brand,
  });
  const brandDetails =
    headerBlock && headerOnPage && !isSlotsHeader
      ? headerDetailLines(resolved)
      : [];

  if (isSlotsHeader && headerBlock) {
    const resolvedSlots = resolveHeaderSlots({
      organization: org,
      settings: headerBlock.settings,
      brand,
      resolveText: (raw) => resolveVariables(raw, ctx),
    });
    const slotDefs: Array<{
      key: HeaderSlotKey;
      align: PdfColumnAlign;
      items: ResolvedHeaderSlotItem[];
      width: number;
    }> = [
      {
        key: "start",
        align: "left",
        items: resolvedSlots.start,
        width: resolvedSlots.widthsPct[0],
      },
      {
        key: "middle",
        align: "center",
        items: resolvedSlots.middle,
        width: resolvedSlots.widthsPct[1],
      },
      {
        key: "end",
        align: "right",
        items: resolvedSlots.end,
        width: resolvedSlots.widthsPct[2],
      },
    ];
    const slotCells: { widthPct: number; blocks: PdfCellBlock[] }[] = [];
    for (const slot of slotDefs) {
      if (slot.width <= 0) continue;
      const cellBlocks: PdfCellBlock[] = [];
      for (const item of slot.items) {
        if (item.kind === "logo") {
          if (item.logoUrl) {
            if (!imageSources.includes("logo")) imageSources.push("logo");
            cellBlocks.push({
              type: "image",
              source: "logo",
              size: headerBlock.settings?.logoSize ?? "medium",
              align: slot.align,
            });
          }
          continue;
        }
        for (const line of item.lines) {
          cellBlocks.push({
            type: "text",
            text: line,
            align: slot.align,
            ...(item.kind === "name"
              ? {
                  bold: true,
                  size: resolvedSlots.style.nameSizePt,
                  color:
                    resolvedSlots.style.color === "dark"
                      ? undefined
                      : resolvedSlots.style.color,
                }
              : {
                  size: resolvedSlots.style.detailSizePt,
                  color:
                    resolvedSlots.style.color === "muted" ? "muted" : undefined,
                }),
          });
        }
      }
      if (cellBlocks.length > 0) {
        slotCells.push({ widthPct: slot.width, blocks: cellBlocks });
      }
    }
    if (slotCells.length > 0) {
      leading.unshift({ type: "columns", cells: slotCells });
    }
  }

  const titleBlock = title as DocumentTitleBlock | null;
  const titleText = titleBlock
    ? resolveVariables(titleBlock.title, ctx).trim()
    : tmpl.documentTitle.trim();
  const referenceLabel = titleBlock
    ? titleBlock.showReferenceBadge === false
      ? null
      : (titleBlock.referenceLabel ?? "").trim()
    : tmpl.referencePrefix.trim();
  const reference = referenceLabel === null ? "" : `${referenceLabel} ${d.reference}`.trim();

  const intro: PdfBlock[] = ratesOnly
    ? [
        text(fixedText(lang, "rates_only"), { bold: true }),
        text(fixedText(lang, "rates_final_value")),
        text(
          fixedTexts(lang, [
            ["rates_unit", { currency }],
            d.taxPercent
              ? ["rates_exclude_tax", { percent: d.taxPercent }]
              : ["rates_no_tax"],
          ]),
        ),
      ]
    : [];

  const page = schema.pageConfig;
  const landscape = page.orientation === "landscape";
  const sizePt =
    page.size === "LETTER" ? { width: 612, height: 792 } : undefined;
  const watermarkText = page.watermark?.enabled ? str(page.watermark.text) : "";
  const footerText = resolveDroppingEmptyLines(page.footerText ?? "", ctx).trim();
  return {
    blocks: [...intro, ...leading, ...blocks],
    title: titleText,
    reference,
    brandColor: orgBrandHex({ brand_color: brand.accentColor }),
    brandDetails,
    showLogo: preprinted || isSlotsHeader ? false : resolved.showLogo,
    tableStyle: (tableStyle as PdfTableStyle | null) ?? {
      header: tmpl.tableHeaderStyle,
      grid: tmpl.tableGridStyle,
      density: tmpl.tableDensity,
    },
    baseFontSize: page.baseFontSizePt,
    marginsMm: preprinted
      ? { ...page.marginsMm, top: Math.max(page.marginsMm.top, 35) }
      : page.marginsMm,
    preprinted,
    ...(headerBlock && hasHeaderStyle(headerBlock.settings)
      ? { headerStyle: resolved.style }
      : {}),
    ...(page.headerOnLetterhead === "print" ? { headerOverBackground: true } : {}),
    imageSources,
    flattenedRowIds,
    ...(footerText ? { footerText } : {}),
    orientation: landscape ? "landscape" : "portrait",
    ...(sizePt
      ? {
          pageSize: landscape
            ? { width: sizePt.height, height: sizePt.width }
            : sizePt,
        }
      : {}),
    ...(watermarkText
      ? {
          watermark: {
            text: watermarkText,
            opacity: Math.min(1, Math.max(0, (page.watermark?.opacityPct ?? 6) / 100)),
          },
        }
      : {}),
  };
}
