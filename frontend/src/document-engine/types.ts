import type { CustomTable } from "../domain/custom-table";
export type PdfImage = { bytes: Uint8Array; format: "png" | "jpeg" };
/**
 * Where a block came from in the template design. Optional on every block and never drawn: absent changes nothing. The
 * engine only reads it to say where the block landed (`renderPdfWithLayout`, `layout-report.ts`). Every PdfBlock made
 * from one design block carries the same `sourceId` (a heading and its body, several tables); `rowId` is the design row
 * that holds it. Blocks that exist outside the design rows (company header, footer, title strip) carry neither.
 */
export type PdfSource = {
  sourceId?: string;
  rowId?: string;
  /**
   * Blocks that carry the same `keepGroup` (consecutive ones) are kept on one page when they fit on one: the engine moves
   * the whole group to the next page when it would otherwise be split. A group taller than a page is not moved. Never drawn.
   */
  keepGroup?: string;
};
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
  /**
   * Only read under `page.chrome: "classic"`. `classic` (also when absent) is the Flutter header: logo (up to 95 x 70
   * pt, scaled by the logo size) on the left, the Arabic name (22 pt) above the English name beside it, a brand rule
   * below. `standard` draws the usual stacked header, repeated on every page.
   */
  look?: "standard" | "classic";
  /** Classic look: with no logo picture, a 70 x 70 brand-colour badge holding the company initials takes its place. */
  initialsBadge?: boolean;
};
/** All bytes must come from current-tenant authenticated downloads. No shared tenant fallback assets. */
export type PdfBranding = {
  orgId: number;
  name: string;
  /** The Arabic company name, drawn above the English one by the classic header (needs the text shaper). */
  arabicName?: string;
  /**
   * The document's own first block is the company header (the three-slot header), so the engine draws none of its own:
   * no name, details or logo, and the classic page no name, Arabic name, badge or rule at the top. The first page's title
   * (or title strip) then follows that first block; the classic page draws its brand rule right under it. Later pages
   * keep the compact title line (standard) or print no header (classic).
   */
  skipHeader?: boolean;
  /** The one contact line of the classic footer (already joined, e.g. "Phone : x • Email: y"). Empty or absent: none. */
  contactLine?: string;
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
/**
 * The font families a block (or the whole document, `PdfDocumentSpec.fontFamily`) can ask for. `inter` is the document
 * font that is supplied with the spec; the others are the PDF standard fonts (Helvetica, Times Roman, Courier with their
 * bold and real italic faces), which need no font file but encode WinAnsi only. A string the standard font cannot encode
 * (a rupee sign, Arabic) prints in the document font instead, so asking for a family never fails an export.
 */
export type PdfFontFamily = "inter" | "helvetica" | "times" | "courier";
/**
 * Typography of one text block. Every key is optional and absent keys change nothing: a block without `style` prints as
 * it always did. Sizes are in points and absolute (not scaled by the base font size); out-of-range numbers are clamped
 * and unknown values ignored, never an error. Which blocks honour which keys is listed in docs/document-engine-spec.md.
 */
export type PdfTextStyle = {
  fontFamily?: PdfFontFamily;
  /** 6 to 48 pt. Replaces the size the block would print at. */
  fontSize?: number;
  /** Replaces the block's own bold (a heading is bold unless this says false). */
  bold?: boolean;
  /** The standard fonts use their real italic face; the document font is skewed. */
  italic?: boolean;
  underline?: boolean;
  /** `#RRGGBB`; replaces the named ink. */
  color?: string;
  align?: "left" | "center" | "right" | "justify";
  /** Line height as a multiple of the font size, 1 to 2.5 (the default text line is 1.3). */
  lineHeight?: number;
  /** 0 to 60 pt above the block (dropped at the top of a page). */
  spaceBeforePt?: number;
  /** 0 to 60 pt below the block; replaces the usual gap. */
  spaceAfterPt?: number;
  /** -1 to 5 pt added after every character (PDF `Tc`). Not applied to shaped (Arabic) text. */
  letterSpacingPt?: number;
};
export type PdfText = PdfSource & {
  type: "text";
  text: string;
  size?: number;
  bold?: boolean;
  color?: PdfInk;
  align?: "left" | "right" | "center" | "justify";
  /** Optional typography; wins over `size`, `bold`, `color` and `align` above. */
  style?: PdfTextStyle;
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
export type PdfRichText = PdfSource & {
  type: "rich";
  runs: PdfRun[];
  align?: "left" | "center" | "right" | "justify";
  /**
   * Optional typography for the whole paragraph. `fontSize` replaces the heading or body size, `bold`, `italic` and
   * `underline` apply to every run (a run's own flag still adds to them), `align` wins over the `align` above.
   */
  style?: PdfTextStyle;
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
export type PdfMoney = PdfSource & {
  type: "money";
  label: string;
  minor: number;
  currency: string;
  boxed?: boolean;
  /**
   * Ruled summary (the Flutter look). `row`: a plain grey 10 pt line, label left and amount right, inside a box 240 pt
   * wide that sits at the right edge of the region. `final`: the last line of that box, bold 11 pt between two 1 pt black
   * rules. Absent keeps the bold line (or the boxed row) drawn today.
   */
  ruled?: "row" | "final";
  /**
   * Optional typography of the line: `fontFamily`, `fontSize` (the box and row grow with it), `bold`, `italic`, `color`
   * and `letterSpacingPt` are honoured; alignment, line height and paragraph spacing are not (a summary row is a fixed box).
   */
  style?: PdfTextStyle;
};
export type PdfColumnAlign = "left" | "center" | "right";
export type PdfTable = PdfSource & {
  type: "table";
  table: CustomTable;
  currency: string;
  /**
   * Optional alignment of the cell text per column (index = column). `null`/absent keeps the engine default: the amount
   * column right, the first column and description-like columns left, every other column centred. Headings stay centred.
   */
  columnAlign?: (PdfColumnAlign | null)[];
  /**
   * Optional typography of the heading row and of the body cells. `fontFamily`, `fontSize`, `bold`, `italic`,
   * `underline`, `color`, `lineHeight` and `letterSpacingPt` are honoured; `align` sets the default alignment of every
   * column (a per-column `columnAlign` still wins); paragraph spacing does not apply to a grid.
   */
  headerStyle?: PdfTextStyle;
  bodyStyle?: PdfTextStyle;
  /**
   * A table that stands apart from the items table (a freeform table with its own subtotal row): it takes no part in the
   * design's "Subtotal row on every table but the last" and never counts as the last table.
   */
  standalone?: boolean;
  /**
   * Optional formatting of body cells (the heading row is never touched; the Subtotal row keeps its own look). `cellStyles`
   * is keyed `${row}:${column}` by the printed grid (row 0 = first body row), `columnStyles` and `rowStyles` by the index
   * as a string. A cell's style is its column's, overlaid by its row's, overlaid by its own: cell > row > column > table
   * (the table's own look is `bodyStyle`). Absent keeps every cell as it prints today.
   */
  cellStyles?: Record<string, PdfCellStyle>;
  columnStyles?: Record<string, PdfCellStyle>;
  rowStyles?: Record<string, PdfCellStyle>;
};
/** The look of one table body cell; every key optional. `fill`/`color` are `#RRGGBB`, anything else is ignored. */
export type PdfCellStyle = {
  fill?: string;
  bold?: boolean;
  italic?: boolean;
  color?: string;
  align?: "left" | "center" | "right";
  valign?: "top" | "middle" | "bottom";
};
/** An organization picture drawn inline in the flow. Nothing is drawn when the organization has none. */
export type PdfImageBlock = PdfSource & {
  type: "image";
  source: "logo" | "letterhead" | "stamp" | "signature";
  size?: "small" | "medium" | "large";
  align?: "left" | "center" | "right";
};
/** A horizontal rule with `spacing` points above and below it. */
export type PdfRule = PdfSource & {
  type: "rule";
  thickness?: number;
  spacing?: number;
  color?: PdfInk;
};
export type PdfSpacer = PdfSource & { type: "spacer"; height: number };
/**
 * The box around a block (padding, border, background, margins). Every key is optional and absent keys change nothing: a
 * block without a box prints as it always did. Lengths are millimetres or points as named; out-of-range numbers are
 * clamped and unknown values ignored, never an error. See docs/document-engine-spec.md (A3).
 */
export type PdfBoxStyle = {
  /** 0 to 30 mm: one number for every side, or each side. Measured from the inner edge of the border. */
  paddingMm?:
    | number
    | { top?: number; right?: number; bottom?: number; left?: number };
  /** 0 to 6 pt. 0 or absent: no border. */
  borderWidthPt?: number;
  /** `#RRGGBB`; absent is black. */
  borderColor?: string;
  borderStyle?: "solid" | "dashed";
  /** Which sides carry the border; absent or empty is all four. */
  borderSides?: ("top" | "right" | "bottom" | "left")[];
  /** `#RRGGBB`: the fill behind the content and padding. */
  backgroundColor?: string;
  /** 0 to 30 mm above the frame (dropped at the top of a page). */
  marginBeforeMm?: number;
  /** 0 to 30 mm below the frame. */
  marginAfterMm?: number;
};
/**
 * Blocks laid out inside a box (`style`): the children are placed within the padding (so text wraps in the narrower
 * width), the fill is drawn first and the border last. The frame stays whole on one page when it fits one; a taller one
 * flows and gets a frame (with its padding) on every page it covers. The layout report gets ONE region per page for the
 * whole frame, padding included. Inside a `columns` cell `blocks` are cell blocks.
 */
export type PdfFrame = PdfSource & {
  type: "frame";
  style: PdfBoxStyle;
  blocks: PdfBlock[];
};
export type PdfCellFrame = PdfSource & {
  type: "frame";
  style: PdfBoxStyle;
  blocks: PdfCellBlock[];
};
/** Content that can sit in a side-by-side cell. */
export type PdfCellBlock =
  | PdfText
  | PdfMoney
  | PdfRichText
  | PdfTable
  | PdfImageBlock
  | PdfCellFrame;
/**
 * Cells laid out left to right (widths are percentages of the page width, a gap between them); the row is as tall as
 * the tallest cell and moves to the next page as a unit when it fits on one, else the cells print one under the other.
 */
export type PdfColumns = PdfSource & {
  type: "columns";
  cells: { widthPct: number; blocks: PdfCellBlock[] }[];
};
/**
 * A bordered box of `label : value` rows (the Flutter bank-details box): 16 pt padding, a 1 pt black frame, an optional
 * intro sentence (11 pt) and the rows in three columns (label 100 pt, `:` 15 pt, value the rest; 10 pt text, 2 pt above
 * and below every row). A row without a `label` spans the whole inner width. The box is kept whole: when it does not fit
 * the rest of the page it moves to the next page, and only a box taller than a page is split (a frame per page).
 */
export type PdfLabelledBox = PdfSource & {
  type: "box";
  intro?: string;
  rows: { label?: string; value: string }[];
  /** Optional typography: `fontFamily`, `fontSize` (the rows; the intro is 10% larger), `bold` (values), `italic`, `color`, `letterSpacingPt`, `spaceAfterPt`. */
  style?: PdfTextStyle;
};
/**
 * One bullet per item (the Flutter notes and terms): the marker at the left margin, the text 12 pt in (a hanging
 * indent, so wrapped lines align with the first), 2 pt between items. `size` is a design size like `PdfText.size`.
 */
export type PdfBulletList = PdfSource & {
  type: "bullets";
  items: string[];
  size?: number;
  /** Optional typography: `fontFamily`, `fontSize`, `bold`, `italic`, `underline`, `color`, `lineHeight`, `letterSpacingPt`, `spaceBeforePt`, `spaceAfterPt`. */
  style?: PdfTextStyle;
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
  | PdfLabelledBox
  | PdfBulletList
  | PdfFrame
  | PdfPageBreak;
/**
 * Starts a new page. With `minRemaining` (points) it is conditional: the break happens only when less than that much room
 * is left above the page foot, so a break near the end of a page does not leave a nearly empty page behind it.
 */
export type PdfPageBreak = PdfSource & {
  type: "page-break";
  minRemaining?: number;
};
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
  /** `black`: black fill, white bold heading (Flutter quote). `plain`: no fill, black bold heading (Flutter invoice). */
  header?: "solid" | "charcoal" | "subtle" | "clean" | "black" | "plain";
  /** `classic`: every cell framed with a 0.8 pt black line (Flutter); `bordered` frames with 0.5 pt grey. */
  grid?: "bordered" | "horizontal" | "minimal" | "classic";
  /** Line colour of the `classic` grid as `#RRGGBB` (Flutter quote: grey 9E9E9E); absent or invalid keeps it black. */
  gridColor?: string;
  density?: "compact" | "standard" | "relaxed";
  /** A row whose first cell spans the table (cells 1.. are `<<`) prints as a section banner: bold on a grey fill. */
  bannerRows?: boolean;
  /** Fill of a banner row: `grey100` (F5F5F5, default) or `grey200` (EEEEEE). */
  bannerFill?: "grey100" | "grey200";
  /**
   * Every table except the last table block gets an in-grid `Subtotal` row (label right-aligned in the cells before the
   * amount column, bold, the amount in the amount column). A single table gets none. Needs `amountColumnIndex`.
   */
  showSubtotals?: boolean;
  /** Text of the in-grid subtotal row (default `Subtotal`); the design's label language supplies it. */
  subtotalLabel?: string;
};
export type PdfTitleStrip = {
  title: string;
  /** Where the title sits; default `center`. */
  align?: "left" | "center";
  left?: string;
  right?: string;
  underline?: boolean;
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
    /**
     * `classic` is the Flutter page: the company header and a 1.5 pt brand rule on EVERY page, a brand rule and one
     * centred contact line at the foot, "Page X of Y" bottom right in grey 9 pt, and the title strip (`titleStrip`) on
     * the first page. Absent or `standard` is the original page. The header and the foot rule follow the letterhead
     * rules of the company header: they are left out over a letterhead or pre-printed page unless `headerOverBackground`.
     */
    chrome?: "standard" | "classic";
    /**
     * The right margin when it differs from `margin` (the left one). Absent: both sides use `margin`, as before.
     */
    marginRight?: number;
    /**
     * Where the page label is printed and how it reads. Absent: the page's own default (`Page X of Y` at the left foot,
     * grey 9 pt at the right under the classic chrome). `position: "none"` prints no label (the footer note stays).
     */
    pageNumbers?: {
      position?: "left" | "center" | "right" | "none";
      format?: "page_of" | "page_only";
    };
    /** `#RRGGBB`: every page is filled with this colour before anything else is drawn. Absent: no fill. */
    background?: string;
    /** A frame drawn on every page, `inset` points in from each page edge. Absent: no border. */
    border?: { width: number; color: string; inset: number };
  };
  /**
   * The first-page title strip, on every page style. The title is drawn bold 15 pt (centred, or at the left; black on
   * the classic page, the brand colour on the standard page), the `left` text at the left margin and the `right` text at
   * the right margin, 11 pt, all on one line; `underline` adds a 60 pt, 1 pt rule under the title. Absent: the single
   * title line. Later pages keep the title line of their page style.
   */
  titleStrip?: PdfTitleStrip;
  overlays?: PdfOverlay[];
  /** Centred small print at the foot of every page, beside "Page X of Y". Body content stops above it. */
  footerNote?: string;
  /** Base text size in points (default 10). Body text, money, branding and the title scale with it. */
  baseFontSize?: 9 | 10 | 11;
  /**
   * The document font family for every text that does not ask for its own. Absent or `inter` is the supplied document
   * font (or Helvetica when none is supplied), exactly as before.
   */
  fontFamily?: PdfFontFamily;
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
