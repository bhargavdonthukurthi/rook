import {
  PDFDocument,
  StandardFonts,
  degrees,
  rgb,
  type PDFPage,
  type PDFImage,
  type PDFEmbeddedPage,
  type PDFFont,
  setCharacterSpacing,
} from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import {
  decimalMoney,
  exponentForCurrency,
  formatMoney,
  toMinor,
  safeMinor,
} from "../domain/money";
import {
  computedAmountForRow,
  hasAutoAmount,
  normalizeBannerRows,
  subtotalMinor,
  type CustomTable,
} from "../domain/custom-table";
import {
  DocumentEngineError,
  type PdfDocumentSpec,
  type PdfBlock,
  type PdfCellBlock,
  type PdfCellFrame,
  type PdfBulletList,
  type PdfImage,
  type PdfFrame,
  type PdfInk,
  type PdfLabelledBox,
  type PdfMoney,
  type PdfRichText,
  type PdfTable,
  type PdfText,
  type PdfTextStyle,
} from "./types";
import {
  mergedCells,
  mergedRowGroups,
  normalizeCanonical,
  resolveTableLayout,
  wrapText,
  type Measure,
} from "./table-layout";
import {
  canEncode,
  memoizeFont,
  metricStoreFor,
  reuseDeflatedFontStreams,
} from "./font-memo";
import {
  STANDARD_FACES,
  faceKey,
  familiesIn,
  isFamily,
  normalizeStyle,
  type Look,
} from "./text-style";
import { cellLookResolver } from "./cell-style";
import { bidiRuns, requiresShaping } from "./text-shaping";
import { normalizeBoxStyle, type NormBox } from "./box-style";
import {
  STRIP_GAP,
  drawClassicPageLabel,
  drawClassicRule,
  drawClassicStrip,
  planClassicFooter,
  planClassicHeader,
} from "./classic-chrome";
import type {
  LayoutPage,
  LayoutRegion,
  LayoutRegionKind,
  PdfLayoutReport,
} from "./layout-report";
import {
  HEADING_SIZES,
  HEADING_SPACE_AFTER,
  HEADING_SPACE_BEFORE,
  ITALIC_SKEW_DEGREES,
  LIST_INDENT,
  UNDERLINE_OFFSET,
  UNDERLINE_THICKNESS,
  layoutRuns,
  type Piece,
  type RichLine,
} from "./rich-text";
/** Height of the band a page break block reports in the layout (it draws nothing itself). */
const PAGE_BREAK_BAND = 14;
/** The least room a frame leaves between its bottom edge and what follows (the block's own gap counts when larger). */
const FRAME_GAP = 4;
const black = rgb(0, 0, 0),
  white = rgb(1, 1, 1),
  border = rgb(0.6, 0.6, 0.6);
/** Table header looks. Solid uses the brand colour; the other fills are fixed neutrals (charcoal, light tint, none). */
const charcoal = rgb(24 / 255, 24 / 255, 27 / 255),
  tint = rgb(241 / 255, 245 / 255, 249 / 255);
/** Neutral greys of the ruled totals (grey800) and of a table's section banners (grey100, grey200). */
const grey800 = rgb(66 / 255, 66 / 255, 66 / 255),
  bannerFills = {
    grey100: rgb(245 / 255, 245 / 255, 245 / 255),
    grey200: rgb(238 / 255, 238 / 255, 238 / 255),
  } as const;
const densityFactor = { compact: 0.6, standard: 1, relaxed: 1.5 } as const;
function readableInk(fill: ReturnType<typeof rgb>) {
  const lin = (v: number) =>
    v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  const luminance =
    0.2126 * lin(fill.red) + 0.7152 * lin(fill.green) + 0.0722 * lin(fill.blue);
  // Same rule as the template preview: white text when it reaches 4.5:1 on the fill, otherwise black.
  return 1.05 / (luminance + 0.05) >= 4.5 ? white : black;
}
/** A `#RRGGBB` colour of the page itself (fill, frame). */
function layoutColor(value: string, what: string) {
  if (!/^#[0-9a-f]{6}$/i.test(value))
    throw new DocumentEngineError("invalid-layout", `Invalid ${what} colour.`);
  return rgb(
    parseInt(value.slice(1, 3), 16) / 255,
    parseInt(value.slice(3, 5), 16) / 255,
    parseInt(value.slice(5, 7), 16) / 255,
  );
}
function brandColor(value?: string) {
  if (!value) return black;
  if (!/^#[0-9a-f]{6}$/i.test(value))
    throw new DocumentEngineError(
      "invalid-branding",
      "Invalid organization brand color.",
    );
  return rgb(
    parseInt(value.slice(1, 3), 16) / 255,
    parseInt(value.slice(3, 5), 16) / 255,
    parseInt(value.slice(5, 7), 16) / 255,
  );
}
/**
 * The table with an in-grid Subtotal row added: the label in the first cell, merged across the cells before the amount
 * column, and the table's own subtotal in the amount column. `layoutTable` is the same table with only the amount cell
 * filled in, so the column widths are measured on the amount and not on the (merged) label. Null when the table has no
 * amount column to add up (or it is the first column, so the label has no cell before it), or no rows.
 */
function withSubtotalRow(
  source: CustomTable,
  currency: string,
  label = "Subtotal",
): { table: CustomTable; layoutTable: CustomTable; index: number } | null {
  const at = source.amountColumnIndex;
  if (
    at === null ||
    at < 1 ||
    at >= source.headers.length ||
    source.rows.length === 0 ||
    source.showSubtotal === false
  )
    return null;
  const exponent = exponentForCurrency(currency),
    amount = decimalMoney(subtotalMinor(source, exponent), exponent);
  const row = source.headers.map((_, c) =>
    c === 0 ? label : c < at ? "<<" : c === at ? amount : "",
  );
  const probe = source.headers.map((_, c) => (c === at ? amount : ""));
  return {
    table: {
      ...source,
      rows: [...source.rows, row],
      rowHeights: source.rowHeights
        ? [...source.rowHeights, 0]
        : source.rowHeights,
    },
    layoutTable: { ...source, rows: [...source.rows, probe] },
    index: source.rows.length,
  };
}
/** The design size every engine-chosen text size is relative to. */
function baseFontSizeScale(size: number | undefined): number {
  return size === 9 || size === 11 ? size / 10 : 1;
}
/** True for a WOFF (1) font file. */
function isWoff(bytes: Uint8Array): boolean {
  return (
    bytes.length > 4 &&
    bytes[0] === 0x77 &&
    bytes[1] === 0x4f &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46
  );
}
/** Currency-safe base14 fallback only; unsupported language characters never silently disappear. */
export function safeBaseText(text: string): string {
  return text
    .replaceAll("₹", "Rs.")
    .replaceAll("₽", "RUB")
    .replaceAll("₺", "TRY")
    .replaceAll("₴", "UAH")
    .replaceAll("₸", "KZT")
    .replaceAll("–", "-")
    .replaceAll("—", "--")
    .replaceAll("’", "'")
    .replaceAll("“", '"')
    .replaceAll("”", '"')
    .replaceAll("…", "...")
    .replaceAll("\u00a0", " ");
}
function finite(value: number, label: string, min: number, max: number) {
  if (!Number.isFinite(value) || value < min || value > max)
    throw new DocumentEngineError("invalid-layout", `Invalid ${label}.`);
  return value;
}
async function decodeAsset<T>(
  code: DocumentEngineError["code"],
  message: string,
  decode: () => Promise<T>,
): Promise<T> {
  try {
    return await decode();
  } catch (error) {
    if (error instanceof DocumentEngineError) throw error;
    throw new DocumentEngineError(code, message);
  }
}
/** The PDF of `spec`, bytes only. The same render as `renderPdfWithLayout`, which also says where things landed. */
export async function renderPdfBytes(
  spec: PdfDocumentSpec,
): Promise<Uint8Array> {
  return (await renderPdfWithLayout(spec)).bytes;
}
/**
 * The PDF of `spec` and a layout report: for each page its size, and the rectangles the design's blocks, rows, table
 * rows, header, title strip and footer occupy on it (points from the page's top-left; see `layout-report.ts`). The
 * report is a pure side effect of the drawing loop, so the bytes are the same as without it. Blocks carry the design
 * ids they report under in `sourceId` / `rowId` (`PdfSource`); blocks without ids appear only inside their row.
 */
export async function renderPdfWithLayout(
  spec: PdfDocumentSpec,
): Promise<{ bytes: Uint8Array; layout: PdfLayoutReport }> {
  // Keep-together groups (`PdfSource.keepGroup`) are decided by measuring: a pass lays the document out, reports which
  // groups ended up split across two pages although they fit on one, and the next pass starts the first such group on a
  // fresh page. A document with no group takes exactly one pass, the same render as before.
  const forced = new Set<string>();
  for (let pass = 0; ; pass++) {
    const { keep, ...out } = await renderPass(spec, forced);
    const split = keep.find((group) => group.split && !forced.has(group.id));
    if (!split || pass >= MAX_KEEP_PASSES) return out;
    forced.add(split.id);
  }
}
/** Most extra layout passes a document with keep-together groups takes (one per group that had to move). */
const MAX_KEEP_PASSES = 12;
/** How a keep-together group landed in a pass: `split` is true when it crossed a page although it fits on one. */
type KeepOutcome = { id: string; split: boolean };
async function renderPass(
  spec: PdfDocumentSpec,
  forcedBreaks: ReadonlySet<string>,
): Promise<{
  bytes: Uint8Array;
  layout: PdfLayoutReport;
  keep: KeepOutcome[];
}> {
  if (
    !Number.isSafeInteger(spec.orgId) ||
    spec.orgId <= 0 ||
    spec.branding.orgId !== spec.orgId
  )
    throw new DocumentEngineError(
      "invalid-branding",
      "PDF branding must belong to the document organization.",
    );
  const doc = await PDFDocument.create();
  doc.setTitle(`${spec.title} ${spec.reference}`.trim());
  doc.setProducer("SoloHQ document engine");
  const color = brandColor(spec.branding.color);
  doc.registerFontkit(fontkit);
  // The whole-file fonts are deflated once, not on every save (byte-identical output).
  reuseDeflatedFontStreams(doc, [spec.fonts?.regular, spec.fonts?.bold]);
  // Full embedding is required for the supplied variable Inter.ttf; subsetting loses outlines despite valid extraction.
  const font = spec.fonts
    ? await decodeAsset(
        "unsupported-text",
        "The document font could not be read. Supply a valid font.",
        () => doc.embedFont(spec.fonts!.regular, { subset: false }),
      )
    : await doc.embedFont(StandardFonts.Helvetica);
  const bold = spec.fonts?.bold
    ? await decodeAsset(
        "unsupported-text",
        "The bold document font could not be read. Supply a valid font.",
        // A WOFF is only usable as a subset: whole-file embedding would put WOFF bytes where a font program belongs.
        () =>
          doc.embedFont(spec.fonts!.bold!, {
            subset: isWoff(spec.fonts!.bold!),
          }),
      )
    : spec.fonts
      ? font
      : await doc.embedFont(StandardFonts.HelveticaBold);
  // fontkit's layout is the dominant cost of a long document: repeat measurements and encodings are answered from memory.
  const fontStore = spec.fonts ? metricStoreFor(spec.fonts.regular) : null;
  if (spec.fonts && fontStore) {
    memoizeFont(font, fontStore);
    if (bold !== font) memoizeFont(bold, metricStoreFor(spec.fonts.bold!));
  }
  /**
   * The standard fonts (regular, bold, italic, bold italic of Helvetica, Times or Courier) that the spec's typography
   * asks for, embedded up front (a standard font is only a name: nothing is added to the file for a family nobody uses).
   * `docFamily` is the family of every text that names none; "inter" is the document font itself.
   */
  const docFamily = isFamily(spec.fontFamily) ? spec.fontFamily : "inter";
  const standard = new Map<string, PDFFont>();
  for (const family of familiesIn(spec))
    for (const [at, name] of STANDARD_FACES[family].entries())
      standard.set(faceKey(family, at % 2 === 1, at >= 2), await doc.embedFont(name));
  const standardFaces = new Set(standard.values());
  /** True when the document font can encode a string (a custom font remembers the answer across renders). */
  const fontEncodes = (value: string) => {
    if (fontStore) return canEncode(font, value);
    try {
      font.encodeText(value);
      return true;
    } catch {
      return false;
    }
  };
  /** Every size the engine chooses itself is scaled by the document's base size (10pt is the design size). */
  const scale = baseFontSizeScale(spec.baseFontSize);
  const boldGlyphs = new Set(bold === font ? [] : bold.getCharacterSet());
  /** The bold face for a string, or the regular face when the bold face lacks one of its glyphs (never an error). */
  const face = (
    value: string,
    isBold: boolean,
    family: Look["family"] = docFamily,
    italic = false,
  ): PDFFont => {
    // A standard family prints in its own faces, but only a string it can encode: anything else (a rupee sign,
    // Arabic) falls back to the document font for that string, so asking for a family never throws.
    if (family !== "inter") {
      const own = standard.get(faceKey(family, isBold, italic));
      if (own && canEncode(own, value)) return own;
    }
    return isBold &&
      (bold === font ||
        [...value].every((ch) => boldGlyphs.has(ch.codePointAt(0)!)))
      ? bold
      : font;
  };
  const text = (raw: string) => {
    if (requiresShaping(raw) && !spec.shaper)
      throw new DocumentEngineError(
        "unsupported-text",
        "Arabic/RTL PDF shaping is pending validation. Supply a validated text-shaping adapter to export this document.",
      );
    if (requiresShaping(raw)) return raw;
    const value = spec.fonts
      ? raw.replaceAll("\u00a0", " ")
      : safeBaseText(raw);
    if (fontEncodes(value)) return value;
    throw new DocumentEngineError(
      "unsupported-text",
      "The document font cannot render a character. Supply an appropriate embedded font.",
    );
  };
  /** True when the document font can draw a string as ordinary (searchable) text. */
  const encodable = (value: string) => fontEncodes(value);
  /** A left-to-right stretch of a mixed line is drawn as vector text, unless the font lacks one of its glyphs. */
  const drawsAsVector = (run: { text: string; rtl: boolean }) =>
    !run.rtl && encodable(run.text.replaceAll("\u00a0", " "));
  /** Width of a string, in the document's own look or in `look` (family, italic face, letter spacing). */
  const measureWith = (
    value: string,
    size: number,
    isBold: boolean | undefined,
    look?: Look,
  ): number => {
    const safe = text(value);
    if (!requiresShaping(safe)) {
      const w = face(safe, !!isBold, look?.family, look?.italic).widthOfTextAtSize(
        safe,
        size,
      );
      // Letter spacing adds its points after every character (shaped text is never spaced).
      return look?.spacing ? w + look.spacing * [...safe].length : w;
    }
    const runs = bidiRuns(safe);
    if (runs.length === 1) return spec.shaper!.measure(safe, size, !!isBold);
    return runs.reduce((sum, run) => {
      const part = run.text.replaceAll("\u00a0", " ");
      return (
        sum +
        (drawsAsVector(run)
          ? face(part, !!isBold, look?.family).widthOfTextAtSize(part, size)
          : spec.shaper!.measure(run.text, size, !!isBold))
      );
    }, 0);
  };
  const measure: Measure = (value, size, isBold) =>
    measureWith(value, size, isBold);
  /** A measurer bound to a look; the plain one when there is none. */
  const measureFor = (look?: Look): Measure =>
    look ? (value, size, isBold) => measureWith(value, size, isBold, look) : measure;
  const primaryTable = spec.blocks
    .flatMap((block): PdfBlock[] => (block.type === "frame" ? block.blocks : [block]))
    .find((block) => block.type === "table");
  const landscape =
    (spec.page?.orientation ??
      (primaryTable?.type === "table"
        ? primaryTable.table.orientation
        : null)) === "landscape";
  const width = finite(
      spec.page?.width ?? (landscape ? 841.89 : 595.28),
      "page width",
      100,
      2000,
    ),
    height = finite(
      spec.page?.height ?? (landscape ? 595.28 : 841.89),
      "page height",
      100,
      2000,
    );
  // True while a frame (`PdfFrame`) narrows the text column: `margin`, `rightEdge`, `available` and `floor` below are then the
  // frame's inner box, and `page*` keep the page's own. Outside a frame they are the same numbers, so nothing changes.
  let frameInset = false,
    /** Room the open frames keep clear at the top of a page (their top padding), for `capacity`. */
    frameTop = 0;
  const pageMargin = finite(
      spec.page?.margin ?? 30,
      "margin",
      0,
      Math.min(width, height) / 3,
    ),
    // Pre-printed stationery keeps its printed header area (35 mm) clear whatever the margin says.
    preprinted = !!spec.page?.preprinted,
    top = finite(
      Math.max(spec.page?.top ?? pageMargin, preprinted ? 99.21 : 0),
      "top margin",
      0,
      height / 2,
    ),
    bottom = finite(
      spec.page?.bottom ?? pageMargin,
      "bottom margin",
      0,
      height / 2,
    ),
    // The right margin is the left one unless the spec gives its own (`page.marginRight`), so a page without it lays out
    // with the very same numbers as before.
    marginRight = finite(
      spec.page?.marginRight ?? pageMargin,
      "right margin",
      0,
      Math.min(width, height) / 3,
    ),
    pageRightEdge = width - marginRight,
    pageAvailable =
      marginRight === pageMargin ? width - 2 * pageMargin : width - pageMargin - marginRight,
    /** Centres a stretch of `w` points in the text column (the page's centre when both margins are equal). */
    mid = (w: number) =>
      frameInset
        ? margin + (available - w) / 2
        : marginRight === pageMargin
          ? (width - w) / 2
          : pageMargin + (pageAvailable - w) / 2;
  let margin = pageMargin,
    rightEdge = pageRightEdge,
    available = pageAvailable;
  // The footer note shares the "Page X of Y" baseline; it is centred between the page label and the opposite margin,
  // and its lines stack upward, so body content stops above the highest line (never below the bottom margin).
  // Classic chrome (opt-in): the header and the foot rule follow the company header's letterhead rules, so they print
  // unless a letterhead or pre-printed page is in the way (and `headerOverBackground` says to print over it).
  const classic = spec.page?.chrome === "classic",
    classicOn =
      classic &&
      !preprinted &&
      (!spec.branding.letterhead || !!spec.page?.headerOverBackground);
  const classicFoot = classic
    ? planClassicFooter({
        width,
        margin,
        bottom,
        scale,
        chromeOn: classicOn,
        contactLine: spec.branding.contactLine,
        brand: color,
        black,
        // Times Roman is a standard PDF font (nothing to embed); the contact line falls back to the document font when
        // Times cannot draw it (for example Arabic or a currency sign outside Latin-1).
        serif:
          classicOn && spec.branding.contactLine?.trim()
            ? await doc.embedFont(StandardFonts.TimesRoman)
            : null,
        measure,
        requiresShaping,
        safe: safeBaseText,
        draw: (...args) => draw(...args),
      })
    : null;
  const numbers = spec.page?.pageNumbers;
  const footerSize = 8,
    footerLeading = 10,
    /** The standard page's label sits here; a footer note shares it, or stacks above a label that is centred. */
    labelBaseline = Math.max(8, bottom - 16),
    footerBaseline = classicFoot
      ? classicFoot.noteBase
      : labelBaseline +
        (spec.page?.pageNumbers?.position === "center" &&
        spec.footerNote?.trim()
          ? footerLeading
          : 0),
    pageLabelWidth = measure("Page 999 of 999", footerSize),
    footerNote = spec.footerNote?.trim(),
    footerLines = footerNote
      ? wrapText(
          text(footerNote),
          classic
            ? available
            : Math.max(40, available - 2 * (pageLabelWidth + 12)),
          footerSize,
          measure,
          false,
          true,
        )
      : [];
  // `floor` is the lowest the body may reach on a page; a frame raises it by its bottom padding while it is open.
  let floor = Math.max(
      footerLines.length
        ? Math.max(
            bottom,
            footerBaseline +
              (footerLines.length - 1) * footerLeading +
              footerSize +
              6,
          )
        : bottom,
      classicFoot?.floor ?? 0,
    );
  const pageFloor = floor;
  const image = async (
    value: PdfImage,
    code: DocumentEngineError["code"] = "invalid-branding",
  ): Promise<PDFImage> =>
    decodeAsset(
      code,
      "The document image could not be read. Supply a valid PNG or JPEG.",
      () =>
        value.format === "png"
          ? doc.embedPng(value.bytes)
          : doc.embedJpg(value.bytes),
    );
  const logo = spec.branding.logo ? await image(spec.branding.logo) : null;
  /** Pictures an image block may print inline, embedded once. */
  const pictures: Partial<
    Record<"logo" | "letterhead" | "stamp" | "signature", PDFImage>
  > = {};
  if (logo) pictures.logo = logo;
  if (spec.branding.stamp) pictures.stamp = await image(spec.branding.stamp);
  if (spec.branding.signature)
    pictures.signature = await image(spec.branding.signature);
  if (spec.branding.letterhead && spec.branding.letterhead.format !== "pdf")
    pictures.letterhead = await image(spec.branding.letterhead);
  const inks: Record<Exclude<PdfInk, "accent">, ReturnType<typeof rgb>> = {
    default: black,
    muted: rgb(0.42, 0.45, 0.5),
    success: rgb(0.09, 0.5, 0.24),
    warning: rgb(0.7, 0.42, 0.04),
    danger: rgb(0.75, 0.15, 0.15),
  };
  const inkOf = (name: PdfInk | undefined) =>
    name === "accent" ? color : inks[name ?? "default"];
  let background: PDFImage | PDFEmbeddedPage | null = null;
  /** The size the letterhead shows at: a PDF page with a /Rotate of 90 or 270 shows with its sides swapped. */
  let backgroundSize: { width: number; height: number } | null = null;
  if (spec.branding.letterhead) {
    const asset = spec.branding.letterhead;
    if (asset.format === "pdf") {
      const embedded = await decodeAsset(
        "invalid-branding",
        "The PDF letterhead could not be read. Supply a valid PDF.",
        async () => {
          const source = await PDFDocument.load(asset.bytes);
          if (
            !Number.isInteger(asset.pageIndex) ||
            asset.pageIndex < 0 ||
            asset.pageIndex >= source.getPageCount()
          )
            throw new DocumentEngineError(
              "invalid-branding",
              "Letterhead page is unavailable.",
            );
          const sourcePage = source.getPage(asset.pageIndex);
          // /Rotate turns the page clockwise when it is shown, but an embedded page keeps its unrotated content, so
          // the quarter turns are put into the embedding matrix (pdf-lib's default is the identity). An angle that
          // is not a multiple of 90 is ignored, as viewers do.
          const angle = sourcePage.getRotation().angle;
          const quarter =
            angle % 90 === 0 ? (((angle / 90) % 4) + 4) % 4 : 0;
          if (!quarter)
            return { page: (await doc.embedPages([sourcePage]))[0]! };
          const { x: mx, y: my, width: mw, height: mh } =
            sourcePage.getMediaBox();
          const matrix: [number, number, number, number, number, number] =
            quarter === 1
              ? [0, -1, 1, 0, -my, mw + mx]
              : quarter === 2
                ? [-1, 0, 0, -1, mw + mx, mh + my]
                : [0, 1, -1, 0, mh + my, -mx];
          const [page] = await doc.embedPages(
            [sourcePage],
            [{ left: mx, bottom: my, right: mx + mw, top: my + mh }],
            [matrix],
          );
          return {
            page: page!,
            size:
              quarter === 2
                ? { width: mw, height: mh }
                : { width: mh, height: mw },
          };
        },
      );
      background = embedded.page;
      backgroundSize = embedded.size ?? {
        width: embedded.page.width,
        height: embedded.page.height,
      };
    } else {
      background = await image(asset);
      backgroundSize = { width: background.width, height: background.height };
    }
  }
  /**
   * Where the letterhead is drawn. A source whose aspect ratio matches the page (within 1%) fills it exactly as it always
   * did; any other source is scaled uniformly to fit inside the page (contain) and centred, never distorted.
   */
  const letterheadBox = (source: { width: number; height: number }) => {
    const sw = source.width,
      sh = source.height;
    if (!(sw > 0 && sh > 0) || Math.abs(sw / sh / (width / height) - 1) <= 0.01)
      return { x: 0, y: 0, width, height };
    const fit = Math.min(width / sw, height / sh),
      w = sw * fit,
      h = sh * fit;
    return { x: (width - w) / 2, y: (height - h) / 2, width: w, height: h };
  };
  const backgroundBox = backgroundSize ? letterheadBox(backgroundSize) : null;
  const pages: PDFPage[] = [];
  let page!: PDFPage;
  let y = 0,
    bodyTop = 0;
  // Layout report. A pure side effect of the drawing below: it only reads positions the drawing already computed, never
  // measures or draws anything, so the PDF is the same with or without it. Extents are in the engine's own bottom-up y
  // (`top` above `bottom`) and become top-left coordinates in `report()`.
  type Extent = { x0: number; x1: number; top: number; bottom: number };
  type Spans = Map<number, Extent>;
  type Source = { sourceId?: string; rowId?: string };
  const addExtent = (spans: Spans, at: number, extent: Extent) => {
    const known = spans.get(at);
    if (!known) spans.set(at, { ...extent });
    else {
      known.x0 = Math.min(known.x0, extent.x0);
      known.x1 = Math.max(known.x1, extent.x1);
      known.top = Math.max(known.top, extent.top);
      known.bottom = Math.min(known.bottom, extent.bottom);
    }
  };
  const region = (
    kind: LayoutRegionKind,
    id: string,
    at: number,
    extent: Extent,
    more: Partial<LayoutRegion> = {},
  ): LayoutRegion => ({
    id,
    kind,
    page: at,
    x: extent.x0,
    y: height - extent.top,
    w: extent.x1 - extent.x0,
    h: extent.top - extent.bottom,
    ...more,
  });
  const chromeRegions: LayoutRegion[] = [],
    blockRegions: LayoutRegion[] = [],
    tableRowRegions: LayoutRegion[] = [],
    rowSpans = new Map<string, Spans>();
  /** Header, title strip and footer: the page chrome, recorded as drawn (a region with no height is not recorded). */
  const chromeRegion = (kind: "header" | "title" | "footer", at: number, extent: Extent) => {
    if (extent.top - extent.bottom > 0 && extent.x1 - extent.x0 > 0)
      chromeRegions.push(region(kind, kind, at, extent));
  };
  /** The design block being drawn, and the run of consecutive blocks of one design block (one region per page). */
  let current: Source | null = null,
    group: { sourceId: string; rowId?: string; spans: Spans } | null = null,
    blockOn = true;
  const flushGroup = () => {
    if (!group) return;
    for (const [at, extent] of [...group.spans].sort((a, b) => a[0] - b[0]))
      if (extent.top - extent.bottom > 0)
        blockRegions.push(
          region("block", group.sourceId, at, extent, group.rowId ? { rowId: group.rowId } : {}),
        );
    group = null;
  };
  const beginSource = (source: Source) => {
    if (group && group.sourceId !== source.sourceId) flushGroup();
    if (source.sourceId && !group)
      group = {
        sourceId: source.sourceId,
        ...(source.rowId ? { rowId: source.rowId } : {}),
        spans: new Map(),
      };
    current = source.sourceId || source.rowId ? source : null;
  };
  /** The lowest point drawn since a frame part began (see `renderFrame`): the frame ends under its content, not under the gap after it. */
  const lowTrackers: { low: number }[] = [];
  /** What the current block drew on the current page, from `top` down to `bottom`. */
  const touch = (top: number, bottom: number, x0 = margin, x1 = rightEdge) => {
    for (const tracker of lowTrackers) tracker.low = Math.min(tracker.low, bottom);
    if (!current) return;
    const extent = { x0, x1, top, bottom },
      at = pages.length - 1;
    if (blockOn && group) addExtent(group.spans, at, extent);
    if (current.rowId) {
      let spans = rowSpans.get(current.rowId);
      if (!spans) rowSpans.set(current.rowId, (spans = new Map()));
      addExtent(spans, at, extent);
    }
  };
  const report = (): PdfLayoutReport => {
    flushGroup();
    const rowRegions: LayoutRegion[] = [];
    for (const [rowId, spans] of rowSpans)
      for (const [at, extent] of [...spans].sort((a, b) => a[0] - b[0]))
        if (extent.top - extent.bottom > 0)
          rowRegions.push(region("row", rowId, at, extent));
    const sizes: LayoutPage[] = pages.map(() => ({ width, height }));
    return {
      pages: sizes,
      regions: [...chromeRegions, ...rowRegions, ...blockRegions, ...tableRowRegions],
    };
  };
  const shapedDraws: {
    page: PDFPage;
    text: string;
    x: number;
    y: number;
    size: number;
    bold: boolean;
    color: string;
  }[] = [];
  const draw = (
    value: string,
    x: number,
    baseline: number,
    size = 10,
    fontStyle: "regular" | "bold" = "regular",
    ink = black,
    /** Italic draws the text skewed; shaped (Arabic) text is never skewed. */
    italic = false,
    /** Family, real italic, underline and letter spacing; shaped (Arabic) text keeps only its colour, size and weight. */
    look?: Look,
  ) => {
    const safe = text(value);
    if (requiresShaping(safe)) {
      const channels =
        "red" in ink ? [ink.red, ink.green, ink.blue] : [0, 0, 0];
      const hex =
        "#" +
        channels
          .map((v) =>
            Math.round(v * 255)
              .toString(16)
              .padStart(2, "0"),
          )
          .join("");
      // A line that starts left to right keeps its reading order: each Arabic stretch is shaped on its own and the
      // rest (the English label, the blank line) is drawn beside it as ordinary text. Any other line is one picture.
      const runs = bidiRuns(safe);
      let cursor = x;
      for (const run of runs) {
        if (runs.length > 1 && drawsAsVector(run)) {
          const part = run.text.replaceAll("\u00a0", " "),
            runFace = face(part, fontStyle === "bold", look?.family);
          page.drawText(part, {
            x: cursor,
            y: baseline,
            size,
            font: runFace,
            color: ink,
          });
          cursor += runFace.widthOfTextAtSize(part, size);
          continue;
        }
        shapedDraws.push({
          page,
          text: run.text,
          x: cursor,
          y: baseline,
          size,
          bold: fontStyle === "bold",
          color: hex,
        });
        cursor += spec.shaper!.measure(run.text, size, fontStyle === "bold");
      }
    } else {
      const wantItalic = italic || !!look?.italic,
        drawn = face(safe, fontStyle === "bold", look?.family, wantItalic);
      // Letter spacing is the PDF text state `Tc`, set before the text and put back after it.
      if (look?.spacing) page.pushOperators(setCharacterSpacing(look.spacing));
      page.drawText(safe, {
        x,
        y: baseline,
        size,
        font: drawn,
        color: ink,
        // pdf-lib's ySkew tilts the vertical strokes to the right (its xSkew would tilt the baseline). A standard font
        // prints its real italic face instead of a skewed upright one.
        ...(wantItalic && !standardFaces.has(drawn)
          ? { ySkew: degrees(ITALIC_SKEW_DEGREES) }
          : {}),
      });
      if (look?.spacing) page.pushOperators(setCharacterSpacing(0));
      if (look?.underline) {
        const at = baseline - size * UNDERLINE_OFFSET;
        page.drawLine({
          start: { x, y: at },
          end: {
            x:
              x +
              drawn.widthOfTextAtSize(safe, size) +
              (look.spacing ? look.spacing * [...safe].length : 0),
            y: at,
          },
          thickness: Math.max(0.4, size * UNDERLINE_THICKNESS),
          color: ink,
        });
      }
    }
  };
  /**
   * An Arabic watermark is shaped like every other Arabic text: through the shaper, as pictures placed along the
   * rotated baseline (a mixed "DRAFT مسودة" keeps its reading order, one picture per run). The pictures are made once
   * here, before the first page, so the watermark can still be drawn behind the content of every page.
   */
  const shapedWatermark: {
    image: PDFImage;
    x: number;
    y: number;
    width: number;
    height: number;
  }[] = [];
  const shapedMark = spec.page?.watermark?.text.trim();
  if (shapedMark && requiresShaping(shapedMark)) {
    // Without a shaper this is the engine's usual recoverable error, not an empty page.
    text(shapedMark);
    const markAngle = Math.PI / 4,
      markDiagonal = Math.hypot(width, height),
      runs = bidiRuns(shapedMark),
      widthAt = (at: number) =>
        runs.reduce((sum, run) => sum + spec.shaper!.measure(run.text, at, true), 0);
    let markSize = 90;
    const naturalWidth = widthAt(markSize);
    if (naturalWidth > markDiagonal * 0.7)
      markSize = (markSize * markDiagonal * 0.7) / naturalWidth;
    const total = widthAt(markSize),
      cos = Math.cos(markAngle),
      sin = Math.sin(markAngle),
      // Baseline start: the text's visual centre (a third of the size above the baseline) lands on the page centre.
      startX = width / 2 - (total / 2) * cos + (markSize / 3) * sin,
      startY = height / 2 - (total / 2) * sin - (markSize / 3) * cos;
    let cursor = 0;
    for (const run of runs) {
      const raster = await spec.shaper!.rasterize(
        run.text,
        markSize,
        true,
        "#000000",
      );
      for (const value of [raster.width, raster.height, raster.baselineFromTop])
        finite(value, "shaped text dimensions", 0, 2000);
      // The picture's bottom-left corner, in text space then rotated about the baseline start.
      const localX = cursor + raster.offsetX,
        localY = -(raster.height - raster.baselineFromTop);
      shapedWatermark.push({
        image: await image(raster.image, "unsupported-text"),
        x: startX + localX * cos - localY * sin,
        y: startY + localX * sin + localY * cos,
        width: raster.width,
        height: raster.height,
      });
      cursor += spec.shaper!.measure(run.text, markSize, true);
    }
  }
  /** Drawn before any content so it sits behind it. Centred on the page, rotated 45 degrees, scaled to fit. */
  const drawWatermark = () => {
    const mark = spec.page?.watermark?.text.trim();
    if (!mark) return;
    if (requiresShaping(mark)) {
      const opacity = finite(
        spec.page?.watermark?.opacity ?? 0.08,
        "watermark",
        0,
        1,
      );
      for (const part of shapedWatermark)
        page.drawImage(part.image, {
          x: part.x,
          y: part.y,
          width: part.width,
          height: part.height,
          opacity,
          rotate: degrees(45),
        });
      return;
    }
    let safe: string;
    try {
      safe = safeBaseText(mark);
      bold.encodeText(safe);
    } catch {
      return;
    }
    const angle = Math.PI / 4,
      diagonal = Math.hypot(width, height);
    let size = 90;
    const markFont = face(safe, true);
    const natural = markFont.widthOfTextAtSize(safe, size);
    if (natural > diagonal * 0.7) size = (size * diagonal * 0.7) / natural;
    const w = markFont.widthOfTextAtSize(safe, size);
    page.drawText(safe, {
      x: width / 2 - (w / 2) * Math.cos(angle) + (size / 3) * Math.sin(angle),
      y: height / 2 - (w / 2) * Math.sin(angle) - (size / 3) * Math.cos(angle),
      size,
      font: markFont,
      color: black,
      opacity: finite(spec.page?.watermark?.opacity ?? 0.08, "watermark", 0, 1),
      rotate: degrees(45),
    });
  };
  const titleText = `${spec.title} ${spec.reference}`.trim();
  /** Pages after the first (without a letterhead) carry only the title line and a thin rule. */
  const compactTitleSize = 10,
    compactLines = () =>
      wrapText(titleText, pageAvailable, compactTitleSize, measure, true);
  const compactHeight = () => compactLines().length * 14 + 6 + 10;
  /** The company header may print over a letterhead background (first page only; later pages keep the title line). */
  const headerOverBackground = !!spec.page?.headerOverBackground;
  /** Height of the title line(s) under the header, for sizing a page that has no company header. */
  const titleBlockHeight = () =>
    wrapText(titleText, pageAvailable, 12 * scale, measure, true).length *
      16 *
      scale +
    10;
  // Classic chrome: the header is planned once (every page prints the same one); `classicAfterHeader` is where the body
  // starts on every page below it (the first page's title strip comes after it).
  // `skipHeader`: the document's first block is the company header, so the engine draws no header of its own.
  const skipHeader = !!spec.branding.skipHeader && !preprinted;
  const classicHeader =
    classicOn &&
    !skipHeader &&
    (spec.branding.header?.look ?? "classic") === "classic"
      ? planClassicHeader({
          width,
          height,
          margin,
          top,
          available,
          scale,
          branding: spec.branding,
          logo,
          brand: color,
          black,
          muted: inks.muted,
          white,
          measure,
          encodable,
          requiresShaping,
          draw: (...args) => draw(...args),
          finite,
        })
      : null;
  let classicAfterHeader = 0;
  // Page fill and frame (opt-in; absent draws nothing). Colours are `#RRGGBB`; anything else is refused.
  const pageFill = spec.page?.background
    ? layoutColor(spec.page.background, "page background")
    : null;
  const pageFrame = spec.page?.border
    ? {
        color: layoutColor(spec.page.border.color, "page border"),
        width: finite(spec.page.border.width, "page border width", 0.1, 20),
        inset: finite(
          spec.page.border.inset,
          "page border inset",
          0,
          Math.min(width, height) / 4,
        ),
      }
    : null;
  /** `skipHeader`: prints the first page's title (and the classic brand rule) once the first block, the header, is drawn. */
  let titleAfterFirstBlock: (() => void) | null = null;
  const newPageBase = () => {
    const continuation = pages.length > 0 && !background && !classic;
    page = doc.addPage([width, height]);
    pages.push(page);
    // The page fill is the first thing drawn, so the letterhead, the watermark and the content all sit on top of it.
    if (pageFill)
      page.drawRectangle({
        x: 0,
        y: 0,
        width,
        height,
        color: pageFill,
      });
    if (background) {
      const box = backgroundBox!;
      if ("scaleToFit" in background)
        page.drawImage(background as PDFImage, box);
      else
        page.drawPage(background as PDFEmbeddedPage, {
          x: box.x,
          y: box.y,
          // Scaled against the size the page SHOWS at (swapped for a quarter turn), not the unrotated embedded size.
          xScale: box.width / backgroundSize!.width,
          yScale: box.height / backgroundSize!.height,
        });
    }
    drawWatermark();
    if (pageFrame)
      page.drawRectangle({
        x: pageFrame.inset,
        y: pageFrame.inset,
        width: width - 2 * pageFrame.inset,
        height: height - 2 * pageFrame.inset,
        borderColor: pageFrame.color,
        borderWidth: pageFrame.width,
      });
    y = height - top;
    if (continuation) {
      for (const line of compactLines()) {
        draw(
          line,
          margin,
          y - compactTitleSize,
          compactTitleSize,
          "bold",
          color,
        );
        y -= 14;
      }
      y -= 6;
      page.drawLine({
        start: { x: margin, y },
        end: { x: rightEdge, y },
        thickness: 0.5,
        color: border,
      });
      y -= 10;
      bodyTop = y;
      if (bodyTop - floor < 30)
        throw new DocumentEngineError(
          "invalid-layout",
          "Branding leaves insufficient printable space.",
        );
      return;
    }
    if (classicHeader) {
      classicHeader.draw(page);
      const { x, width: w, top: t, bottom: b } = classicHeader.extent;
      chromeRegion("header", pages.length - 1, {
        x0: x,
        x1: x + w,
        top: height - t,
        bottom: height - b,
      });
      y = classicHeader.bodyY;
    } else if (
      (classic
        ? classicOn
        : !background || (headerOverBackground && pages.length === 1)) &&
      !preprinted &&
      !skipHeader
    ) {
      // Sizes are design sizes (the defaults are the original header); line heights keep the original 18/14 and 12/9.
      const style = spec.branding.header;
      const nameDesign = finite(
          style?.nameSizePt ?? 14,
          "header name size",
          6.5,
          72,
        ),
        detailDesign = finite(
          style?.detailSizePt ?? 9,
          "header detail size",
          6.5,
          72,
        ),
        nameSize = nameDesign * scale,
        detailSize = detailDesign * scale,
        nameLeading = ((nameDesign * 18) / 14) * scale,
        detailLeading = ((detailDesign * 12) / 9) * scale,
        align = style?.align ?? "left",
        offset = finite(style?.offsetTopPt ?? 0, "header offset", 0, 300),
        nameInk =
          style?.color === "dark"
            ? black
            : style?.color === "muted"
              ? inks.muted
              : color,
        detailInk = style?.color === "muted" ? inks.muted : black;
      y -= offset;
      const dimensions = logo
        ? logo.scaleToFit(
            finite(style?.logoMaxWidthPt ?? 80, "header logo width", 8, 600),
            finite(style?.logoMaxHeightPt ?? 40, "header logo height", 8, 600),
          )
        : null;
      const logoGap = 10;
      // A logo beside the text needs room for it: on a very narrow page it goes above instead.
      const beside =
        !!dimensions &&
        (style?.logoPosition ?? "above") !== "above" &&
        available - dimensions.width - logoGap >= 60;
      const textLeft =
        margin + (beside && style?.logoPosition === "left" ? dimensions!.width + logoGap : 0);
      const textWidth = available - (beside ? dimensions!.width + logoGap : 0);
      const textX = (lineWidth: number) =>
        align === "right"
          ? textLeft + textWidth - lineWidth
          : align === "center"
            ? textLeft + (textWidth - lineWidth) / 2
            : textLeft;
      const headerTop = y;
      if (logo && dimensions) {
        const x = beside
          ? style?.logoPosition === "left"
            ? margin
            : margin + available - dimensions.width
          : align === "right"
            ? margin + available - dimensions.width
            : align === "center"
              ? margin + (available - dimensions.width) / 2
              : margin;
        page.drawImage(logo, {
          x,
          y: y - dimensions.height,
          width: dimensions.width,
          height: dimensions.height,
        });
        if (!beside) y -= dimensions.height + 8;
      }
      for (const line of wrapText(
        spec.branding.name,
        textWidth,
        nameSize,
        measure,
        true,
      )) {
        draw(
          line,
          align === "left" ? textLeft : textX(measure(line, nameSize, true)),
          y - nameSize,
          nameSize,
          "bold",
          nameInk,
        );
        y -= nameLeading;
      }
      for (const detail of spec.branding.details ?? [])
        for (const line of wrapText(detail, textWidth, detailSize, measure)) {
          draw(
            line,
            align === "left" ? textLeft : textX(measure(line, detailSize)),
            y - detailSize,
            detailSize,
            "regular",
            detailInk,
          );
          y -= detailLeading;
        }
      // Beside the text, the header is as tall as the taller of the logo and the text.
      if (beside && dimensions)
        y = Math.min(y, headerTop - dimensions.height);
      chromeRegion("header", pages.length - 1, {
        x0: margin,
        x1: margin + available,
        top: headerTop,
        bottom: y,
      });
      y -= 8;
    }
    if (classic) classicAfterHeader = y;
    // The classic page prints its title once (the strip, or the usual line); later pages have the repeated header only.
    // The standard page prints the strip on its first page too when the title block asks for one (the other pages keep
    // the title line, as the compact header of a continuation page or, over a letterhead, the 12 pt line).
    const printTitle = () => {
      const stripHere = pages.length === 1 && !!spec.titleStrip;
      const plainTitle = classic ? pages.length === 1 && !spec.titleStrip : !stripHere;
      const titleTop = y;
      for (const line of plainTitle
        ? wrapText(titleText, available, 12 * scale, measure, true)
        : []) {
        draw(line, margin, y - 12 * scale, 12 * scale, "bold", color);
        y -= 16 * scale;
      }
      if (plainTitle)
        chromeRegion("title", pages.length - 1, {
          x0: margin,
          x1: margin + available,
          top: titleTop,
          bottom: y,
        });
      if (plainTitle) y -= 10;
      else if (stripHere && spec.titleStrip)
        y = drawClassicStrip({
          width,
          margin,
          marginRight,
          available,
          scale,
          black,
          measure,
          draw: (...args) => draw(...args),
          page,
          strip: spec.titleStrip,
          // The standard page keeps its brand-coloured title; the classic strip is black.
          ...(classic ? {} : { titleInk: color }),
          y,
        });
      if (!plainTitle && stripHere && spec.titleStrip)
        chromeRegion("title", pages.length - 1, {
          x0: margin,
          x1: margin + available,
          top: titleTop,
          // The strip returns the y the body continues from, `STRIP_GAP` under it.
          bottom: y + STRIP_GAP,
        });
      bodyTop = y;
      if (bodyTop - floor < 30)
        throw new DocumentEngineError(
          "invalid-layout",
          "Branding leaves insufficient printable space.",
        );
    };
    if (skipHeader && pages.length === 1 && spec.blocks.length > 0) {
      // The document's first block is the company header: the title follows it (see `titleAfterFirstBlock`).
      bodyTop = y;
      if (bodyTop - floor < 30)
        throw new DocumentEngineError(
          "invalid-layout",
          "Branding leaves insufficient printable space.",
        );
      titleAfterFirstBlock = () => {
        if (classicOn && (spec.branding.header?.look ?? "classic") === "classic")
          y = drawClassicRule({ page, width, brand: color, y });
        printTitle();
      };
    } else printTitle();
  };
  /* ---- Frames (`PdfFrame`): children laid out inside padding, with a fill under them and a border around them. ---- */
  type Layer = { stream: unknown; ref: unknown };
  type FramePart = { top: number; layer: Layer | null; tracker: { low: number } };
  type OpenFrame = {
    box: NormBox;
    /** The frame's outer edges, and the text column, floor and top reserve it was opened in (restored when it closes). */
    x0: number;
    x1: number;
    outer: { margin: number; rightEdge: number; available: number; floor: number; frameTop: number; inset: boolean };
    /** The frame's own ids, for the layout report. */
    source: Source | null;
    /** What it has drawn on the current page. */
    part: FramePart | null;
  };
  const frames: OpenFrame[] = [];
  /** The block list being laid out: the document's, or the children of the frame being drawn (look-ahead reads it). */
  let list: PdfBlock[] = spec.blocks;
  type PageInternals = {
    contentStream?: unknown;
    contentStreamRef?: unknown;
    getContentStream: (useExisting?: boolean) => unknown;
  };
  /**
   * An empty content stream put into the page's drawing order here, to be filled in later: a frame's fill must be drawn
   * UNDER its content, but its height is only known once the content is laid out. pdf-lib appends every drawing to the
   * page's current stream, so a new stream is started for the layer and another one for what follows it.
   */
  const reserveLayer = (target: PDFPage): Layer => {
    const inner = target as unknown as PageInternals;
    inner.getContentStream(false);
    const layer = { stream: inner.contentStream, ref: inner.contentStreamRef };
    inner.getContentStream(false);
    return layer;
  };
  const drawInLayer = (target: PDFPage, layer: Layer, paint: () => void) => {
    const inner = target as unknown as PageInternals;
    const saved = { stream: inner.contentStream, ref: inner.contentStreamRef };
    inner.contentStream = layer.stream;
    inner.contentStreamRef = layer.ref;
    try {
      paint();
    } finally {
      inner.contentStream = saved.stream;
      inner.contentStreamRef = saved.ref;
    }
  };
  /** Fill (into its reserved layer) and border of a frame part whose outer edges are `x0..x1` and `top..bottom`. */
  const paintFrame = (
    target: PDFPage,
    layer: Layer | null,
    box: NormBox,
    x0: number,
    x1: number,
    top: number,
    bottom: number,
  ) => {
    const w = x1 - x0,
      h = top - bottom;
    if (w <= 0 || h <= 0) return;
    if (box.fill && layer)
      drawInLayer(target, layer, () =>
        target.drawRectangle({ x: x0, y: bottom, width: w, height: h, color: box.fill! }),
      );
    const bw = box.borderWidth;
    if (!bw) return;
    // The stroke is centred on its path, so the path sits half a width inside the frame's edge.
    const half = bw / 2,
      dash = box.dashed ? [Math.max(2, bw * 3), Math.max(2, bw * 2)] : undefined,
      { top: t, right: r, bottom: b, left: l } = box.sides;
    if (t && r && b && l) {
      target.drawRectangle({
        x: x0 + half,
        y: bottom + half,
        width: Math.max(0, w - bw),
        height: Math.max(0, h - bw),
        borderWidth: bw,
        borderColor: box.borderInk,
        ...(dash ? { borderDashArray: dash } : {}),
      });
      return;
    }
    const side = (sx: number, sy: number, ex: number, ey: number) =>
      target.drawLine({
        start: { x: sx, y: sy },
        end: { x: ex, y: ey },
        thickness: bw,
        color: box.borderInk,
        ...(dash ? { dashArray: dash } : {}),
      });
    if (t) side(x0, top - half, x1, top - half);
    if (b) side(x0, bottom + half, x1, bottom + half);
    if (l) side(x0 + half, bottom, x0 + half, top);
    if (r) side(x1 - half, bottom, x1 - half, top);
  };
  /** A frame starts (or, after a page break, continues) on the current page: its top padding opens below `y`. */
  const openPart = (open: OpenFrame) => {
    const part: FramePart = {
      top: y,
      layer: open.box.fill ? reserveLayer(page) : null,
      tracker: { low: Infinity },
    };
    open.part = part;
    lowTrackers.push(part.tracker);
    y -= open.box.inset.top;
  };
  /** The frame ends on the current page, under what it holds plus its bottom padding. Returns where its bottom edge is. */
  const closePart = (open: OpenFrame): number => {
    const part = open.part!;
    open.part = null;
    lowTrackers.splice(lowTrackers.indexOf(part.tracker), 1);
    const content = Number.isFinite(part.tracker.low) ? part.tracker.low : part.top - open.box.inset.top,
      bottom = Math.max(content - open.box.inset.bottom, open.outer.floor);
    paintFrame(page, part.layer, open.box, open.x0, open.x1, part.top, bottom);
    // The frame is one region of its block, padding included (the block's own regions merge with it).
    const was = current;
    current = open.source;
    touch(part.top, bottom, open.x0, open.x1);
    current = was;
    return bottom;
  };
  const newPage = () => {
    if (!frames.length) return newPageBase();
    // Every open frame ends its part on this page; the next page starts with the page's own column and the frames then
    // continue inside it (their top padding again, their fill and border on that page).
    const inner = { margin, rightEdge, available, floor, frameTop };
    for (let i = frames.length - 1; i >= 0; i--) closePart(frames[i]!);
    margin = pageMargin;
    rightEdge = pageRightEdge;
    available = pageAvailable;
    floor = pageFloor;
    frameTop = 0;
    frameInset = false;
    newPageBase();
    ({ margin, rightEdge, available, floor, frameTop } = inner);
    frameInset = true;
    for (const open of frames) openPart(open);
  };
  newPage();
  // Later pages have the compact header, so they hold more than the first; a block only errors if it fits on none.
  const capacity = () =>
    (classic
      ? classicAfterHeader
      : background
      ? headerOverBackground
        ? Math.max(bodyTop, height - top - titleBlockHeight())
        : bodyTop
      : Math.max(bodyTop, height - top - compactHeight())) - floor - frameTop;
  const ensure = (required: number, group = false) => {
    if (required > capacity())
      throw new DocumentEngineError(
        group ? "oversized-group" : "invalid-layout",
        group
          ? "A merged row group is taller than a printable page. Reduce row heights/text, split the merge or choose a larger page."
          : "A document block is taller than a printable page.",
      );
    if (y - required < floor) newPage();
  };
  /**
   * What a text block prints with: its typography (`PdfText.style`) over its own size, weight, ink and alignment. A block
   * without a style gets exactly the values it always printed with (size, 1.3 line height, 8 pt gap below).
   */
  const textTypo = (block: PdfText) => {
    const st = normalizeStyle(block.style);
    const size =
      st?.size ?? finite(block.size ?? 10 * scale, "font size", 6.5, 100);
    return {
      size,
      isBold: st?.bold ?? block.bold,
      look: st?.look,
      m: measureFor(st?.look),
      lineHeight: size * (st?.lineHeight ?? 1.3),
      customLeading: st?.lineHeight !== undefined,
      ink: st?.ink ?? inkOf(block.color),
      align: st?.align ?? block.align,
      gap: st?.after ?? 8,
      before: st?.before ?? 0,
    };
  };
  /** `wrapText`, also telling for each line whether justify may stretch it (the last line of a paragraph never is). */
  const wrapStretch = (
    value: string,
    lineWidth: number,
    size: number,
    m: Measure,
    isBold: boolean | undefined,
    breakLong: boolean,
  ) =>
    normalizeCanonical(value)
      .split("\n")
      .flatMap((paragraphText) => {
        const lines = wrapText(paragraphText, lineWidth, size, m, isBold, breakLong);
        return lines.map((line, i) => ({ line, stretch: i < lines.length - 1 }));
      });
  /** One justified line: every word placed on its own so the spaces carry the room left of the line's natural width. */
  const drawJustified = (
    line: string,
    x: number,
    lineWidth: number,
    baseline: number,
    t: ReturnType<typeof textTypo>,
  ) => {
    const words = line.split(" "),
      natural =
        words.reduce((sum, word) => sum + t.m(word, t.size, t.isBold), 0) +
        (words.length - 1) * t.m(" ", t.size, t.isBold),
      extra =
        words.length > 1 ? Math.max(0, lineWidth - natural) / (words.length - 1) : 0,
      // One rule under the whole line rather than a broken one under each word.
      wordLook = t.look ? { ...t.look, underline: false } : undefined;
    let cursor = x;
    words.forEach((word, i) => {
      if (word)
        draw(word, cursor, baseline, t.size, t.isBold ? "bold" : "regular", t.ink, false, wordLook);
      cursor += t.m(word, t.size, t.isBold) + (i < words.length - 1 ? t.m(" ", t.size, t.isBold) + extra : 0);
    });
    if (t.look?.underline && extra > 0) {
      const at = baseline - t.size * UNDERLINE_OFFSET;
      page.drawLine({
        start: { x, y: at },
        end: { x: x + lineWidth, y: at },
        thickness: Math.max(0.4, t.size * UNDERLINE_THICKNESS),
        color: t.ink,
      });
    }
  };
  const paragraph = (block: PdfText, followingHeight = 0) => {
    const t = textTypo(block),
      { size, lineHeight, m, gap } = t,
      wrapped =
        t.align === "justify"
          ? wrapStretch(text(block.text), available, size, m, t.isBold, true)
          : null,
      lines = wrapped
        ? wrapped.map((entry) => entry.line)
        : wrapText(text(block.text), available, size, m, t.isBold, true);
    if (block.keepTogether) ensure(lines.length * lineHeight + gap);
    else if (block.keepWithNext)
      ensure(
        Math.min(lines.length * lineHeight + gap + followingHeight, capacity()),
      );
    // Space above is dropped at the top of a page, like the space above a heading.
    if (t.before && y < bodyTop - 0.5) y -= t.before;
    for (const [at, line] of lines.entries()) {
      if (m(line, size, t.isBold) > available + 0.01)
        throw new DocumentEngineError(
          "invalid-layout",
          "A text word cannot fit on the page.",
        );
      ensure(lineHeight);
      touch(y, y - lineHeight);
      const lineWidth = m(line, size, t.isBold),
        x =
          t.align === "right"
            ? rightEdge - lineWidth
            : t.align === "center"
              ? mid(lineWidth)
              : margin;
      if (wrapped?.[at]?.stretch)
        drawJustified(line, margin, available, y - size, t);
      else
        draw(
          line,
          x,
          y - size,
          size,
          t.isBold ? "bold" : "regular",
          t.ink,
          false,
          t.look,
        );
      y -= lineHeight;
    }
    y -= gap;
  };
  /** Design size of a rich paragraph's text: its heading size, else the body size (both scaled by the base size). */
  const richSize = (block: PdfRichText) =>
    (block.heading && HEADING_SIZES[block.heading - 1]
      ? HEADING_SIZES[block.heading - 1]!
      : 10) * scale;
  /** A rich paragraph wrapped inside a container `containerWidth` wide: lines, size, list marker and indent. */
  const planRich = (
    block: PdfRichText,
    containerWidth: number,
    breakLong: boolean,
  ) => {
    if (
      block.heading !== undefined &&
      ![1, 2, 3, 4].includes(block.heading as number)
    )
      throw new DocumentEngineError("invalid-layout", "Invalid heading level.");
    const st = normalizeStyle(block.style);
    const size = st?.size ?? finite(richSize(block), "font size", 6.5, 100);
    // Family and letter spacing apply to every run; italic and underline are per piece (the runs carry them).
    const richLook: Look | undefined =
      st?.look && (st.look.family || st.look.spacing)
        ? {
            ...(st.look.family ? { family: st.look.family } : {}),
            ...(st.look.spacing ? { spacing: st.look.spacing } : {}),
          }
        : undefined;
    /** Width of a piece's text: the real italic face of a standard font is a different width from the upright one. */
    const pm = (value: string, isBold: boolean, italic?: boolean) =>
      richLook || (italic && docFamily !== "inter")
        ? measureWith(value, size, isBold, { ...richLook, italic: !!italic })
        : measure(value, size, isBold);
    const pieces: Piece[] = [];
    for (const run of block.runs) {
      // A line feed in a run is a tight line break (layoutRuns splits on it); the font never sees it.
      const value = run.text.split("\n").map((part) => text(part)).join("\n");
      if (value)
        pieces.push({
          text: value,
          bold: !!run.bold || (st?.bold ?? !!block.heading),
          italic: !!run.italic || !!st?.look?.italic,
          underline: !!run.underline || !!st?.look?.underline,
        });
    }
    // Nothing to print: an empty paragraph leaves no gap either.
    if (!pieces.some((piece) => piece.text.trim())) return null;
    const list = block.list;
    let marker = "",
      markerWidth = 0,
      indent = 0;
    if (list) {
      const level = Number.isFinite(list.level)
          ? Math.max(0, Math.floor(list.level))
          : 0,
        index = Number.isFinite(list.index)
          ? Math.max(1, Math.floor(list.index!))
          : 1;
      marker = text(list.type === "number" ? `${index}. ` : "• ");
      markerWidth = pm(marker, false);
      indent = Math.max(
        0,
        Math.min(level * LIST_INDENT, containerWidth - markerWidth - 40),
      );
    }
    const area = containerWidth - indent - markerWidth;
    const lines = layoutRuns(
      pieces,
      area,
      pm,
      breakLong,
    );
    return {
      size,
      lines,
      area,
      indent,
      markerWidth,
      /** The marker is printed on the first line of an item only (a continued paragraph is just indented). */
      marker: list && !list.continued ? marker : "",
      lineHeight: size * (st?.lineHeight ?? 1.3),
      align: st?.align ?? block.align ?? "left",
      heading: block.heading,
      /** Typography: ink and look of every piece, the width of a piece, and the space above (absent: the default). */
      ink: st?.ink,
      look: richLook,
      pm,
      before: st?.before,
    };
  };
  type RichPlan = NonNullable<ReturnType<typeof planRich>>;
  /** Space below a rich paragraph: tight under a heading, none between list paragraphs, else the usual 8 pt. */
  const richGapAfter = (block: PdfRichText, next: PdfBlock | undefined) => {
    const own = normalizeStyle(block.style)?.after;
    if (own !== undefined) return own;
    if (block.heading) return HEADING_SPACE_AFTER;
    const a = block.list,
      b = next?.type === "rich" ? next.list : undefined;
    // The next paragraph belongs to the same list when it continues the item, moves a level, or carries on the numbering
    // (a different kind of list, or numbering that restarts at 1, is a new list and gets the usual gap).
    const sameList =
      !!a &&
      !!b &&
      (!!b.continued ||
        b.level !== a.level ||
        (b.type === a.type && (b.type === "bullet" || (b.index ?? 1) > 1)));
    return sameList ? 0 : 8;
  };
  /**
   * Draws one wrapped line of a rich paragraph whose container spans [left, right]. The marker of a list item sits at
   * its indent; wrapped lines align with the text, not the marker (hanging indent). A left aligned first line prints
   * the marker and the text as one string when they share a style, so plain bullets draw exactly as "• text".
   */
  const drawRichLine = (
    plan: RichPlan,
    line: RichLine,
    index: number,
    left: number,
    right: number,
    baseline: number,
  ) => {
    const { size, align } = plan,
      markerX = left + plan.indent,
      textLeft = markerX + plan.markerWidth,
      withMarker = index === 0 && plan.marker !== "";
    let pieces = line.pieces,
      x: number;
    if (withMarker && align === "left") {
      const first = pieces[0];
      pieces =
        first && !first.bold && !first.italic && !first.underline
          ? [{ ...first, text: plan.marker + first.text }, ...pieces.slice(1)]
          : [
              { text: plan.marker, bold: false, italic: false, underline: false },
              ...pieces,
            ];
      x = markerX;
    } else {
      if (withMarker)
        draw(plan.marker, markerX, baseline, size, "regular", plan.ink ?? black, false, plan.look);
      x =
        align === "right"
          ? right - line.width
          : align === "center"
            ? (textLeft + right - line.width) / 2
            : textLeft;
    }
    const spaces = line.pieces.reduce(
      (sum, piece) => sum + (piece.text.match(/ /g)?.length ?? 0),
      0,
    );
    // Justified words are placed one by one, so the room left is measured the same way (no kerning across a space).
    const natural = line.pieces.reduce((sum, piece) => {
      const words = piece.text.split(" ");
      return (
        sum +
        words.reduce((w, word) => w + plan.pm(word, piece.bold, piece.italic), 0) +
        (words.length - 1) * plan.pm(" ", piece.bold, piece.italic)
      );
    }, 0);
    const extra =
      align === "justify" && line.stretch && spaces > 0
        ? Math.max(0, right - textLeft - natural) / spaces
        : 0;
    const underline = (from: number, to: number) =>
      page.drawLine({
        start: { x: from, y: baseline - size * UNDERLINE_OFFSET },
        end: { x: to, y: baseline - size * UNDERLINE_OFFSET },
        thickness: Math.max(0.4, size * UNDERLINE_THICKNESS),
        color: plan.ink ?? black,
      });
    for (const piece of pieces) {
      const style = piece.bold ? "bold" : "regular",
        start = x;
      if (extra > 0) {
        // Justified: every word is placed on its own so the spaces carry the extra width.
        const words = piece.text.split(" ");
        words.forEach((word, i) => {
          if (word)
            draw(word, x, baseline, size, style, plan.ink ?? black, piece.italic, plan.look);
          x += plan.pm(word, piece.bold, piece.italic);
          if (i < words.length - 1)
            x += plan.pm(" ", piece.bold, piece.italic) + extra;
        });
      } else {
        draw(piece.text, x, baseline, size, style, plan.ink ?? black, piece.italic, plan.look);
        x += plan.pm(piece.text, piece.bold, piece.italic);
      }
      if (piece.underline) underline(start, x);
    }
  };
  const richParagraph = (
    block: PdfRichText,
    next: PdfBlock | undefined,
    followingHeight = 0,
  ) => {
    const plan = planRich(block, available, true);
    if (!plan) return;
    const { lines, size, lineHeight } = plan,
      gap = richGapAfter(block, next),
      before = plan.before ?? (plan.heading ? HEADING_SPACE_BEFORE : 0);
    if (block.keepWithNext)
      ensure(
        Math.min(
          before + lines.length * lineHeight + gap + followingHeight,
          capacity(),
        ),
      );
    // Space above a heading is dropped at the top of a page.
    if (before && y < bodyTop - 0.5) y -= before;
    lines.forEach((line, i) => {
      if (line.width > plan.area + 0.01)
        throw new DocumentEngineError(
          "invalid-layout",
          "A text word cannot fit on the page.",
        );
      ensure(lineHeight);
      touch(y, y - lineHeight);
      drawRichLine(plan, line, i, margin, rightEdge, y - size);
      y -= lineHeight;
    });
    y -= gap;
  };
  /**
   * `reserveAfter` is the height the blocks right after the table (the money summary) need on its last page: the last
   * row group moves to the next page with them rather than leaving them alone there.
   */
  const renderTable = (
    printed: CustomTable,
    currency: string,
    columnAlign: PdfTable["columnAlign"] = undefined,
    reserveAfter = 0,
    /** True for every table block but the last: it then ends with its own Subtotal row when the style asks for one. */
    notLastTable = false,
    /** Typography of the heading row and of the body cells (`PdfTable.headerStyle` / `bodyStyle`). */
    headerStyle?: PdfTextStyle,
    bodyStyle?: PdfTextStyle,
    /** Where the table sits: the page margin and the text width, or a `columns` cell's left edge and width. */
    colX = margin,
    colWidth = available,
    /** `PdfTable.cellStyles` / `columnStyles` / `rowStyles`: the formatting of body cells (absent: none). */
    cellFormat?: Pick<PdfTable, "cellStyles" | "columnStyles" | "rowStyles">,
  ) => {
    const hs = normalizeStyle(headerStyle),
      bs = normalizeStyle(bodyStyle),
      bm = measureFor(bs?.look),
      headerMeasure = measureFor(hs?.look),
      // A heading that is not bold is measured and wrapped as the plain face it prints in.
      hm: Measure =
        hs?.bold === false
          ? (value, size) => headerMeasure(value, size, false)
          : headerMeasure,
      lookOf = cellFormat ? cellLookResolver(cellFormat) : null,
      // An italic cell is measured in its own italic face (a standard family's differs from its upright one).
      italicMeasure = measureFor({ ...bs?.look, italic: true });
    // A pasted heading row whose calculated amount cell stayed empty prints as the heading row it is, not with a 0.00.
    const normalized = normalizeBannerRows(printed);
    // The body size is the table's own font size (the layout still shrinks it to fit the page, down to 6.5 pt).
    const source =
      bs?.size !== undefined
        ? { ...normalized, fontSize: Math.max(6.5, bs.size) }
        : normalized;
    const subtotal =
      notLastTable && spec.tableStyle?.showSubtotals === true
        ? withSubtotalRow(source, currency, spec.tableStyle.subtotalLabel)
        : null;
    const table = subtotal ? subtotal.table : source;
    const layout = resolveTableLayout(
        subtotal ? subtotal.layoutTable : table,
        colWidth,
        bm,
        scale,
        hs
          ? { measure: hm, ...(hs.size !== undefined ? { size: hs.size } : {}) }
          : undefined,
      ),
      { widths, fontSize, hPadding, headerFontSize } = layout;
    // Density changes the row padding only; the heading keeps the table's own padding.
    const headerPadding = layout.vPadding,
      vPadding =
        layout.vPadding * densityFactor[spec.tableStyle?.density ?? "standard"];
    const grid = spec.tableStyle?.grid ?? "bordered";
    // The classic grid frames every cell with a 0.8 pt black line; the bordered grid with 0.5 pt grey.
    const framed = grid === "bordered" || grid === "classic",
      frameWidth = grid === "classic" ? 0.8 : 0.5,
      // `gridColor` (a #RRGGBB hex) tints the classic grid; anything else keeps it black.
      frameColor =
        grid === "classic"
          ? /^#[0-9a-f]{6}$/i.test(spec.tableStyle?.gridColor ?? "")
            ? brandColor(spec.tableStyle?.gridColor)
            : black
          : border;
    const bannerRows = spec.tableStyle?.bannerRows === true,
      bannerFill = bannerFills[spec.tableStyle?.bannerFill ?? "grey100"];
    const headerFill =
      spec.tableStyle?.header === "solid"
        ? color
        : spec.tableStyle?.header === "charcoal"
          ? charcoal
          : spec.tableStyle?.header === "subtle"
            ? tint
            : spec.tableStyle?.header === "black"
              ? black
              : white;
    const headerInk = readableInk(headerFill);
    const prefix = (items: number[], end: number) =>
        items.slice(0, end).reduce((a, b) => a + b, 0),
      lineHeight = fontSize * (bs?.lineHeight ?? 1.2),
      headerLeading = headerFontSize * (hs?.lineHeight ?? 1.2);
    const cells = mergedCells(table),
      heights = table.rows.map((_, i) =>
        table.rowHeights?.length === table.rows.length &&
        Number.isFinite(table.rowHeights[i]) &&
        table.rowHeights[i]! > 0
          ? table.rowHeights[i]!
          : lineHeight + 2 * vPadding,
      );
    const prepared = cells
      .map((cell) => {
        let value = cell.text;
        // A section banner (a row whose first cell spans the table) and the Subtotal row print bold.
        const isSubtotalCell = subtotal !== null && cell.row === subtotal.index,
          isBanner =
            bannerRows &&
            !isSubtotalCell &&
            cell.column === 0 &&
            cell.rowSpan === 1 &&
            table.headers.length > 1 &&
            cell.columnSpan === table.headers.length,
          // The cell's own formatting (the Subtotal row keeps its own look); none when the table carries no cell styles.
          look = isSubtotalCell ? undefined : lookOf?.(cell.row, cell.column),
          cellBold = isBanner || isSubtotalCell || (look?.bold ?? !!bs?.bold),
          cm = look?.italic ? italicMeasure : bm;
        if (
          !isSubtotalCell &&
          hasAutoAmount(table) &&
          cell.column === table.amountColumnIndex &&
          cell.columnSpan === 1 &&
          cell.rowSpan === 1
        )
          value = decimalMoney(
            toMinor(
              computedAmountForRow(table, cell.row),
              exponentForCurrency(currency),
            ),
            exponentForCurrency(currency),
          );
        const cellWidth = widths
            .slice(cell.column, cell.column + cell.columnSpan)
            .reduce((a, b) => a + b, 0),
          lines = wrapText(
            text(value),
            cellWidth - 2 * hPadding,
            fontSize,
            cm,
            cellBold,
            true,
          );
        if (
          lines.some(
            (line) =>
              cm(line, fontSize, cellBold) >
              cellWidth - 2 * hPadding + 0.01,
          )
        )
          throw new DocumentEngineError(
            "invalid-layout",
            "A table word cannot fit at the minimum font size. Widen the column or use landscape.",
          );
        return {
          ...cell,
          cellWidth,
          lines,
          isBanner,
          isSubtotalCell,
          bold: cellBold,
          look,
          cm,
          required: lines.length * lineHeight + 2 * vPadding,
        };
      })
      .sort((a, b) => a.rowSpan - b.rowSpan);
    for (const cell of prepared) {
      const existing = heights
          .slice(cell.row, cell.row + cell.rowSpan)
          .reduce((a, b) => a + b, 0),
        extra = Math.max(0, cell.required - existing) / cell.rowSpan;
      for (let r = cell.row; r < cell.row + cell.rowSpan; r++)
        heights[r] = heights[r]! + extra;
    }
    const headerHeight = table.hideHeaders
      ? 0
      : Math.max(...layout.headerLines.map((lines) => lines.length)) *
          headerLeading +
        2 * headerPadding;
    const tableWidth = widths.reduce((a, b) => a + b, 0);
    const groups = mergedRowGroups(table.rows.length, cells);
    // The Subtotal row never stands alone on a page: it prints with the row group above it.
    if (subtotal && groups.length > 1) {
      const last = groups.pop()!;
      groups[groups.length - 1] = [groups[groups.length - 1]![0], last[1]];
    }
    const groupHeightOf = ([start, end]: [number, number]) =>
      heights.slice(start, end + 1).reduce((a, b) => a + b, 0);
    // A banner row (a group of one banner cell) stays with the row group that follows it.
    const isBannerGroup = ([start, end]: [number, number]) =>
      bannerRows &&
      start === end &&
      table.headers.length > 1 &&
      cells.some(
        (c) =>
          c.row === start &&
          c.column === 0 &&
          c.rowSpan === 1 &&
          c.columnSpan === table.headers.length &&
          !(subtotal && c.row === subtotal.index),
      );
    /** Height a group needs to start on a page: a banner brings the group after it. */
    const startHeightOf = (at: number) => {
      const group = groups[at]!;
      return (
        groupHeightOf(group) +
        (isBannerGroup(group) && groups[at + 1]
          ? groupHeightOf(groups[at + 1]!)
          : 0)
      );
    };
    const header = () => {
      if (table.hideHeaders) return;
      ensure(headerHeight);
      touch(y, y - headerHeight, colX, colX + tableWidth);
      for (let c = 0; c < widths.length; c++) {
        const x = colX + prefix(widths, c),
          w = widths[c]!;
        page.drawRectangle({
          x,
          y: y - headerHeight,
          width: w,
          height: headerHeight,
          // Only the bordered grid frames every heading cell; the others keep the fill and a rule under it.
          ...(framed
            ? { borderWidth: frameWidth, borderColor: frameColor }
            : {}),
          color: headerFill,
        });
        if (grid === "horizontal")
          page.drawLine({
            start: { x, y: y - headerHeight },
            end: { x: x + w, y: y - headerHeight },
            thickness: 0.5,
            color: border,
          });
        layout.headerLines[c]!.forEach((line, i) => {
          const lineWidth = hm(line, headerFontSize, true);
          draw(
            line,
            hs?.align === "left"
              ? x + hPadding
              : hs?.align === "right"
                ? x + w - hPadding - lineWidth
                : x + (w - lineWidth) / 2,
            y - headerPadding - headerFontSize - i * headerLeading,
            headerFontSize,
            hs?.bold === false ? "regular" : "bold",
            hs?.ink ?? headerInk,
            false,
            hs?.look,
          );
        });
      }
      y -= headerHeight;
    };
    // The label and the heading never end a page on their own: they start on the page where the first row group fits.
    const leadRoom = Math.min(
      headerHeight + (groups.length ? startHeightOf(0) : 0),
      capacity(),
    );
    // The label above the grid belongs to its row in the layout report, not to the table's own frame.
    blockOn = false;
    if (table.label?.trim())
      paragraph(
        {
          type: "text",
          text: table.label.trim(),
          bold: true,
          keepWithNext: true,
        },
        leadRoom,
      );
    blockOn = true;
    ensure(leadRoom);
    header();
    // Row groups drawn under the current heading; the last group only moves for the totals when it is not alone.
    let groupsOnPage = 0;
    for (const [groupIndex, [start, end]] of groups.entries()) {
      const groupHeight = groupHeightOf([start, end]);
      if (groupHeight + headerHeight > capacity())
        throw new DocumentEngineError(
          "oversized-group",
          "A merged row group is taller than a printable page. Reduce row heights/text, split the merge or choose a larger page.",
        );
      const withNext = startHeightOf(groupIndex);
      if (
        y - groupHeight < floor ||
        (withNext > groupHeight &&
          groupsOnPage > 0 &&
          y - withNext < floor &&
          headerHeight + withNext <= capacity()) ||
        (end === table.rows.length - 1 &&
          reserveAfter > 0 &&
          groupsOnPage > 0 &&
          y - groupHeight - reserveAfter < floor &&
          headerHeight + groupHeight + reserveAfter <= capacity())
      ) {
        newPage();
        header();
        groupsOnPage = 0;
      }
      groupsOnPage++;
      touch(y, y - groupHeight, colX, colX + tableWidth);
      if (current?.sourceId) {
        let rowTop = y;
        for (let r = start; r <= end; r++) {
          tableRowRegions.push(
            region(
              "table_row",
              current.sourceId,
              pages.length - 1,
              {
                x0: colX,
                x1: colX + tableWidth,
                top: rowTop,
                bottom: rowTop - heights[r]!,
              },
              {
                rowIndex: r,
                ...(current.rowId ? { rowId: current.rowId } : {}),
              },
            ),
          );
          rowTop -= heights[r]!;
        }
      }
      for (const cell of prepared.filter(
        (c) => c.row >= start && c.row <= end,
      )) {
        const x = colX + prefix(widths, cell.column),
          cellTop = y - prefix(heights.slice(start), cell.row - start),
          cellHeight = heights
            .slice(cell.row, cell.row + cell.rowSpan)
            .reduce((a, b) => a + b, 0),
          merged = cell.columnSpan > 1 || cell.rowSpan > 1;
        if (framed)
          page.drawRectangle({
            x,
            y: cellTop - cellHeight,
            width: cell.cellWidth,
            height: cellHeight,
            borderWidth: frameWidth,
            borderColor: frameColor,
            // A section banner is filled grey; every other body cell stays unfilled unless a cell style fills it.
            ...(cell.look?.fill
              ? { color: cell.look.fill }
              : cell.isBanner
                ? { color: bannerFill }
                : {}),
          });
        else {
          if (cell.isBanner || cell.look?.fill)
            page.drawRectangle({
              x,
              y: cellTop - cellHeight,
              width: cell.cellWidth,
              height: cellHeight,
              color: cell.look?.fill ?? bannerFill,
            });
          if (grid === "horizontal")
            page.drawLine({
              start: { x, y: cellTop - cellHeight },
              end: { x: x + cell.cellWidth, y: cellTop - cellHeight },
              thickness: 0.5,
              color: border,
            });
        }
        // Banner and Subtotal cells keep their own alignment instead of centring across the merge.
        // A cell style's alignment wins over centring across a merge.
        const centered =
            merged &&
            table.centerMergedCells &&
            !cell.isBanner &&
            !cell.isSubtotalCell &&
            !cell.look?.align,
          textHeight = cell.lines.length * lineHeight,
          contentTop =
            cell.look?.valign === "top"
              ? cellTop - vPadding
              : cell.look?.valign === "bottom"
                ? cellTop - cellHeight + vPadding + textHeight
                : cell.look?.valign === "middle" ||
                    centered ||
                    cell.rowSpan === 1
                  ? cellTop - (cellHeight - textHeight) / 2
                  : cellTop - vPadding;
        const header = table.headers[cell.column]!.trim().toLowerCase();
        const alignment =
          cell.look?.align ??
          (cell.isBanner
            ? "left"
            : cell.isSubtotalCell
              ? "right"
              : (columnAlign?.[cell.column] ??
                (bs?.align && bs.align !== "justify" ? bs.align : undefined) ??
                (cell.column === table.amountColumnIndex
                  ? "right"
                  : /desc|scope|activity|details|job/.test(header) ||
                      cell.column === 0
                    ? "left"
                    : "center")));
        const bold = cell.bold;
        cell.lines.forEach((line, i) => {
          const w = cell.cm(line, fontSize, bold),
            tx = centered
              ? x + (cell.cellWidth - w) / 2
              : alignment === "right"
                ? x + cell.cellWidth - hPadding - w
                : alignment === "center"
                  ? x + (cell.cellWidth - w) / 2
                  : x + hPadding;
          draw(
            line,
            tx,
            contentTop - fontSize - i * lineHeight,
            fontSize,
            bold ? "bold" : "regular",
            cell.look?.ink ?? bs?.ink ?? black,
            !!cell.look?.italic,
            bs?.look,
          );
        });
      }
      y -= groupHeight;
    }
    y -= 12;
  };
  /** Least space the block after a heading needs on the same page: its first line, a summary row or a table's start. */
  const leadHeight = (next?: PdfBlock) =>
    !next || next.type === "page-break"
      ? 0
      : next.type === "text"
        ? (normalizeStyle(next.style)?.size ?? next.size ?? 10 * scale) * 1.3
        : next.type === "rich"
          ? richSize(next) * 1.3
          : next.type === "bullets"
            ? (normalizeStyle(next.style)?.size ?? next.size ?? 10 * scale) * 1.3
            : next.type === "box"
              ? Math.min(planBox(next)?.whole ?? 0, capacity())
              : next.type === "money"
          ? 32
          : 60;
  /** Space a money summary row takes below its top (the box is 24 high, 8 below it). */
  const moneyRowHeight = 32;
  /** The ruled summary: a plain line is 18 pt (3 pt padding round a 10 pt line); the final line adds its rules and a 6 pt gap. */
  const RULED_WIDTH = 240,
    RULED_GAP = 8;
  /**
   * What a money line's typography (`PdfMoney.style`) changes: the size of a plain and of the final line (the final one is
   * 10% larger, as 11 is to 10), the weight, ink and look, and how much the fixed box grows with a larger size.
   */
  const moneyTypo = (block: PdfMoney) => {
    const st = normalizeStyle(block.style);
    return {
      st,
      look: st?.look,
      m: measureFor(st?.look),
      ink: st?.ink,
      size: (final: boolean) =>
        st?.size !== undefined
          ? final
            ? st.size * 1.1
            : st.size
          : (final ? 11 : 10) * scale,
      grow:
        st?.size !== undefined ? Math.max(1, st.size / (10 * scale)) : 1,
      bold: (usual: boolean) => st?.bold ?? usual,
    };
  };
  /**
   * A ruled line's label wrapped to the room left of its amount: a long label (a retention line with its release date)
   * runs onto a second line, as the Flutter summary does, instead of overflowing the 240 pt box.
   */
  const ruledLabelLines = (block: PdfMoney, regionWidth: number) => {
    const final = block.ruled === "final",
      mt = moneyTypo(block),
      size = mt.size(final),
      weight = mt.bold(final),
      amount = text(
        formatMoney(block.minor, block.currency, "en-US").replaceAll(" ", " "),
      ),
      boxWidth = Math.min(RULED_WIDTH, regionWidth),
      room = boxWidth - RULED_GAP - mt.m(amount, size, weight);
    return {
      final,
      size,
      amount,
      boxWidth,
      room,
      lines:
        room > 0
          ? wrapText(text(block.label), room, size, mt.m, weight)
          : [text(block.label)],
    };
  };
  /** Space one money line takes below its top: the bold 32 pt row, or a (tighter) line of the ruled summary. */
  const moneyHeight = (block: PdfMoney, regionWidth = available) =>
    block.ruled
      ? (block.ruled === "final"
          ? 14 + moneyTypo(block).size(true) * 1.2 + 6
          : moneyTypo(block).size(false) * 1.2 + 6) +
        (moneyTypo(block).st?.size !== undefined
          ? (ruledLabelLines(block, regionWidth).lines.length - 1) *
            moneyTypo(block).size(block.ruled === "final") *
            1.2
          : (ruledLabelLines(block, regionWidth).lines.length - 1) *
            (block.ruled === "final" ? 11 : 10) *
            scale *
            1.2)
      : moneyRowHeight * moneyTypo(block).grow;
  /** Height of a run of money lines (a lone line is allowed 30 pt, as it always was). */
  const moneyRunHeight = (from: number, run: number) =>
    run > 1
      ? (list.slice(from, from + run) as PdfMoney[]).reduce(
          (sum, block) => sum + moneyHeight(block),
          0,
        )
      : 30;
  /**
   * One line of the ruled summary at `y`: a 240 pt box at the right edge of the region. Plain lines are 10 pt grey (label
   * left, amount right); the final line is 11 pt bold in black between two 1 pt black rules. No brand colour.
   */
  const drawRuledMoney = (
    block: PdfMoney,
    value: string,
    x0: number,
    regionWidth: number,
  ) => {
    const final = block.ruled === "final",
      mt = moneyTypo(block),
      size = mt.size(final),
      weight = mt.bold(final),
      rendered = text(value),
      boxWidth = Math.min(RULED_WIDTH, regionWidth),
      rowX = x0 + regionWidth - boxWidth,
      { lines: labelLines, room } = ruledLabelLines(block, regionWidth);
    if (
      room <= 0 ||
      labelLines.some((line) => mt.m(line, size, weight) > room + 0.01)
    )
      throw new DocumentEngineError(
        "invalid-layout",
        "Money summary does not fit its available width. Shorten the label or use a wider unboxed summary.",
      );
    const ink = mt.ink ?? (final ? black : grey800),
      fontStyle = weight ? "bold" : "regular",
      lineHeight = size * 1.2,
      extra = (labelLines.length - 1) * lineHeight,
      amountX = rowX + boxWidth - mt.m(rendered, size, weight);
    if (final) {
      const rule = (at: number) =>
        page.drawLine({
          start: { x: rowX, y: at },
          end: { x: rowX + boxWidth, y: at },
          thickness: 1,
          color: black,
        });
      rule(y - 4.5);
      const baseline = y - 9 - size,
        bottom = y - 9 - size * 1.2 - 4.5 - extra;
      labelLines.forEach((line, i) =>
        draw(line, rowX, baseline - i * lineHeight, size, fontStyle, ink, false, mt.look),
      );
      draw(rendered, amountX, baseline, size, fontStyle, ink, false, mt.look);
      rule(bottom);
      touch(y, bottom - 0.5, rowX, rowX + boxWidth);
      return;
    }
    touch(y, y - (size * 1.2 + 6 + extra), rowX, rowX + boxWidth);
    const baseline = y - 3 - size;
    labelLines.forEach((line, i) =>
      draw(line, rowX, baseline - i * lineHeight, size, fontStyle, ink, false, mt.look),
    );
    draw(rendered, amountX, baseline, size, fontStyle, ink, false, mt.look);
  };
  /** Draws one money row at `y` inside the horizontal region [x0, x0 + regionWidth]; the caller has made room. */
  const drawMoney = (block: PdfMoney, x0: number, regionWidth: number) => {
    safeMinor(block.minor);
    const value = formatMoney(block.minor, block.currency, "en-US").replaceAll(
      " ",
      " ",
    );
    if (block.ruled) {
      drawRuledMoney(block, value, x0, regionWidth);
      return;
    }
    const mt = moneyTypo(block),
      size = mt.size(false),
      weight = mt.bold(true),
      fontStyle = weight ? "bold" : "regular",
      boxHeight = 24 * mt.grow,
      label = text(block.label),
      rendered = text(value),
      rowWidth = block.boxed ? Math.min(280, regionWidth) : regionWidth,
      padding = block.boxed ? 6 : 0,
      gap = 8,
      labelWidth = mt.m(label, size, weight),
      amountWidth = mt.m(rendered, size, weight),
      rowX = x0 + regionWidth - rowWidth;
    if (labelWidth + gap + amountWidth > rowWidth - 2 * padding)
      throw new DocumentEngineError(
        "invalid-layout",
        "Money summary does not fit its available width. Shorten the label or use a wider unboxed summary.",
      );
    touch(y, y - boxHeight, rowX, rowX + rowWidth);
    if (block.boxed)
      page.drawRectangle({
        x: rowX,
        y: y - boxHeight,
        width: rowWidth,
        height: boxHeight,
        borderWidth: 1,
        borderColor: color,
      });
    draw(label, rowX + padding, y - 16 * mt.grow, size, fontStyle, mt.ink ?? black, false, mt.look);
    draw(
      rendered,
      rowX + rowWidth - padding - amountWidth,
      y - 16 * mt.grow,
      size,
      fontStyle,
      mt.ink ?? black,
      false,
      mt.look,
    );
  };
  /** The lines a text block takes inside `cellWidth`, and its height (same spacing as a paragraph). */
  const cellText = (block: PdfText, cellWidth: number) => {
    const t = textTypo(block),
      { size, m } = t,
      wrapped =
        t.align === "justify"
          ? wrapStretch(text(block.text), cellWidth, size, m, t.isBold, false)
          : null,
      lines = wrapped
        ? wrapped.map((entry) => entry.line)
        : wrapText(text(block.text), cellWidth, size, m, t.isBold);
    for (const line of lines)
      if (m(line, size, t.isBold) > cellWidth + 0.01)
        throw new DocumentEngineError(
          "invalid-layout",
          "A text word cannot fit its column.",
        );
    // Space above a block is not applied inside side-by-side cells (the cells share one top edge).
    return {
      ...t,
      lines,
      wrapped,
      height:
        (t.customLeading ? lines.length * t.lineHeight : lines.length * size * 1.3) +
        t.gap,
    };
  };
  /** A rich paragraph inside a side-by-side cell; a word wider than the column throws so the cells stack instead. */
  const richCell = (block: PdfRichText, cellWidth: number) => {
    const plan = planRich(block, cellWidth, false);
    if (plan)
      for (const line of plan.lines)
        if (line.width > plan.area + 0.01)
          throw new DocumentEngineError(
            "invalid-layout",
            "A text word cannot fit its column.",
          );
    return plan;
  };
  const measureTableCellHeight = (
    block: Extract<PdfBlock, { type: "table" }>,
    cellWidth: number,
  ): number => {
    const hs = normalizeStyle(block.headerStyle),
      bs = normalizeStyle(block.bodyStyle),
      bm = measureFor(bs?.look),
      headerMeasure = measureFor(hs?.look),
      hm: Measure =
        hs?.bold === false
          ? (value, size) => headerMeasure(value, size, false)
          : headerMeasure;
    const sized =
      bs?.size !== undefined
        ? { ...block.table, fontSize: Math.max(6.5, bs.size) }
        : block.table;
    const layout = resolveTableLayout(
      sized,
      cellWidth,
      bm,
      scale,
      hs
        ? { measure: hm, ...(hs.size !== undefined ? { size: hs.size } : {}) }
        : undefined,
    );
    const { widths, fontSize, hPadding } = layout;
    const headerPadding = layout.vPadding;
    const vPadding =
      layout.vPadding * densityFactor[spec.tableStyle?.density ?? "standard"];
    const lineHeight = fontSize * 1.2;
    const cells = mergedCells(block.table),
      lookOf = cellLookResolver(block);
    const heights = block.table.rows.map((_, i) =>
      block.table.rowHeights?.length === block.table.rows.length &&
      Number.isFinite(block.table.rowHeights[i]) &&
      block.table.rowHeights[i]! > 0
        ? block.table.rowHeights[i]!
        : lineHeight + 2 * vPadding,
    );
    for (const cell of cells) {
      const cellW = widths
        .slice(cell.column, cell.column + cell.columnSpan)
        .reduce((a, b) => a + b, 0);
      // A cell formatted bold or italic is measured as it prints.
      const look = lookOf?.(cell.row, cell.column),
        cm = look?.italic ? measureFor({ ...bs?.look, italic: true }) : bm,
        cellBold = look?.bold === true;
      const lines = wrapText(
        text(cell.text),
        cellW - 2 * hPadding,
        fontSize,
        cm,
        cellBold,
        true,
      );
      if (
        lines.some(
          (line) => cm(line, fontSize, cellBold) > cellW - 2 * hPadding + 0.01,
        )
      ) {
        throw new DocumentEngineError(
          "invalid-layout",
          "A table word cannot fit at the minimum font size. Widen the column or use landscape.",
        );
      }
      const required = lines.length * lineHeight + 2 * vPadding;
      const existing = heights
        .slice(cell.row, cell.row + cell.rowSpan)
        .reduce((a, b) => a + b, 0);
      const extra = Math.max(0, required - existing) / cell.rowSpan;
      for (let r = cell.row; r < cell.row + cell.rowSpan; r++)
        heights[r] = heights[r]! + extra;
    }
    const headerHeight = block.table.hideHeaders
      ? 0
      : Math.max(...layout.headerLines.map((lines) => lines.length)) *
          lineHeight +
        2 * headerPadding;
    return headerHeight + heights.reduce((a, b) => a + b, 0) + 8;
  };
  const measureImageCellHeight = (
    block: Extract<PdfBlock, { type: "image" }>,
    cellWidth: number,
  ): number => {
    const picture = pictures[block.source];
    if (!picture) return 0;
    const box = {
      small: { w: 60, h: 30 },
      medium: { w: 110, h: 55 },
      large: { w: 180, h: 90 },
    }[block.size ?? "medium"];
    const dims = picture.scaleToFit(Math.min(box.w, cellWidth), box.h);
    return dims.height + 8;
  };
  /** The horizontal room a box keeps for its border and padding in a column `width` wide, never leaving less than 24 pt of text. */
  const fitInsets = (box: NormBox, width: number) => {
    const sum = box.inset.left + box.inset.right,
      k = sum > Math.max(0, width - 24) && sum > 0 ? Math.max(0, width - 24) / sum : 1;
    return { left: box.inset.left * k, right: box.inset.right * k };
  };
  const cellBlockHeight = (
    b: PdfCellBlock,
    next: PdfCellBlock | undefined,
    cellWidth: number,
  ): number => {
    if (b.type === "frame") {
      // A box in a cell: its children measured in the narrower column, plus the padding, border and margins.
      const box = normalizeBoxStyle(b.style),
        fit = box ? fitInsets(box, cellWidth) : null,
        content = b.blocks.reduce(
          (sum, child, at) =>
            sum +
            cellBlockHeight(child, b.blocks[at + 1], cellWidth - (fit ? fit.left + fit.right : 0)),
          0,
        );
      return box ? box.before + box.inset.top + content + box.inset.bottom + box.after : content;
    }
    if (b.type === "money") return moneyHeight(b, cellWidth);
    if (b.type === "text") return cellText(b, cellWidth).height;
    if (b.type === "table") return measureTableCellHeight(b, cellWidth);
    if (b.type === "image") return measureImageCellHeight(b, cellWidth);
    const plan = richCell(b, cellWidth);
    return plan
      ? plan.lines.length * plan.lineHeight + richGapAfter(b, next)
      : 0;
  };
  const renderColumns = (block: Extract<PdfBlock, { type: "columns" }>) => {
    const cells = block.cells.filter((c) => c.blocks.length > 0);
    if (cells.length === 0) return;
    /** A cell block reports under its own ids, falling back to the ids of the columns block that holds it. */
    const sourceOfCell = (inner: PdfCellBlock): Source => {
      const sourceId = inner.sourceId ?? block.sourceId,
        rowId = inner.rowId ?? block.rowId;
      return {
        ...(sourceId ? { sourceId } : {}),
        ...(rowId ? { rowId } : {}),
      };
    };
    const gutter = 12,
      usable = available - gutter * (cells.length - 1),
      total = cells.reduce((a, c) => a + Math.max(1, c.widthPct), 0),
      widths = cells.map((c) => (Math.max(1, c.widthPct) / total) * usable);
    let measured: { widths: number[]; heights: number[] } | null = null;
    try {
      const heights = cells.map((cell, i) =>
        cell.blocks.reduce(
          (sum, b, at) =>
            sum + cellBlockHeight(b, cell.blocks[at + 1], widths[i]!),
          0,
        ),
      );
      measured = { widths, heights };
    } catch (error) {
      // A word wider than its column: print the cells one under the other, where the full width is available.
      if (!(error instanceof DocumentEngineError)) throw error;
    }
    const tallest = measured ? Math.max(...measured.heights) : Infinity;
    if (!measured || tallest > capacity()) {
      for (const cell of cells)
        for (const [at, inner] of cell.blocks.entries()) {
          beginSource(sourceOfCell(inner));
          if (inner.type === "text") paragraph(inner);
          else if (inner.type === "rich")
            richParagraph(inner, cell.blocks[at + 1]);
          else if (inner.type === "table")
            renderTable(
              inner.table,
              inner.currency,
              inner.columnAlign,
              0,
              false,
              inner.headerStyle,
              inner.bodyStyle,
              undefined,
              undefined,
              inner,
            );
          else if (inner.type === "image") renderImage(inner);
          else if (inner.type === "frame") renderFrame(inner);
          else {
            ensure(30);
            drawMoney(inner, margin, available);
            y -= moneyHeight(inner);
          }
        }
      return;
    }
    ensure(tallest);
    const top = y;
    let x = margin;
    /** A box inside a cell: fill under, border around, its children inside the padding. Returns where the cell goes on. */
    const drawCellFrame = (frame: PdfCellFrame, fx: number, fw: number, from: number): number => {
      const box = normalizeBoxStyle(frame.style);
      if (!box) return drawCellBlocks(frame, fx, fw, from);
      const fit = fitInsets(box, fw),
        frameTop = from - box.before,
        layer = box.fill ? reserveLayer(page) : null,
        tracker = { low: Infinity };
      lowTrackers.push(tracker);
      const end = drawCellBlocks(
        frame,
        fx + fit.left,
        fw - fit.left - fit.right,
        frameTop - box.inset.top,
      );
      lowTrackers.splice(lowTrackers.indexOf(tracker), 1);
      const content = Number.isFinite(tracker.low) ? tracker.low : frameTop - box.inset.top,
        bottom = content - box.inset.bottom;
      paintFrame(page, layer, box, fx, fx + fw, frameTop, bottom);
      beginSource(sourceOfCell(frame));
      touch(frameTop, bottom, fx, fx + fw);
      return end - box.inset.bottom - box.after;
    };
    /** The blocks of one cell from `from` down in the column `x`, `w` wide; returns where they end. */
    const drawCellBlocks = (cell: { blocks: PdfCellBlock[] }, x: number, w: number, from: number): number => {
      let cy = from;
      for (const [at, inner] of cell.blocks.entries()) {
        beginSource(sourceOfCell(inner));
        if (inner.type === "frame") {
          cy = drawCellFrame(inner, x, w, cy);
          continue;
        }
        if (inner.type === "money") {
          y = cy;
          drawMoney(inner, x, w);
          cy -= moneyHeight(inner, w);
          continue;
        }
        if (inner.type === "table") {
          y = cy;
          renderTable(
            inner.table,
            inner.currency,
            inner.columnAlign,
            0,
            false,
            inner.headerStyle,
            inner.bodyStyle,
            x,
            w,
            inner,
          );
          cy = y;
          continue;
        }
        if (inner.type === "image") {
          y = cy;
          renderImage(inner, x, w);
          cy = y;
          continue;
        }
        if (inner.type === "rich") {
          const plan = richCell(inner, w);
          if (!plan) continue;
          plan.lines.forEach((line, i) => {
            touch(cy, cy - plan.lineHeight, x, x + w);
            drawRichLine(plan, line, i, x, x + w, cy - plan.size);
            cy -= plan.lineHeight;
          });
          cy -= richGapAfter(inner, cell.blocks[at + 1]);
          continue;
        }
        const cellT = cellText(inner, w),
          { size, lines } = cellT;
        for (const [li, line] of lines.entries()) {
          const lineWidth = cellT.m(line, size, cellT.isBold),
            lx =
              cellT.align === "right"
                ? x + w - lineWidth
                : cellT.align === "center"
                  ? x + (w - lineWidth) / 2
                  : x;
          touch(cy, cy - cellT.lineHeight, x, x + w);
          if (cellT.wrapped?.[li]?.stretch)
            drawJustified(line, x, w, cy - size, cellT);
          else
            draw(
              line,
              lx,
              cy - size,
              size,
              cellT.isBold ? "bold" : "regular",
              cellT.ink,
              false,
              cellT.look,
            );
          cy -= cellT.lineHeight;
        }
        cy -= cellT.gap;
      }
      return cy;
    };
    cells.forEach((cell, i) => {
      const w = measured!.widths[i]!;
      drawCellBlocks(cell, x, w, top);
      x += w + gutter;
    });
    y = top - tallest;
  };
  const renderImage = (
    block: Extract<PdfBlock, { type: "image" }>,
    colX = margin,
    colWidth = available,
  ) => {
    const picture = pictures[block.source];
    if (!picture) return;
    const box = {
      small: { w: 60, h: 30 },
      medium: { w: 110, h: 55 },
      large: { w: 180, h: 90 },
    }[block.size ?? "medium"];
    const room = Math.max(10, capacity() - 8);
    const dims = picture.scaleToFit(
      Math.min(box.w, colWidth),
      Math.min(box.h, room),
    );
    ensure(dims.height + 8);
    const x =
      block.align === "right"
        ? colX + colWidth - dims.width
        : block.align === "center"
          ? colX + (colWidth - dims.width) / 2
          : colX;
    touch(y, y - dims.height, x, x + dims.width);
    page.drawImage(picture, {
      x,
      y: y - dims.height,
      width: dims.width,
      height: dims.height,
    });
    y -= dims.height + 8;
  };
  /** The labelled box (Flutter bank details): 16 pt padding, 1 pt black frame, columns label 100 / ":" 15 / value rest. */
  const BOX_PAD = 16,
    BOX_LABEL_WIDTH = 100,
    BOX_COLON_WIDTH = 15,
    BOX_ROW_PAD = 2,
    BOX_INTRO_GAP = 5;
  const planBox = (block: PdfLabelledBox) => {
    const st = normalizeStyle(block.style),
      m = measureFor(st?.look),
      valueBold = st?.bold ?? false,
      inner = available - 2 * BOX_PAD,
      labelWidth = Math.min(BOX_LABEL_WIDTH, inner * 0.4),
      valueWidth = inner - labelWidth - BOX_COLON_WIDTH,
      introSize = st?.size !== undefined ? st.size * 1.1 : 11 * scale,
      rowSize = st?.size ?? 10 * scale,
      introLines = block.intro?.trim()
        ? wrapText(text(block.intro.trim()), inner, introSize, m, false, true)
        : [];
    const rows = block.rows
      .filter((row) => row.value.trim() || row.label?.trim())
      .map((row) => {
        const label = row.label?.trim() ?? "",
          labelLines = label
            ? wrapText(text(label), labelWidth, rowSize, m, false, true)
            : [],
          valueLines = wrapText(
            text(row.value.trim()),
            label ? valueWidth : inner,
            rowSize,
            m,
            valueBold,
            true,
          );
        return {
          label,
          labelLines,
          valueLines,
          height:
            Math.max(labelLines.length, valueLines.length) * rowSize * 1.2 +
            2 * BOX_ROW_PAD,
        };
      });
    if (!introLines.length && !rows.length) return null;
    const introHeight = introLines.length
      ? introLines.length * introSize * 1.3 + (rows.length ? BOX_INTRO_GAP : 0)
      : 0;
    return {
      inner,
      labelWidth,
      introSize,
      rowSize,
      introLines,
      introHeight,
      rows,
      look: st?.look,
      ink: st?.ink ?? black,
      valueBold,
      after: st?.after ?? 8,
      whole:
        2 * BOX_PAD + introHeight + rows.reduce((sum, row) => sum + row.height, 0),
    };
  };
  const renderBox = (block: PdfLabelledBox) => {
    const plan = planBox(block);
    if (!plan) return;
    const { rows } = plan,
      left = margin + BOX_PAD;
    // The box stays whole: it moves to the next page when it fits one, and is split (a frame per page) only when taller.
    if (plan.whole <= capacity()) ensure(plan.whole);
    let at = 0,
      first = true;
    while (first || at < rows.length) {
      const head = first ? plan.introHeight : 0;
      ensure(2 * BOX_PAD + head + (rows[at]?.height ?? 0));
      let end = at,
        used = 2 * BOX_PAD + head;
      while (
        end < rows.length &&
        (end === at || y - (used + rows[end]!.height) >= floor)
      ) {
        used += rows[end]!.height;
        end++;
      }
      touch(y, y - used, margin, margin + available);
      page.drawRectangle({
        x: margin,
        y: y - used,
        width: available,
        height: used,
        borderWidth: 1,
        borderColor: black,
      });
      if (first)
        plan.introLines.forEach((line, i) =>
          draw(line, left, y - BOX_PAD - plan.introSize - i * plan.introSize * 1.3, plan.introSize, "regular", plan.ink, false, plan.look),
        );
      let cursor = y - BOX_PAD - head;
      for (const row of rows.slice(at, end)) {
        const base = cursor - BOX_ROW_PAD - plan.rowSize,
          lead = plan.rowSize * 1.2;
        row.labelLines.forEach((line, i) =>
          draw(line, left, base - i * lead, plan.rowSize, "regular", plan.ink, false, plan.look),
        );
        if (row.label)
          draw(":", left + plan.labelWidth, base, plan.rowSize, "regular", plan.ink, false, plan.look);
        row.valueLines.forEach((line, i) =>
          draw(
            line,
            row.label ? left + plan.labelWidth + BOX_COLON_WIDTH : left,
            base - i * lead,
            plan.rowSize,
            plan.valueBold ? "bold" : "regular",
            plan.ink,
            false,
            plan.look,
          ),
        );
        cursor -= row.height;
      }
      y -= used;
      at = end;
      first = false;
    }
    y -= plan.after;
  };
  /** Bullet lists: the marker at the margin, the text 12 pt (scaled) in, 2 pt between items, the usual 8 pt after. */
  const BULLET_INDENT = 12,
    BULLET_GAP = 2;
  const renderBullets = (block: PdfBulletList) => {
    const st = normalizeStyle(block.style),
      m = measureFor(st?.look),
      size = st?.size ?? finite(block.size ?? 10 * scale, "font size", 6.5, 100),
      indent = BULLET_INDENT * scale,
      marker = text(encodable("•") ? "•" : "-"),
      lineHeight = size * (st?.lineHeight ?? 1.3),
      fontStyle = st?.bold ? "bold" : "regular",
      ink = st?.ink ?? black,
      // The marker takes the family, weight and colour, but no rule under it.
      markerLook = st?.look ? { ...st.look, underline: false } : undefined;
    const items = block.items.map((item) => item.trim()).filter(Boolean);
    if (!items.length) return;
    if (st?.before && y < bodyTop - 0.5) y -= st.before;
    for (const value of items) {
      wrapText(text(value), available - indent, size, m, st?.bold ?? false, true).forEach(
        (line, i) => {
          ensure(lineHeight);
          touch(y, y - lineHeight);
          if (i === 0)
            draw(marker, margin, y - size, size, fontStyle, ink, false, markerLook);
          draw(line, margin + indent, y - size, size, fontStyle, ink, false, st?.look);
          y -= lineHeight;
        },
      );
      y -= BULLET_GAP;
    }
    y -= (st?.after ?? 8) - BULLET_GAP;
  };
  /**
   * Height the money summary starting at `from` (spacers between it and the table included) takes on the page, so a
   * table can keep its last row group with it. 0 when no summary follows.
   */
  const totalsReserve = (from: number) => {
    let gap = 12,
      at = from;
    for (; list[at]?.type === "spacer"; at++)
      gap += finite((list[at] as { height: number }).height, "spacer height", 0, 2000);
    let run = 0;
    while (list[at + run]?.type === "money") run++;
    if (!run) return 0;
    return gap + moneyRunHeight(at, run);
  };
  // The last table block (one inside a frame counts): every table before it may end with its own Subtotal row.
  const tableBlocks: PdfTable[] = [];
  const collectTables = (blocks: PdfBlock[]) => {
    for (const block of blocks) {
      if (block.type === "frame") collectTables(block.blocks);
      else if (block.type === "table" && !block.standalone) tableBlocks.push(block);
    }
  };
  collectTables(spec.blocks);
  const lastTable = tableBlocks.at(-1);
  // Keep-together groups: where each one started, so its outcome is known when the next block is not part of it.
  const keepOutcomes: KeepOutcome[] = [];
  const keep: {
    open: { id: string; page: number; y: number; bodyTop: number } | null;
  } = { open: null };
  const closeKeep = () => {
    if (!keep.open) return;
    const startedAtTop = keep.open.y >= keep.open.bodyTop - 0.5;
    // Split across two pages although the whole of it (its part on each page, end to end) fits on one fresh page.
    const split =
      !startedAtTop &&
      pages.length - 1 === keep.open.page + 1 &&
      keep.open.y - floor + (bodyTop - y) <= capacity();
    keepOutcomes.push({ id: keep.open.id, split });
    keep.open = null;
  };
  let frameSeq = 0;
  /**
   * A frame: its children inside the padding, the fill under them, the border around them. It is kept whole on one page
   * when it fits one (the next pass starts it on a fresh page when it was split although it fits, like a keep group);
   * otherwise it flows and every page it covers gets its own frame part, padding included.
   */
  const renderFrame = (block: PdfFrame) => {
    const box = normalizeBoxStyle(block.style),
      key = `frame:${frameSeq++}`;
    if (!box) {
      renderList(block.blocks, true);
      return;
    }
    if (forcedBreaks.has(key) && y < bodyTop - 0.5) newPage();
    const startPage = pages.length - 1,
      startY = y,
      startedAtTop = y >= bodyTop - 0.5;
    // Room above is dropped at the top of a page, like the space above a heading.
    if (box.before && !startedAtTop) y -= box.before;
    // Never open a frame in the last few lines of a page: its padding and a first line go to the next page together.
    ensure(Math.min(box.inset.top + box.inset.bottom + 24, capacity()));
    const fit = fitInsets(box, available),
      open: OpenFrame = {
        box,
        x0: margin,
        x1: rightEdge,
        outer: { margin, rightEdge, available, floor, frameTop, inset: frameInset },
        source: current,
        part: null,
      };
    frames.push(open);
    margin += fit.left;
    rightEdge -= fit.right;
    available = rightEdge - margin;
    floor += box.inset.bottom;
    frameTop += box.inset.top;
    frameInset = true;
    openPart(open);
    renderList(block.blocks, true);
    const bottom = closePart(open);
    frames.pop();
    ({ margin, rightEdge, available, floor, frameTop } = open.outer);
    frameInset = open.outer.inset;
    // What follows starts under the border, with the block's own gap if that is larger, and the margin after.
    y = Math.min(y, bottom - FRAME_GAP) - box.after;
    const split =
      !startedAtTop &&
      pages.length - 1 === startPage + 1 &&
      startY - floor + (bodyTop - y) <= capacity();
    keepOutcomes.push({ id: key, split });
  };
  const renderList = (blocks: PdfBlock[], nested: boolean): void => {
  const outerList = list;
  list = blocks;
  for (const [index, block] of blocks.entries()) {
    if (!nested && (keep.open?.id ?? undefined) !== block.keepGroup) {
      closeKeep();
      if (block.keepGroup !== undefined) {
        // A group that split on the previous pass starts on a fresh page (nothing to do when the page is still fresh).
        if (forcedBreaks.has(block.keepGroup) && y < bodyTop - 0.5) newPage();
        keep.open = {
          id: block.keepGroup,
          page: pages.length - 1,
          y,
          bodyTop,
        };
      }
    }
    if (block.type === "page-break") {
      // With `minRemaining` the break is conditional: it happens only when less than that much room is left.
      const breaks =
        block.minRemaining === undefined ||
        y - floor <
          finite(block.minRemaining, "page break room", 0, 2000);
      // A break that belongs to a design block gets a thin region in the layout report (nothing is drawn for it): a band at
      // the foot of the page it breaks from, or, for a conditional break that does not happen, where it sits in the flow.
      if (block.sourceId || block.rowId) {
        beginSource(block);
        if (breaks) touch(Math.min(y, floor + PAGE_BREAK_BAND), floor);
        else touch(y, Math.max(floor, y - PAGE_BREAK_BAND));
      }
      if (breaks) newPage();
      continue;
    }
    beginSource(block);
    if (block.type === "text")
      paragraph(block, leadHeight(blocks[index + 1]));
    else if (block.type === "rich")
      richParagraph(
        block,
        blocks[index + 1],
        leadHeight(blocks[index + 1]),
      );
    else if (block.type === "table")
      renderTable(
        block.table,
        block.currency,
        block.columnAlign,
        totalsReserve(index + 1),
        block !== lastTable && !block.standalone,
        block.headerStyle,
        block.bodyStyle,
        undefined,
        undefined,
        block,
      );
    else if (block.type === "columns") renderColumns(block);
    else if (block.type === "box") renderBox(block);
    else if (block.type === "frame") renderFrame(block);
    else if (block.type === "bullets") renderBullets(block);
    else if (block.type === "image") renderImage(block);
    else if (block.type === "spacer") {
      const h = finite(block.height, "spacer height", 0, 2000);
      // Blank space never opens a page of its own: what does not fit is dropped at the page foot.
      const before = y;
      y = Math.max(floor, y - h);
      touch(before, y);
    } else if (block.type === "rule") {
      const spacing = finite(block.spacing ?? 6, "rule spacing", 0, 200),
        thickness = finite(block.thickness ?? 0.5, "rule thickness", 0.1, 12);
      ensure(Math.min(2 * spacing + thickness, capacity()));
      const ruleTop = y;
      y -= spacing;
      page.drawLine({
        start: { x: margin, y },
        end: { x: rightEdge, y },
        thickness,
        color: block.color ? inkOf(block.color) : border,
      });
      y -= spacing + thickness;
      touch(ruleTop, y);
    } else {
      // A run of summary rows stays on one page whenever it fits on one.
      if (blocks[index - 1]?.type !== "money") {
        let run = 0;
        while (blocks[index + run]?.type === "money") run++;
        const runHeight = moneyRunHeight(index, run);
        if (run > 1 && runHeight <= capacity()) ensure(runHeight);
      }
      ensure(block.ruled ? moneyHeight(block) : 30);
      drawMoney(block, margin, available);
      y -= moneyHeight(block);
    }
    if (titleAfterFirstBlock && !nested) {
      // `skipHeader`: the first block was the header; the title (and the classic brand rule) go right under it.
      const printTitleNow: () => void = titleAfterFirstBlock;
      titleAfterFirstBlock = null;
      printTitleNow();
    }
  }
  list = outerList;
  };
  renderList(spec.blocks, false);
  closeKeep();
  const overlays = await Promise.all(
    (spec.overlays ?? []).map(async (overlay) => ({
      ...overlay,
      embedded: await image(overlay.image, "invalid-layout"),
    })),
  );
  for (let index = 0; index < pages.length; index++) {
    page = pages[index]!;
    // The foot covers everything from its highest line (rule, note or page label) down to the page edge.
    const noteTop = footerLines.length
      ? footerBaseline + (footerLines.length - 1) * footerLeading + footerSize
      : 0;
    chromeRegion("footer", index, {
      x0: classicFoot ? classicFoot.left : margin,
      x1: classicFoot ? width - classicFoot.left : rightEdge,
      top: Math.max(classicFoot ? classicFoot.top : footerBaseline + footerSize, noteTop),
      bottom: 0,
    });
    const label = `Page ${index + 1}${numbers?.format === "page_only" ? "" : ` of ${pages.length}`}`;
    if (classicFoot) {
      classicFoot.draw(page);
      if (numbers?.position !== "none")
        drawClassicPageLabel({
          width,
          margin,
          marginRight,
          ...(numbers?.position ? { align: numbers.position } : {}),
          label,
          measure,
          draw,
        });
    } else if (numbers?.position !== "none") {
      draw(
        label,
        numbers?.position === "center"
          ? mid(measure(label, footerSize))
          : numbers?.position === "right"
            ? rightEdge - measure(label, footerSize)
            : margin,
        labelBaseline,
        footerSize,
      );
    }
    footerLines.forEach((line, i) =>
      draw(
        line,
        mid(measure(line, footerSize)),
        footerBaseline + (footerLines.length - 1 - i) * footerLeading,
        footerSize,
      ),
    );
    for (const overlay of overlays) {
      if (
        overlay.page !== "all" &&
        overlay.page !== "last" &&
        (!Number.isInteger(overlay.page) ||
          overlay.page < 0 ||
          overlay.page >= pages.length)
      )
        throw new DocumentEngineError(
          "invalid-layout",
          "Overlay page is unavailable.",
        );
      if (
        (overlay.page === "last" && index !== pages.length - 1) ||
        (typeof overlay.page === "number" && overlay.page !== index)
      )
        continue;
      for (const v of [overlay.x, overlay.y, overlay.width, overlay.height])
        finite(v, "overlay coordinate", 0, 1);
      if (
        !overlay.width ||
        !overlay.height ||
        overlay.x + overlay.width > 1 ||
        overlay.y + overlay.height > 1
      )
        throw new DocumentEngineError(
          "invalid-layout",
          "The overlay is outside the page.",
        );
      page.drawImage(overlay.embedded, {
        x: overlay.x * width,
        y: (1 - overlay.y - overlay.height) * height,
        width: overlay.width * width,
        height: overlay.height * height,
      });
    }
  }
  for (const draw of shapedDraws) {
    const raster = await spec.shaper!.rasterize(
      draw.text,
      draw.size,
      draw.bold,
      draw.color,
    );
    for (const value of [raster.width, raster.height, raster.baselineFromTop])
      finite(value, "shaped text dimensions", 0, 2000);
    draw.page.drawImage(await image(raster.image, "unsupported-text"), {
      x: draw.x + raster.offsetX,
      y: draw.y - (raster.height - raster.baselineFromTop),
      width: raster.width,
      height: raster.height,
    });
  }
  const bytes = await doc.save();
  return { bytes, layout: report(), keep: keepOutcomes };
}
export async function mergePdfBytes(
  sources: readonly Uint8Array[],
): Promise<Uint8Array> {
  const target = await PDFDocument.create();
  for (const bytes of sources) {
    await decodeAsset(
      "invalid-layout",
      "A source PDF could not be read. Supply a valid PDF.",
      async () => {
        const source = await PDFDocument.load(bytes);
        for (const page of await target.copyPages(
          source,
          source.getPageIndices(),
        ))
          target.addPage(page);
      },
    );
  }
  if (!target.getPageCount())
    throw new DocumentEngineError(
      "invalid-layout",
      "Choose at least one nonempty PDF.",
    );
  return target.save();
}
