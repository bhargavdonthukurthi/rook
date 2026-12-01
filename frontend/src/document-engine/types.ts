import type { CustomTable } from "../domain/custom-table";
export type PdfImage = { bytes: Uint8Array; format: "png" | "jpeg" };
/**
 * Look of the company header drawn at the top of the first page. Absent (or every field at its default) draws the
 * original header: left aligned, 14 pt name in the brand colour, 9 pt details, logo above at most 80 x 40 pt.
 * Sizes are design sizes in points; the engine scales them by the document base font size like every other text size.
 */
export type PdfHeaderStyle = {
  align: "left" | "center" | "right";
  nameSizePt: number;
  detailSizePt: number;
  /** Colour of the company name ("accent" is the brand colour); "muted" also greys the detail lines. */
  color: "accent" | "dark" | "muted";
  logoPosition: "above" | "left" | "right";
  logoMaxWidthPt: number;
  logoMaxHeightPt: number;
  /** Moves the header down from the top margin; the content flows below it. */
  offsetTopPt: number;
};
/** All bytes must come from current-tenant authenticated downloads. No shared tenant fallback assets. */
export type PdfBranding = {
  orgId: number;
  name: string;
  details?: string[];
  color?: string;
  header?: PdfHeaderStyle;
  logo?: PdfImage;
  /** Organization pictures an image block can print inline. A missing one prints nothing. */
  stamp?: PdfImage;
  signature?: PdfImage;
  letterhead?:
    PdfImage | { bytes: Uint8Array; format: "pdf"; pageIndex: number };
};
export type PdfFonts = {
  regular: Uint8Array;
  bold?: Uint8Array;
  arabic?: Uint8Array;
};
/** Named ink colours (a palette, not raw hex). "accent" is the organization brand colour. */
export type PdfInk =
  | "default"
  | "muted"
  | "accent"
  | "success"
  | "warning"
  | "danger";
export type PdfText = {
  type: "text";
  text: string;
  size?: number;
  bold?: boolean;
  color?: PdfInk;
  align?: "left" | "right" | "center";
  keepTogether?: boolean;
  /** Moves to the next page with the block that follows when that block would not start on this one (headings). */
  keepWithNext?: boolean;
};
/** One styled stretch of text inside a rich paragraph. Italic is drawn skewed (the document font has no italic face). */
export type PdfRun = {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
};
/**
 * A paragraph of styled runs (a letter or a rich-text block). `heading` 1 to 4 prints bold at 18/15/13/11 pt (scaled by
 * the base font size) with space around it; `list` prints a bullet or `index.` marker with a hanging indent, 14 pt per
 * `level` (0 is the outer list), and `continued` marks a further paragraph of the same item (indented, no marker).
 * Runs without styling in a paragraph without options print exactly like a `text` block.
 */
export type PdfRichText = {
  type: "rich";
  runs: PdfRun[];
  align?: "left" | "center" | "right" | "justify";
  heading?: 1 | 2 | 3 | 4;
  list?: {
    type: "bullet" | "number";
    level: number;
    index?: number;
    continued?: boolean;
  };
  /** Moves to the next page with the block that follows when that block would not start on this one (headings). */
  keepWithNext?: boolean;
};
export type PdfMoney = {
  type: "money";
  label: string;
  minor: number;
  currency: string;
  boxed?: boolean;
};
export type PdfColumnAlign = "left" | "center" | "right";
export type PdfTable = {
  type: "table";
  table: CustomTable;
  currency: string;
  /**
   * Optional alignment of the cell text per column (index = column). `null`/absent keeps the engine default: the amount
   * column right, the first column and description-like columns left, every other column centred. Headings stay centred.
   */
  columnAlign?: (PdfColumnAlign | null)[];
};
/** An organization picture drawn inline in the flow. Nothing is drawn when the organization has none. */
export type PdfImageBlock = {
  type: "image";
  source: "logo" | "letterhead" | "stamp" | "signature";
  size?: "small" | "medium" | "large";
  align?: "left" | "center" | "right";
};
/** A horizontal rule with `spacing` points above and below it. */
export type PdfRule = {
  type: "rule";
  thickness?: number;
  spacing?: number;
  color?: PdfInk;
};
export type PdfSpacer = { type: "spacer"; height: number };
/** Content that can sit in a side-by-side cell. */
export type PdfCellBlock =
  | PdfText
  | PdfMoney
  | PdfRichText
  | PdfTable
  | PdfImageBlock;
/**
 * Cells laid out left to right (widths are percentages of the page width, a gap between them); the row is as tall as
 * the tallest cell and moves to the next page as a unit when it fits on one, else the cells print one under the other.
 */
export type PdfColumns = {
  type: "columns";
  cells: { widthPct: number; blocks: PdfCellBlock[] }[];
};
export type PdfBlock =
  | PdfText
  | PdfRichText
  | PdfMoney
  | PdfTable
  | PdfImageBlock
  | PdfRule
  | PdfSpacer
  | PdfColumns
  | { type: "page-break" };
export type PdfOverlay = {
  image: PdfImage;
  page: "all" | "last" | number;
  x: number;
  y: number;
  width: number;
  height: number;
};
/** Optional validated shaping adapter. Raster glyphs preserve appearance but are not searchable text. */
export type PdfTextShaper = {
  measure: (text: string, size: number, bold: boolean) => number;
  rasterize: (
    text: string,
    size: number,
    bold: boolean,
    color: string,
  ) => Promise<{
    image: PdfImage;
    width: number;
    height: number;
    baselineFromTop: number;
    offsetX: number;
  }>;
};
/** Optional look of every table block: header fill, row lines and vertical padding. Absent fields keep the plain look. */
export type PdfTableStyle = {
  header?: "solid" | "charcoal" | "subtle" | "clean";
  grid?: "bordered" | "horizontal" | "minimal";
  density?: "compact" | "standard" | "relaxed";
};
export type PdfDocumentSpec = {
  orgId: number;
  title: string;
  reference: string;
  branding: PdfBranding;
  blocks: PdfBlock[];
  tableStyle?: PdfTableStyle;
  fonts?: PdfFonts;
  shaper?: PdfTextShaper;
  page?: {
    width?: number;
    height?: number;
    margin?: number;
    top?: number;
    bottom?: number;
    orientation?: "portrait" | "landscape";
    /** Pre-printed stationery: no company name, details or logo are drawn on the first page and 35 mm stays clear. */
    preprinted?: boolean;
    /** Draws the company header (first page) on top of a letterhead background instead of leaving it out. */
    headerOverBackground?: boolean;
    /** Faint diagonal text behind every page. Text the document font cannot draw is skipped, never an error. */
    watermark?: { text: string; opacity?: number };
  };
  overlays?: PdfOverlay[];
  /** Centred small print at the foot of every page, beside "Page X of Y". Body content stops above it. */
  footerNote?: string;
  /** Base text size in points (default 10). Body text, money, branding and the title scale with it. */
  baseFontSize?: 9 | 10 | 11;
};
export class DocumentEngineError extends Error {
  constructor(
    readonly code:
      | "invalid-layout"
      | "oversized-group"
      | "unsupported-text"
      | "invalid-branding",
    message: string,
  ) {
    super(message);
    this.name = "DocumentEngineError";
  }
}
