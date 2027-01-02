import { splitAddressLines } from "../../../domain/address";
import { customTable, type CustomTable } from "../../../domain/custom-table";
import { hasDocumentLineTaxOverrides, type DocumentDraft } from "../../../domain/document";
import { splitGstTax } from "../../../domain/discount-math";
import { exponentForCurrency, formatMoney, toMinor } from "../../../domain/money";
import { formatNumber } from "../../../domain/number-format";
import { isRatesOnly } from "../../../domain/quote-pricing";
import { formatTaxRate } from "../../../domain/sales-tax";
import type {
  PdfBlock,
  PdfBranding,
  PdfCellBlock,
  PdfColumnAlign,
  PdfMoney,
  PdfFontFamily,
  PdfRichText,
  PdfTable,
  PdfTableStyle,
  PdfText,
  PdfTextStyle,
  PdfTitleStrip,
} from "../../../document-engine/types";
import { requiresShaping } from "../../../document-engine/text-shaping";
import { orgBrandHex } from "../../../api/org-pdf-branding";
import { extraFields, type DocumentRow } from "../model";
import {
  breakdownWithSaved,
  postTaxAdjustmentsWithSaved,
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
import {
  classicContactLine,
  classicTitleStrip,
  formatLongDate,
  standardPageStrip,
  stripCarriesDate,
} from "./page-chrome";
import { sectionOfBlock } from "./section-order";
import { pageBorderSpec, pageNumbersSpec, paperSizePt } from "./page-settings";
import { bankRowsOf, bulletItems } from "./list-lines";
import { DEFAULT_BANK_INTRO } from "./types/template-schema";
import { SAMPLE_ROSTER_WORKERS, type RosterWorkerData } from "./sample-data";
import type {
  CompanyHeaderBlock,
  CustomTableRow,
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
  TextStyle,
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
  "Columns print side by side for text, images, custom tables, details, totals and signatures. A row with an item table, roster table, callout box, divider or spacer prints its columns one under the other.";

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

function taxLabelWithoutRate(label: string): string {
  return (
    label
      .replace(/\(?\s*\d+(?:\.\d+)?\s*%\s*\)?/g, "")
      .replace(/\s{2,}/g, " ")
      .trim() || "Tax"
  );
}

/**
 * Every PdfBlock made from one design block carries that block's id and its row's id (`PdfSource`), so the engine's
 * layout report can say where the design block landed. Never drawn. A page break block is tagged too (the report gives it
 * a thin band); the break a row asks for with `pageBreakBefore` is pushed untagged and belongs to no block.
 */
const tagged = (blocks: PdfBlock[], sourceId: string, rowId: string): PdfBlock[] =>
  blocks.map((block) => ({ ...block, sourceId, rowId }));

/* ------------------------------------------------------------ Typography */

/** The engine's typography for a design text style: the same keys, minus `uppercase` (that changes the text itself). */
function engineStyle(style: TextStyle | undefined): PdfTextStyle | undefined {
  if (!style) return undefined;
  const out: PdfTextStyle = {};
  if (style.fontFamily !== undefined) out.fontFamily = style.fontFamily;
  if (style.fontSize !== undefined) out.fontSize = style.fontSize;
  if (style.bold !== undefined) out.bold = style.bold;
  if (style.italic !== undefined) out.italic = style.italic;
  if (style.underline !== undefined) out.underline = style.underline;
  if (style.color !== undefined) out.color = style.color;
  if (style.align !== undefined) out.align = style.align;
  if (style.lineHeight !== undefined) out.lineHeight = style.lineHeight;
  if (style.spaceBeforePt !== undefined) out.spaceBeforePt = style.spaceBeforePt;
  if (style.spaceAfterPt !== undefined) out.spaceAfterPt = style.spaceAfterPt;
  if (style.letterSpacingPt !== undefined) out.letterSpacingPt = style.letterSpacingPt;
  return Object.keys(out).length ? out : undefined;
}

/** Capitals, except for text that needs the Arabic shaper (it has no capitals and joined letters must stay whole). */
const capitals = (value: string): string =>
  requiresShaping(value) ? value : value.toUpperCase();

/** One engine block with a design text style applied: its typography set, and its text in capitals when asked. */
function styleBlock(block: PdfBlock, style: PdfTextStyle | undefined, upper: boolean): PdfBlock {
  const up = (value: string) => (upper ? capitals(value) : value);
  const own = style ? { style } : {};
  switch (block.type) {
    case "text":
      return { ...block, text: up(block.text), ...own };
    case "rich":
      return {
        ...block,
        runs: upper ? block.runs.map((run) => ({ ...run, text: up(run.text) })) : block.runs,
        ...own,
      };
    case "money":
      return { ...block, label: up(block.label), ...own };
    case "bullets":
      return { ...block, items: block.items.map(up), ...own };
    case "box":
      return {
        ...block,
        ...(block.intro !== undefined ? { intro: up(block.intro) } : {}),
        rows: block.rows.map((row) => ({
          ...(row.label !== undefined ? { label: up(row.label) } : {}),
          value: up(row.value),
        })),
        ...own,
      };
    case "columns":
      return {
        ...block,
        cells: block.cells.map((cell) => ({
          ...cell,
          blocks: cell.blocks.map((inner) => styleBlock(inner, style, upper) as PdfCellBlock),
        })),
      };
    default:
      return block;
  }
}

/** The blocks made from one design block, in its text style. No style (or one that sets nothing) returns them as they are. */
const styled = (blocks: PdfBlock[], style: TextStyle | undefined): PdfBlock[] => {
  const engine = engineStyle(style),
    upper = style?.uppercase === true;
  return engine || upper ? blocks.map((block) => styleBlock(block, engine, upper)) : blocks;
};

/** A table in the typography of its heading row and of its body cells (capitals change the cell text itself). */
const withTableStyles = (
  printed: PdfTable,
  headerTextStyle: TextStyle | undefined,
  bodyTextStyle: TextStyle | undefined,
): PdfTable => {
  const head = engineStyle(headerTextStyle),
    body = engineStyle(bodyTextStyle),
    upperHead = headerTextStyle?.uppercase === true,
    upperBody = bodyTextStyle?.uppercase === true;
  if (!head && !body && !upperHead && !upperBody) return printed;
  return {
    ...printed,
    table: {
      ...printed.table,
      headers: upperHead ? printed.table.headers.map(capitals) : printed.table.headers,
      rows: upperBody ? printed.table.rows.map((row) => row.map(capitals)) : printed.table.rows,
    },
    ...(head ? { headerStyle: head } : {}),
    ...(body ? { bodyStyle: body } : {}),
  };
};

/** The text style of a block that carries one style for everything it prints (rich text and tables carry two). */
function blockTextStyle(block: TemplateBlock): TextStyle | undefined {
  switch (block.type) {
    case "party_card":
    case "key_value_grid":
    case "waterfall_totals":
    case "signature_matrix":
    case "bank_details":
    case "payment_terms":
    case "text":
      return block.textStyle;
    default:
      return undefined;
  }
}

export interface TemplateRuntimeData {
  workers?: readonly RosterWorkerData[];
  customTables?: Record<string, readonly CustomTableRow[]>;
}

export interface SchemaPdfInput {
  schema: TemplateLayoutSchema;
  draft: DocumentDraft;
  org: { id: number; name: string; [key: string]: unknown };
  tmpl: DocumentTemplateConfig;
  ctx: VariableContext;
  saved?: Partial<DocumentRow>;
  runtimeData?: TemplateRuntimeData;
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
  /** Page size in points when it is not the engine's A4 default (the design's `paperSize`, or `size: "LETTER"`). */
  pageSize?: { width: number; height: number };
  /** Where the page label prints and how it reads (`page.pageNumbers`); absent when the design says nothing. */
  pageNumbers?: ReturnType<typeof pageNumbersSpec>;
  /** `page.background`: the `#RRGGBB` every page is filled with. */
  pageBackground?: string;
  /** `page.border`: the frame of every page (inset in points). */
  pageBorder?: ReturnType<typeof pageBorderSpec>;
  watermark?: { text: string; opacity: number };
  /**
   * Pre-printed stationery that keeps its printed header: pass `page.preprinted` to the engine (the company header and
   * logo are not printed and 35 mm stays clear). False when the design prints its header on the stationery.
   */
  preprinted: boolean;
  /** The header look the block asks for; absent when it asks for none (the engine then draws its original header). */
  headerStyle?: PdfBranding["header"];
  /** The document font family (`brandConfig.fontFamily`) when it is not the document font; pass it as `spec.fontFamily`. */
  fontFamily?: PdfFontFamily;
  /** Pass `page.headerOverBackground` to the engine: the company header prints on top of a letterhead page. */
  headerOverBackground?: boolean;
  /** Organization pictures the design prints inline; the caller must load them into `branding`. */
  imageSources: ImageBlockSource[];
  /** Ids of multi-column rows that could not print side by side and read one column under the other. */
  flattenedRowIds: string[];
  /** The page footer line (variables resolved) the design asks for; absent when it has none or it resolved to nothing. */
  footerText?: string;
  /** Present (`"classic"`) only when the design asks for `pageConfig.chrome: "classic"`; pass it as `page.chrome`. */
  chrome?: "classic";
  /** Classic chrome: the Arabic company name for the header (the header block's switch applies). */
  arabicName?: string;
  /** Classic chrome: the one contact line of the foot. Absent when the organization has none or contact is off. */
  contactLine?: string;
  /**
   * The strip the engine prints on the first page: always under the classic chrome with a title block, and under the
   * standard chrome for the two centred title layouts (any other title block: the single title line).
   */
  titleStrip?: PdfTitleStrip;
  titleFirstPageOnly?: boolean;
}

const MM_TO_PT = 72 / 25.4;

const text = (
  value: string,
  extra: Partial<Extract<PdfBlock, { type: "text" }>> = {},
): PdfBlock => ({ type: "text", text: value, ...extra });

const str = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

/** The plain names of a closing total line ("Total", "Gross total", "Balance due", "Payable now"), or none at all. */
const GENERIC_TOTAL_LABEL =
  /^$|^(?:(?:grand|gross|net)\s+)?total(?:\s+(?:payable|due|amount))?$|^balance(?:\s+due)?(?:\s+now)?$|^(?:amount\s+)?(?:due|payable)(?:\s+now)?$/i;

const SHORT_DATE = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

/** A `YYYY-MM-DD` day as "Nov 24, 2027"; text that is not such a day is returned as it is. */
function formatShortDate(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (!match) return value;
  const date = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])),
  );
  return date.getUTCMonth() === Number(match[2]) - 1
    ? SHORT_DATE.format(date)
    : value;
}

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

/**
 * One bullet per non-empty line (see `bulletItems`). On its own that is the engine's bullet list (12 pt hanging indent,
 * 2 pt between items); inside a side-by-side cell, which only holds text and rich paragraphs, it is tight rich bullets.
 */
function bulletLines(lines: string[], solo: boolean): PdfBlock[] {
  const items = bulletItems(lines);
  if (items.length === 0) return [];
  if (solo) return [{ type: "bullets", items }];
  return items.map((item) => ({
    type: "rich" as const,
    runs: [{ text: item }],
    list: { type: "bullet" as const, level: 0 },
  }));
}

function heading(title: string | undefined, ctx: VariableContext) {
  const value = title ? resolveVariables(title, ctx).trim() : "";
  return value ? [text(value, { bold: true, keepWithNext: true })] : [];
}

export function schemaToPdfBlocks(input: SchemaPdfInput): SchemaPdf {
  const { schema, draft: d, org, tmpl, ctx, saved, runtimeData } = input;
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
  // The Flutter page chrome (header on every page, ruled foot, title strip); absent keeps the original page.
  const classic = schema.pageConfig.chrome === "classic";

  let header: CompanyHeaderBlock | null = null;
  // The row that holds the company header block (the slots header is tagged with it).
  let headerRowId = "";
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
  // The design row being turned into blocks (the title block's subtitle and date lines are made while it is open).
  let currentRowId = "";

  const partyBlocks = (block: PartyCardBlock): PdfBlock[] => {
    const custom = resolveVariables(block.customPartyName ?? "", ctx).trim();
    let name: string;
    let details: (string | false)[];
    if (block.partyType === "client") {
      name = d.clientName;
      details = [
        ...(block.showAddress !== false
          ? splitAddressLines(d.clientAddress)
          : []),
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
        ...(block.showAddress !== false
          ? splitAddressLines(org.address)
          : []),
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
    // The ruled look (the Flutter totals): a 240 pt box, plain grey lines, the final line bold between two rules.
    const ruled = block.totalsStyle === "ruled";
    // A rate prints as typed: up to two decimals, trailing zeros trimmed (7.5%, 5%, 12.25%); never rounded to a whole number.
    const percentText = (percent: number) =>
      ruled ? formatNumber(percent, { maximumFractionDigits: 2 }) : String(percent);
    const withPercent = (label: string, percent: number) =>
      /\d+(\.\d+)?\s*%/.test(label)
        ? label.replace(/\d+(\.\d+)?\s*%/, `${percentText(percent)}%`)
        : `${label} (${percentText(percent)}%)`;
    /** Lines printed under the totals (release date, amount in words) sit at the right edge with the ruled box. */
    const note = (value: string): PdfBlock =>
      text(value, ruled ? { align: "right" } : {});
    /** Positions in `out` of the total lines: the last one becomes the final, ruled line. */
    const totalRows: number[] = [];
    /** Position in `out` of the retention line, when one printed. */
    let retentionAt: number | undefined;
    let firstSummaryIdx: number | null = null;
    let firstBalanceIdx: number | null = null;
    const markSummary = (kind: WaterfallTotalsBlock["items"][number]["kind"]) => {
      if (
        firstSummaryIdx === null &&
        (kind === "gross_total" ||
          kind === "grand_total" ||
          kind === "retention" ||
          kind === "balance_due")
      ) {
        firstSummaryIdx = out.length;
      }
      if (firstBalanceIdx === null && kind === "balance_due") {
        firstBalanceIdx = out.length;
      }
    };
    const insertMoney = (idx: number, row: PdfMoney) => {
      out.splice(idx, 0, row);
      for (let i = 0; i < totalRows.length; i++) {
        if (totalRows[i]! >= idx) totalRows[i] = totalRows[i]! + 1;
      }
      if (retentionAt !== undefined && retentionAt >= idx) retentionAt += 1;
      if (firstSummaryIdx !== null && firstSummaryIdx >= idx) firstSummaryIdx += 1;
      if (firstBalanceIdx !== null && firstBalanceIdx >= idx) firstBalanceIdx += 1;
    };
    const done = new Set<string>();
    const once = (kind: string) => {
      if (done.has(kind)) return false;
      done.add(kind);
      return true;
    };
    const money = (label: string, minor: number, boxed = false, isTotal = false) => {
      if (isTotal) totalRows.push(out.length);
      out.push({
        type: "money",
        label,
        minor,
        currency,
        boxed: ruled ? false : boxed,
        ...(ruled ? { ruled: "row" as const } : {}),
      });
    };
    /**
     * The ruled box closes on its final line: with retention the amount payable now ("Balance Due Now" on an invoice,
     * "Payable Now" on a quote) right after the retention line, otherwise "Total". A line the user named by hand
     * ("Net certified for payment") keeps its words.
     */
    const closeRuledTotals = () => {
      const payable = d.kind === "invoice" ? b.balance : b.total - b.retention;
      if (retentionAt !== undefined) {
        const closing = totalRows.filter((at) => at > retentionAt!).at(-1);
        if (closing === undefined) {
          out.splice(retentionAt + 1, 0, {
            type: "money",
            label: "",
            minor: payable,
            currency,
            boxed: false,
            ruled: "row",
          });
          totalRows.push(retentionAt + 1);
        } else out[closing] = { ...(out[closing] as PdfMoney), minor: payable };
      }
      const lastAt = totalRows.at(-1);
      if (lastAt === undefined) return;
      const last = out[lastAt] as PdfMoney;
      if (!GENERIC_TOTAL_LABEL.test(last.label.trim())) return;
      const label =
        d.retentionPercent && (retentionAt !== undefined || last.minor === payable)
          ? fixedText(lang, d.kind === "invoice" ? "balance_due_now" : "payable_now")
          : last.minor === b.total
            ? fixedText(lang, "total")
            : last.label;
      out[lastAt] = { ...last, label };
    };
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
          if ((d.taxPercent || hasDocumentLineTaxOverrides(d)) && once("tax")) {
            if (
              !hasDocumentLineTaxOverrides(d) &&
              block.taxDisplay === "cgst_sgst"
            ) {
              // The document's tax amount is split, never recomputed: CGST takes the ceiling half and SGST the rest (the
              // retail receipt's rule, `splitGstTax`), so the two lines always add up to the printed tax.
              const half = formatTaxRate(d.taxPercent / 2);
              const split = splitGstTax(Math.abs(b.tax), false);
              const sign = b.tax < 0 ? -1 : 1;
              money(`CGST (${half})`, sign * split.cgstMinor);
              money(`SGST (${half})`, sign * split.sgstMinor);
            } else
              money(
                hasDocumentLineTaxOverrides(d)
                  ? taxLabelWithoutRate(label)
                  : withPercent(label, d.taxPercent),
                b.tax,
              );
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
          if (
            item.kind === "gross_total" &&
            !d.retentionPercent &&
            block.items.some(
              (i) => i.visible && (i.kind === "balance_due" || i.kind === "grand_total"),
            )
          )
            break;
          if (once("total")) {
            markSummary(item.kind);
            money(label, b.total, boxTotal, true);
          }
          break;
        case "retention":
          if (d.retentionPercent && once("retention")) {
            markSummary("retention");
            // The ruled look prints the amount before retention first, as the Flutter summary does.
            if (ruled && !done.has("total"))
              money(fixedText(lang, "gross_total"), b.total);
            retentionAt = out.length;
            // The ruled look carries the release date in the line itself: "Retention (5%) (Release: Nov 24, 2027)".
            const released =
              ruled && d.retentionReleaseDate
                ? ` (${fixedText(lang, "release")}: ${formatShortDate(d.retentionReleaseDate)})`
                : "";
            money(
              `${withPercent(label, d.retentionPercent)}${released}`,
              b.retention,
              isSubcontractor || boxTotal,
            );
            if (d.retentionReleaseDate && !ruled)
              out.push(
                note(
                  `${fixedText(lang, "retention_release")}: ${d.retentionReleaseDate}`,
                ),
              );
          }
          break;
        case "balance_due":
          if ((d.kind === "invoice" || schema.kind === "sales_receipt") && once("balance")) {
            markSummary("balance_due");
            money(label, b.balance, isCorporate || isSubcontractor || boxTotal, true);
          }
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
    // Safeguard: never silently drop non-zero shipping, adjustment, or round off charges when a saved or legacy
    // template omitted or hid that waterfall row while Total / Balance Due still includes it.
    const missingCharges: PdfMoney[] = [];
    const queueMissing = (label: string, minor: number) => {
      missingCharges.push({
        type: "money",
        label,
        minor,
        currency,
        boxed: false,
        ...(ruled ? { ruled: "row" as const } : {}),
      });
    };
    for (const entry of postTaxAdjustmentsWithSaved(d, saved)) queueMissing(entry.label, entry.amountMinor);
    if (b.shipping && once("shipping")) queueMissing("Shipping", b.shipping);
    if (b.adjustment && once("adjustment")) queueMissing("Adjustment", b.adjustment);
    if (b.roundOff && once("round_off")) queueMissing("Round off", b.roundOff);
    let chargeInsertAt = firstSummaryIdx ?? out.length;
    for (const row of missingCharges) {
      insertMoney(chargeInsertAt, row);
      chargeInsertAt += 1;
    }
    if (ruled) closeRuledTotals();
    // The document's total (saved server amount when there is one) in words, under the totals; nothing for a total that
    // is not positive or a currency the words cannot name.
    if (block.showAmountInWords === true && b.total > 0) {
      const words = amountInWords(b.total, currency, exponent);
      if (words) out.push(note(`${fixedText(lang, "amount_in_words")}: ${words}`));
    }
    // The ruled box ends on its last total line (Total, Balance due now, Payable now), drawn between two rules.
    const finalAt = totalRows.at(-1);
    if (ruled && finalAt !== undefined)
      out[finalAt] = { ...(out[finalAt] as PdfMoney), ruled: "final" };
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

  /** "Date: 2026-11-24", or "Date: November 24, 2026" when the title block asks for `dateFormat: "long"`. */
  const titleDateLine = (block: DocumentTitleBlock) =>
    `${block.dateLabel?.trim() || `${fixedText(lang, "date")}:`} ${block.dateFormat === "long" ? formatLongDate(d.issueDate) : d.issueDate}`.trim();

  const blockToPdf = (block: TemplateBlock, solo = false): PdfBlock[] => {
    switch (block.type) {
      case "company_header":
        if (!header) headerRowId = currentRowId;
        header ??= block;
        return [];
      case "document_title":
        if (!title) {
          title = block;
          if (block.subtitle?.trim()) {
            // A subtitle whose every variable is empty is dropped rather than printed as a dangling label.
            const line = resolveDroppingEmptyLines(block.subtitle, ctx).trim();
            if (line || !resolveVariables(block.subtitle, ctx).trim())
              leading.push(
                ...tagged(styled([text(line)], block.textStyle), block.id, currentRowId),
              );
          }
          // The strip of the three-part layout carries the date itself; every other layout keeps the date line.
          if (block.showDate && !stripCarriesDate(block))
            leading.push(
              ...tagged(
                styled([text(titleDateLine(block))], block.textStyle),
                block.id,
                currentRowId,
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
        if (rich.length > 0)
          return [
            ...styled(heading(block.title, ctx), block.headingStyle),
            ...styled(rich, block.bodyStyle),
          ];
        // An empty body of a notes / terms section prints what the document itself holds for it.
        const section = sectionOfBlock(block);
        const own = section === "notes" ? d.notes : section === "terms" ? d.paymentTerms : "";
        const lines = own
          ? own.split(/\r?\n/).filter((l) => l.trim()).map((t) => ({ text: t, bold: false }))
          : [];
        if (lines.length === 0) return [];
        if (block.listStyle === "bullets")
          return [
            ...styled(heading(block.title, ctx), block.headingStyle),
            ...styled(bulletLines(lines.map((line) => line.text), solo), block.bodyStyle),
          ];
        return [
          ...styled(heading(block.title, ctx), block.headingStyle),
          ...styled(richTextBlocks(lines), block.bodyStyle),
        ];
      }
      case "dynamic_table": {
        tableStyle ??= {
          header: block.headerStyle,
          grid: block.gridStyle,
          ...(block.gridColor ? { gridColor: block.gridColor } : {}),
          density: block.density,
          ...(block.bannerRows
            ? {
                bannerRows: true,
                ...(block.bannerFill ? { bannerFill: block.bannerFill } : {}),
              }
            : {}),
          ...(block.showSubtotals
            ? { showSubtotals: true, subtotalLabel: fixedText(lang, "subtotal") }
            : {}),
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
        ).map((printed) =>
          // The typography of the heading row and of the body cells.
          printed.type === "table"
            ? withTableStyles(printed, block.headerTextStyle, block.bodyTextStyle)
            : printed,
        );
      }
      case "callout_box": {
        const titleText = block.title ? resolveVariables(block.title, ctx).trim() : "";
        const richBlocks = htmlToRichBlocks(block.contentHtml, ctx).filter(
          (item): item is PdfRichText => item.type === "rich",
        );
        if (!titleText && richBlocks.length === 0) return [];
        const styledRich =
          block.bodyStyle
            ? (styled(richBlocks, block.bodyStyle) as PdfRichText[])
            : richBlocks;
        return [
          {
            type: "callout",
            ...(titleText ? { title: titleText } : {}),
            rich: styledRich,
            ...(block.borderColor ? { borderColor: block.borderColor } : {}),
            ...(block.backgroundColor ? { backgroundColor: block.backgroundColor } : {}),
            ...(block.borderWidthPt !== undefined ? { borderWidth: block.borderWidthPt } : {}),
            ...(block.paddingPt !== undefined ? { padding: block.paddingPt } : {}),
            ...(block.keepTogether !== undefined ? { keepTogether: block.keepTogether } : {}),
            ...(engineStyle(block.bodyStyle) ? { style: engineStyle(block.bodyStyle) } : {}),
          },
        ];
      }
      case "roster_table": {
        const visibleCols = block.columns.filter((c) => c.visible !== false);
        if (visibleCols.length === 0) return [];
        tableStyle ??= {
          header: block.headerStyle,
          grid: block.gridStyle,
          ...(block.gridColor ? { gridColor: block.gridColor } : {}),
          density: block.density,
        };
        const sourceWorkers: readonly RosterWorkerData[] =
          runtimeData?.workers ??
          (d.metaJson.roster_is_sample === true ? SAMPLE_ROSTER_WORKERS : []);
        if (sourceWorkers.length === 0) {
          const empty = block.emptyMessage
            ? resolveVariables(block.emptyMessage, ctx).trim()
            : "";
          return empty ? [text(empty)] : [];
        }
        const headers = visibleCols.map((c) => resolveVariables(c.label, ctx));
        const formatRowNumber = (index: number, fmt: "plain" | "dot" | "padded" | undefined) => {
          const n = index + 1;
          if (fmt === "dot") return `${n}.`;
          if (fmt === "padded") return String(n).padStart(2, "0");
          return String(n);
        };
        const cellValue = (worker: RosterWorkerData, col: (typeof visibleCols)[number], index: number) => {
          const raw =
            col.key === "row_number"
              ? formatRowNumber(index, col.numberFormat)
              : String(worker[col.key] ?? "");
          const trimmed = raw.trim();
          return col.uppercase ? capitals(trimmed) : trimmed;
        };
        const rows = sourceWorkers.map((worker, rowIndex) =>
          visibleCols.map((col) => cellValue(worker, col, rowIndex)),
        );
        const totalW = visibleCols.reduce((s, c) => s + (c.widthPct || 1), 0) || 1;
        const columnWidths = visibleCols.map((c) => (c.widthPct || 1) / totalW);
        const columnAlign = visibleCols.map((c) => c.align ?? "left") as PdfColumnAlign[];
        return [
          ...heading(block.title, ctx),
          withTableStyles(
            {
              type: "table",
              table: customTable({
                headers,
                rows,
                columnWidths,
                showSubtotal: false,
                showTotal: false,
              }),
              currency,
              columnAlign,
              standalone: true,
            },
            block.headerTextStyle,
            block.bodyTextStyle,
          ),
        ];
      }
      case "custom_table": {
        const cols = block.columns;
        if (cols.length === 0) return [];
        const curr = block.currency || currency;
        const exponent = exponentForCurrency(curr);
        const headers = cols.map((c) => resolveVariables(c.label, ctx));
        const metaTableMap =
          d.metaJson.custom_table_rows &&
          typeof d.metaJson.custom_table_rows === "object" &&
          !Array.isArray(d.metaJson.custom_table_rows)
            ? (d.metaJson.custom_table_rows as Record<string, CustomTableRow[] | undefined>)
            : undefined;
        const effectiveRows =
          block.fillMode === "per_document"
            ? (runtimeData?.customTables?.[block.id] ??
              metaTableMap?.[block.id] ??
              block.rows)
            : block.rows;
        const rows = effectiveRows.map((r) =>
          cols.map((c) => resolveVariables(r.cells[c.id] ?? "", ctx)),
        );
        const amountCol = block.amountColumnId
          ? cols.find((c) => c.id === block.amountColumnId)
          : undefined;
        if (block.showSubtotal && amountCol) {
          const { totalMinor } = computeCustomTableSubtotalMinor(
            effectiveRows,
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
          withTableStyles(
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
              // It carries its own subtotal row: it is no part of the items table's "Subtotal on every table but the last".
              standalone: true,
            },
            block.headerTextStyle,
            block.bodyTextStyle,
          ),
        ];
      }
      case "waterfall_totals": {
        const totals = totalsBlocks(block);
        // The ruled look already draws its own 240 pt box at the right edge: it is never wrapped in the compact columns.
        if (
          solo &&
          block.totalsStyle !== "ruled" &&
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
      case "page_break":
        return [
          {
            type: "page-break",
            ...(block.minRemainingMm ? { minRemaining: block.minRemainingMm * MM_TO_PT } : {}),
          },
        ];
      case "signature_matrix":
        return signatureBlocks(block, solo);
      case "bank_details": {
        // The settings panel's Bank details switch has no block of its own: off hides every bank block.
        if (tmpl.showBankDetails === false) return [];
        const orgBankRaw = (org as Record<string, unknown> | undefined)?.bank_details;
        const orgBank = typeof orgBankRaw === "string" ? orgBankRaw.trim() : "";
        const fields = [
          [fixedText(lang, "account_name"), block.accountName],
          [fixedText(lang, "account_number"), block.accountNumber],
          [fixedText(lang, "iban"), block.iban],
          [fixedText(lang, "bank"), block.bankName],
          [fixedText(lang, "branch"), block.branch ?? ""],
          [fixedText(lang, "swift"), block.swiftCode ?? ""],
        ].filter(([, v]) => v?.trim());
        const own = fields.map(([k, v]) => `${k}: ${v}`).join("\n");
        const resolvedText = d.bankDetails.trim() || orgBank;
        const body = resolvedText || own;
        if (!body) return [];
        // The Flutter box: an intro sentence and a label : value table in a 1 pt frame. Inside a side-by-side cell
        // (which cannot hold a box) the block prints as plain lines.
        if (block.style === "box" && solo) {
          const intro =
            block.intro === undefined
              ? DEFAULT_BANK_INTRO
              : resolveVariables(block.intro, ctx).trim();
          const title = block.title?.trim();
          return [
            ...(title
              ? [text(resolveVariables(title, ctx), { bold: true, keepWithNext: true })]
              : []),
            {
              type: "box",
              ...(intro ? { intro } : {}),
              rows: resolvedText
                ? bankRowsOf(resolvedText.split(/\r?\n/))
                : fields.map(([label, value]) => ({ label: label!, value: value!.trim() })),
            },
          ];
        }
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
          ...(block.listStyle === "bullets"
            ? bulletLines(body.split(/\r?\n/), solo)
            : [text(body)]),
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
  // Classic chrome: the custom fields print just before the first table block (the Flutter extra-field lines).
  let firstTableAt: number | null = null;
  for (const row of schema.rows) {
    if (row.visible === false) continue;
    currentRowId = row.id;
    const perColumn = row.columns.map((column) =>
      tagged(
        styled(blockToPdf(column.block, row.columns.length === 1), blockTextStyle(column.block)),
        column.block.id,
        row.id,
      ),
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
        rowBlocks =
          cells.length > 1 ? [{ type: "columns", cells, rowId: row.id }] : rowBlocks;
      } else if (perColumn.filter((blocks) => blocks.length > 0).length > 1)
        flattenedRowIds.push(row.id);
    }
    // A row that asks to be kept together carries its id as the group the engine keeps on one page.
    if (row.keepTogether)
      rowBlocks = rowBlocks.map((block) =>
        block.type === "page-break" ? block : { ...block, keepGroup: row.id },
      );
    if (row.pageBreakBefore && blocks.length > 0 && blocks.at(-1)?.type !== "page-break")
      blocks.push({ type: "page-break" });
    if (
      signaturesAt === null &&
      row.columns.some((column) => column.block.type === "signature_matrix")
    )
      signaturesAt = blocks.length;
    if (classic && firstTableAt === null) {
      const tableIndex = rowBlocks.findIndex((block) => block.type === "table");
      if (tableIndex >= 0) firstTableAt = blocks.length + tableIndex;
    }
    blocks.push(...rowBlocks);
    if (row.columns.some((column) => column.block.type === "key_value_grid"))
      detailsGridEnd = blocks.length;
  }
  // The document's own additional details (custom fields) are part of what it holds: they print as a short block of
  // "label: value" lines unless the design switches them off.
  const customFields = schema.pageConfig.printCustomFields === false ? [] : extraFields(d.metaJson);
  if (customFields.length) {
    // Classic (the Flutter look): one bold 11 pt "label: value" line per field, no heading, right before the items table.
    const details: PdfBlock[] = classic
      ? customFields.map((field) =>
          text(`${field.label}: ${field.value}`, { bold: true, size: 11 }),
        )
      : [
          text(fixedText(lang, "additional_details"), { bold: true, keepWithNext: true }),
          text(customFields.map((field) => `${field.label}: ${field.value}`).join("\n")),
        ];
    const at =
      (classic ? firstTableAt : null) ??
      detailsGridEnd ??
      notesAt ??
      signaturesAt ??
      blocks.length;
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
  // The classic header holds the names (Arabic one separate) and the tagline / tax / registration lines; address, e-mail
  // and phone move to the foot's contact line.
  const brandDetails =
    headerBlock && headerOnPage && !isSlotsHeader
      ? classic
        ? [resolved.tagline, resolved.taxLine, resolved.regLine].filter(Boolean)
        : headerDetailLines(resolved)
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
          const slotText: PdfText = {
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
          };
          // A custom text item carries its own typography (the other items follow the header's size and colour choices).
          cellBlocks.push(
            ...(item.kind === "text" ? styled([slotText], item.textStyle) : [slotText]).filter(
              isCellBlock,
            ),
          );
        }
      }
      if (cellBlocks.length > 0) {
        slotCells.push({ widthPct: slot.width, blocks: cellBlocks });
      }
    }
    if (slotCells.length > 0) {
      // Tagged like every design block, so the layout report (and the Page view) can select the slots header.
      leading.unshift({
        type: "columns",
        cells: slotCells,
        sourceId: headerBlock.id,
        rowId: headerRowId,
      });
    }
  }

  const titleBlock = title as DocumentTitleBlock | null;
  const docTitleOverride =
    typeof d.metaJson.document_title === "string"
      ? d.metaJson.document_title.trim()
      : "";
  const titleText =
    docTitleOverride ||
    (titleBlock
      ? resolveVariables(titleBlock.title, ctx).trim()
      : tmpl.documentTitle.trim());
  const referenceLabel = titleBlock?.showReferenceBadge === false
    ? null
    : d.metaJson.document_type === "credit_note"
      ? "Credit note"
      : titleBlock
        ? (titleBlock.referenceLabel ?? "").trim()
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
  const sizePt = paperSizePt(page);
  const watermarkText = page.watermark?.enabled ? str(page.watermark.text) : "";
  const footerText = resolveDroppingEmptyLines(page.footerText ?? "", ctx).trim();
  // The foot's contact line follows the header block's contact switch (the header no longer prints the same details).
  const classicContact = classic
    ? classicContactLine(
        org,
        headerBlock?.settings?.showContactDetails ?? brand.showContactDetails,
      )
    : "";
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
    ...(classic
      ? {
          // The header look (classic unless the header block says standard) and, with the logo switched on but no
          // picture to print, the initials badge of the Flutter header.
          headerStyle: {
            ...resolved.style,
            look: headerBlock?.settings?.headerStyle ?? "classic",
            initialsBadge: !preprinted && resolved.showLogo,
          },
          chrome: "classic" as const,
          ...(headerBlock && headerOnPage && !isSlotsHeader && resolved.arabicName
            ? { arabicName: resolved.arabicName }
            : {}),
          ...(classicContact ? { contactLine: classicContact } : {}),
          ...(titleBlock
            ? {
                titleStrip: classicTitleStrip({
                  block: titleBlock,
                  title: titleText,
                  reference,
                  date: titleBlock.showDate ? titleDateLine(titleBlock) : "",
                }),
              }
            : {}),
        }
      : headerBlock && hasHeaderStyle(headerBlock.settings)
        ? { headerStyle: resolved.style }
        : {}),
    // The standard page prints the title strip too, for the two centred layouts; every other title block keeps the
    // single title line (reference beside the title) it always printed (see `standardPageStrip`).
    ...(!classic && titleBlock && standardPageStrip(titleBlock)
      ? {
          titleStrip: classicTitleStrip({
            block: titleBlock,
            title: titleText,
            reference,
            date: titleBlock.showDate ? titleDateLine(titleBlock) : "",
          }),
        }
      : {}),
    ...(titleBlock?.firstPageOnly ? { titleFirstPageOnly: true } : {}),
    ...(brand.fontFamily && brand.fontFamily !== "inter" ? { fontFamily: brand.fontFamily } : {}),
    ...(page.headerOnLetterhead === "print" ? { headerOverBackground: true } : {}),
    imageSources,
    flattenedRowIds,
    ...(footerText ? { footerText } : {}),
    orientation: landscape ? "landscape" : "portrait",
    ...(sizePt ? { pageSize: sizePt } : {}),
    ...(pageNumbersSpec(page) ? { pageNumbers: pageNumbersSpec(page) } : {}),
    ...(page.pageBackground ? { pageBackground: page.pageBackground } : {}),
    ...(page.pageBorder ? { pageBorder: pageBorderSpec(page.pageBorder) } : {}),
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
