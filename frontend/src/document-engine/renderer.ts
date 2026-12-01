import {
  PDFDocument,
  StandardFonts,
  degrees,
  rgb,
  type PDFPage,
  type PDFImage,
  type PDFEmbeddedPage,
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
  type CustomTable,
} from "../domain/custom-table";
import {
  DocumentEngineError,
  type PdfDocumentSpec,
  type PdfBlock,
  type PdfCellBlock,
  type PdfImage,
  type PdfInk,
  type PdfMoney,
  type PdfRichText,
  type PdfTable,
  type PdfText,
} from "./types";
import {
  mergedCells,
  mergedRowGroups,
  resolveTableLayout,
  wrapText,
  type Measure,
} from "./table-layout";
import { canEncode, memoizeFont, metricStoreFor } from "./font-memo";
import { bidiRuns, requiresShaping } from "./text-shaping";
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
const black = rgb(0, 0, 0),
  white = rgb(1, 1, 1),
  border = rgb(0.6, 0.6, 0.6);
/** Table header looks. Solid uses the brand colour; the other fills are fixed neutrals (charcoal, light tint, none). */
const charcoal = rgb(24 / 255, 24 / 255, 27 / 255),
  tint = rgb(241 / 255, 245 / 255, 249 / 255);
const densityFactor = { compact: 0.6, standard: 1, relaxed: 1.5 } as const;
function readableInk(fill: ReturnType<typeof rgb>) {
  const lin = (v: number) =>
    v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  const luminance =
    0.2126 * lin(fill.red) + 0.7152 * lin(fill.green) + 0.0722 * lin(fill.blue);
  // Same rule as the template preview: white text when it reaches 4.5:1 on the fill, otherwise black.
  return 1.05 / (luminance + 0.05) >= 4.5 ? white : black;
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
export async function renderPdfBytes(
  spec: PdfDocumentSpec,
): Promise<Uint8Array> {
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
  const face = (value: string, isBold: boolean) =>
    isBold &&
    (bold === font ||
      [...value].every((ch) => boldGlyphs.has(ch.codePointAt(0)!)))
      ? bold
      : font;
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
  const measure: Measure = (value, size, isBold) => {
    const safe = text(value);
    if (!requiresShaping(safe))
      return face(safe, !!isBold).widthOfTextAtSize(safe, size);
    const runs = bidiRuns(safe);
    if (runs.length === 1) return spec.shaper!.measure(safe, size, !!isBold);
    return runs.reduce((sum, run) => {
      const part = run.text.replaceAll("\u00a0", " ");
      return (
        sum +
        (drawsAsVector(run)
          ? face(part, !!isBold).widthOfTextAtSize(part, size)
          : spec.shaper!.measure(run.text, size, !!isBold))
      );
    }, 0);
  };
  const primaryTable = spec.blocks.find((block) => block.type === "table");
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
  const margin = finite(
      spec.page?.margin ?? 30,
      "margin",
      0,
      Math.min(width, height) / 3,
    ),
    // Pre-printed stationery keeps its printed header area (35 mm) clear whatever the margin says.
    preprinted = !!spec.page?.preprinted,
    top = finite(
      Math.max(spec.page?.top ?? margin, preprinted ? 99.21 : 0),
      "top margin",
      0,
      height / 2,
    ),
    bottom = finite(
      spec.page?.bottom ?? margin,
      "bottom margin",
      0,
      height / 2,
    ),
    available = width - 2 * margin;
  // The footer note shares the "Page X of Y" baseline; it is centred between the page label and the opposite margin,
  // and its lines stack upward, so body content stops above the highest line (never below the bottom margin).
  const footerSize = 8,
    footerLeading = 10,
    footerBaseline = Math.max(8, bottom - 16),
    pageLabelWidth = measure("Page 999 of 999", footerSize),
    footerNote = spec.footerNote?.trim(),
    footerLines = footerNote
      ? wrapText(
          text(footerNote),
          Math.max(40, available - 2 * (pageLabelWidth + 12)),
          footerSize,
          measure,
          false,
          true,
        )
      : [],
    floor = footerLines.length
      ? Math.max(
          bottom,
          footerBaseline +
            (footerLines.length - 1) * footerLeading +
            footerSize +
            6,
        )
      : bottom;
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
            runFace = face(part, fontStyle === "bold");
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
    } else
      page.drawText(safe, {
        x,
        y: baseline,
        size,
        font: face(safe, fontStyle === "bold"),
        color: ink,
        // pdf-lib's ySkew tilts the vertical strokes to the right (its xSkew would tilt the baseline).
        ...(italic ? { ySkew: degrees(ITALIC_SKEW_DEGREES) } : {}),
      });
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
      wrapText(titleText, available, compactTitleSize, measure, true);
  const compactHeight = () => compactLines().length * 14 + 6 + 10;
  /** The company header may print over a letterhead background (first page only; later pages keep the title line). */
  const headerOverBackground = !!spec.page?.headerOverBackground;
  /** Height of the title line(s) under the header, for sizing a page that has no company header. */
  const titleBlockHeight = () =>
    wrapText(titleText, available, 12 * scale, measure, true).length *
      16 *
      scale +
    10;
  const newPage = () => {
    const continuation = pages.length > 0 && !background;
    page = doc.addPage([width, height]);
    pages.push(page);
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
        end: { x: width - margin, y },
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
    if (
      (!background || (headerOverBackground && pages.length === 1)) &&
      !preprinted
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
      y -= 8;
    }
    for (const line of wrapText(
      titleText,
      available,
      12 * scale,
      measure,
      true,
    )) {
      draw(line, margin, y - 12 * scale, 12 * scale, "bold", color);
      y -= 16 * scale;
    }
    y -= 10;
    bodyTop = y;
    if (bodyTop - floor < 30)
      throw new DocumentEngineError(
        "invalid-layout",
        "Branding leaves insufficient printable space.",
      );
  };
  newPage();
  // Later pages have the compact header, so they hold more than the first; a block only errors if it fits on none.
  const capacity = () =>
    (background
      ? headerOverBackground
        ? Math.max(bodyTop, height - top - titleBlockHeight())
        : bodyTop
      : Math.max(bodyTop, height - top - compactHeight())) - floor;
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
  const paragraph = (block: PdfText, followingHeight = 0) => {
    const size = finite(block.size ?? 10 * scale, "font size", 6.5, 100),
      lines = wrapText(
        text(block.text),
        available,
        size,
        measure,
        block.bold,
        true,
      ),
      lineHeight = size * 1.3;
    if (block.keepTogether) ensure(lines.length * lineHeight + 8);
    else if (block.keepWithNext)
      ensure(
        Math.min(lines.length * lineHeight + 8 + followingHeight, capacity()),
      );
    for (const line of lines) {
      if (measure(line, size, block.bold) > available + 0.01)
        throw new DocumentEngineError(
          "invalid-layout",
          "A text word cannot fit on the page.",
        );
      ensure(lineHeight);
      const lineWidth = measure(line, size, block.bold),
        x =
          block.align === "right"
            ? width - margin - lineWidth
            : block.align === "center"
              ? (width - lineWidth) / 2
              : margin;
      draw(
        line,
        x,
        y - size,
        size,
        block.bold ? "bold" : "regular",
        inkOf(block.color),
      );
      y -= lineHeight;
    }
    y -= 8;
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
    const size = finite(richSize(block), "font size", 6.5, 100);
    const pieces: Piece[] = [];
    for (const run of block.runs) {
      // A line feed in a run is a tight line break (layoutRuns splits on it); the font never sees it.
      const value = run.text.split("\n").map((part) => text(part)).join("\n");
      if (value)
        pieces.push({
          text: value,
          bold: !!run.bold || !!block.heading,
          italic: !!run.italic,
          underline: !!run.underline,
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
      markerWidth = measure(marker, size, false);
      indent = Math.max(
        0,
        Math.min(level * LIST_INDENT, containerWidth - markerWidth - 40),
      );
    }
    const area = containerWidth - indent - markerWidth;
    const lines = layoutRuns(
      pieces,
      area,
      (value, isBold) => measure(value, size, isBold),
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
      lineHeight: size * 1.3,
      align: block.align ?? "left",
      heading: block.heading,
    };
  };
  type RichPlan = NonNullable<ReturnType<typeof planRich>>;
  /** Space below a rich paragraph: tight under a heading, none between list paragraphs, else the usual 8 pt. */
  const richGapAfter = (block: PdfRichText, next: PdfBlock | undefined) => {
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
      if (withMarker) draw(plan.marker, markerX, baseline, size);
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
        words.reduce((w, word) => w + measure(word, size, piece.bold), 0) +
        (words.length - 1) * measure(" ", size, piece.bold)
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
        color: black,
      });
    for (const piece of pieces) {
      const style = piece.bold ? "bold" : "regular",
        start = x;
      if (extra > 0) {
        // Justified: every word is placed on its own so the spaces carry the extra width.
        const words = piece.text.split(" ");
        words.forEach((word, i) => {
          if (word) draw(word, x, baseline, size, style, black, piece.italic);
          x += measure(word, size, piece.bold);
          if (i < words.length - 1) x += measure(" ", size, piece.bold) + extra;
        });
      } else {
        draw(piece.text, x, baseline, size, style, black, piece.italic);
        x += measure(piece.text, size, piece.bold);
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
      before = plan.heading ? HEADING_SPACE_BEFORE : 0;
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
      drawRichLine(plan, line, i, margin, width - margin, y - size);
      y -= lineHeight;
    });
    y -= gap;
  };
  /**
   * `reserveAfter` is the height the blocks right after the table (the money summary) need on its last page: the last
   * row group moves to the next page with them rather than leaving them alone there.
   */
  const renderTable = (
    table: CustomTable,
    currency: string,
    columnAlign: PdfTable["columnAlign"] = undefined,
    reserveAfter = 0,
    colX = margin,
    colWidth = available,
  ) => {
    const layout = resolveTableLayout(table, colWidth, measure, scale),
      { widths, fontSize, hPadding } = layout;
    // Density changes the row padding only; the heading keeps the table's own padding.
    const headerPadding = layout.vPadding,
      vPadding =
        layout.vPadding * densityFactor[spec.tableStyle?.density ?? "standard"];
    const grid = spec.tableStyle?.grid ?? "bordered";
    const headerFill =
      spec.tableStyle?.header === "solid"
        ? color
        : spec.tableStyle?.header === "charcoal"
          ? charcoal
          : spec.tableStyle?.header === "subtle"
            ? tint
            : white;
    const headerInk = readableInk(headerFill);
    const prefix = (items: number[], end: number) =>
        items.slice(0, end).reduce((a, b) => a + b, 0),
      lineHeight = fontSize * 1.2;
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
        if (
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
            measure,
            false,
            true,
          );
        if (
          lines.some(
            (line) => measure(line, fontSize) > cellWidth - 2 * hPadding + 0.01,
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
          lineHeight +
        2 * headerPadding;
    const groups = mergedRowGroups(table.rows.length, cells);
    const groupHeightOf = ([start, end]: [number, number]) =>
      heights.slice(start, end + 1).reduce((a, b) => a + b, 0);
    const header = () => {
      if (table.hideHeaders) return;
      ensure(headerHeight);
      for (let c = 0; c < widths.length; c++) {
        const x = colX + prefix(widths, c),
          w = widths[c]!;
        page.drawRectangle({
          x,
          y: y - headerHeight,
          width: w,
          height: headerHeight,
          // Only the bordered grid frames every heading cell; the others keep the fill and a rule under it.
          ...(grid === "bordered"
            ? { borderWidth: 0.5, borderColor: border }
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
        layout.headerLines[c]!.forEach((line, i) =>
          draw(
            line,
            x + (w - measure(line, fontSize, true)) / 2,
            y - headerPadding - fontSize - i * lineHeight,
            fontSize,
            "bold",
            headerInk,
          ),
        );
      }
      y -= headerHeight;
    };
    // The label and the heading never end a page on their own: they start on the page where the first row group fits.
    const leadRoom = Math.min(
      headerHeight + (groups.length ? groupHeightOf(groups[0]!) : 0),
      capacity(),
    );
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
    ensure(leadRoom);
    header();
    // Row groups drawn under the current heading; the last group only moves for the totals when it is not alone.
    let groupsOnPage = 0;
    for (const [start, end] of groups) {
      const groupHeight = groupHeightOf([start, end]);
      if (groupHeight + headerHeight > capacity())
        throw new DocumentEngineError(
          "oversized-group",
          "A merged row group is taller than a printable page. Reduce row heights/text, split the merge or choose a larger page.",
        );
      if (
        y - groupHeight < floor ||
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
      for (const cell of prepared.filter(
        (c) => c.row >= start && c.row <= end,
      )) {
        const x = colX + prefix(widths, cell.column),
          cellTop = y - prefix(heights.slice(start), cell.row - start),
          cellHeight = heights
            .slice(cell.row, cell.row + cell.rowSpan)
            .reduce((a, b) => a + b, 0),
          merged = cell.columnSpan > 1 || cell.rowSpan > 1;
        if (grid === "bordered")
          page.drawRectangle({
            x,
            y: cellTop - cellHeight,
            width: cell.cellWidth,
            height: cellHeight,
            borderWidth: 0.5,
            borderColor: border,
          });
        else if (grid === "horizontal")
          page.drawLine({
            start: { x, y: cellTop - cellHeight },
            end: { x: x + cell.cellWidth, y: cellTop - cellHeight },
            thickness: 0.5,
            color: border,
          });
        const centered = merged && table.centerMergedCells,
          contentTop =
            centered || cell.rowSpan === 1
              ? cellTop - (cellHeight - cell.lines.length * lineHeight) / 2
              : cellTop - vPadding;
        const header = table.headers[cell.column]!.trim().toLowerCase();
        const alignment =
          columnAlign?.[cell.column] ??
          (cell.column === table.amountColumnIndex
            ? "right"
            : /desc|scope|activity|details|job/.test(header) ||
                cell.column === 0
              ? "left"
              : "center");
        cell.lines.forEach((line, i) => {
          const w = measure(line, fontSize),
            tx = centered
              ? x + (cell.cellWidth - w) / 2
              : alignment === "right"
                ? x + cell.cellWidth - hPadding - w
                : alignment === "center"
                  ? x + (cell.cellWidth - w) / 2
                  : x + hPadding;
          draw(line, tx, contentTop - fontSize - i * lineHeight, fontSize);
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
        ? (next.size ?? 10 * scale) * 1.3
        : next.type === "rich"
          ? richSize(next) * 1.3
          : next.type === "money"
          ? 32
          : 60;
  /** Space a money summary row takes below its top (the box is 24 high, 8 below it). */
  const moneyRowHeight = 32;
  /** Draws one money row at `y` inside the horizontal region [x0, x0 + regionWidth]; the caller has made room. */
  const drawMoney = (block: PdfMoney, x0: number, regionWidth: number) => {
    safeMinor(block.minor);
    const value = formatMoney(block.minor, block.currency, "en-US").replaceAll(
      " ",
      " ",
    );
    const label = text(block.label),
      rendered = text(value),
      rowWidth = block.boxed ? Math.min(280, regionWidth) : regionWidth,
      padding = block.boxed ? 6 : 0,
      gap = 8,
      labelWidth = measure(label, 10 * scale, true),
      amountWidth = measure(rendered, 10 * scale, true),
      rowX = x0 + regionWidth - rowWidth;
    if (labelWidth + gap + amountWidth > rowWidth - 2 * padding)
      throw new DocumentEngineError(
        "invalid-layout",
        "Money summary does not fit its available width. Shorten the label or use a wider unboxed summary.",
      );
    if (block.boxed)
      page.drawRectangle({
        x: rowX,
        y: y - 24,
        width: rowWidth,
        height: 24,
        borderWidth: 1,
        borderColor: color,
      });
    draw(label, rowX + padding, y - 16, 10 * scale, "bold");
    draw(
      rendered,
      rowX + rowWidth - padding - amountWidth,
      y - 16,
      10 * scale,
      "bold",
    );
  };
  /** The lines a text block takes inside `cellWidth`, and its height (same spacing as a paragraph). */
  const cellText = (block: PdfText, cellWidth: number) => {
    const size = finite(block.size ?? 10 * scale, "font size", 6.5, 100),
      lines = wrapText(text(block.text), cellWidth, size, measure, block.bold);
    for (const line of lines)
      if (measure(line, size, block.bold) > cellWidth + 0.01)
        throw new DocumentEngineError(
          "invalid-layout",
          "A text word cannot fit its column.",
        );
    return { size, lines, height: lines.length * size * 1.3 + 8 };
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
    const layout = resolveTableLayout(block.table, cellWidth, measure, scale);
    const { widths, fontSize, hPadding } = layout;
    const headerPadding = layout.vPadding;
    const vPadding =
      layout.vPadding * densityFactor[spec.tableStyle?.density ?? "standard"];
    const lineHeight = fontSize * 1.2;
    const cells = mergedCells(block.table);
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
      const lines = wrapText(
        text(cell.text),
        cellW - 2 * hPadding,
        fontSize,
        measure,
        false,
        true,
      );
      if (
        lines.some(
          (line) => measure(line, fontSize) > cellW - 2 * hPadding + 0.01,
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
  const cellBlockHeight = (
    b: PdfCellBlock,
    next: PdfCellBlock | undefined,
    cellWidth: number,
  ) => {
    if (b.type === "money") return moneyRowHeight;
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
          if (inner.type === "text") paragraph(inner);
          else if (inner.type === "rich")
            richParagraph(inner, cell.blocks[at + 1]);
          else if (inner.type === "table")
            renderTable(inner.table, inner.currency, inner.columnAlign);
          else if (inner.type === "image") renderImage(inner);
          else {
            ensure(30);
            drawMoney(inner, margin, available);
            y -= moneyRowHeight;
          }
        }
      return;
    }
    ensure(tallest);
    const top = y;
    let x = margin;
    cells.forEach((cell, i) => {
      const w = measured!.widths[i]!;
      let cy = top;
      for (const [at, inner] of cell.blocks.entries()) {
        if (inner.type === "money") {
          y = cy;
          drawMoney(inner, x, w);
          cy -= moneyRowHeight;
          continue;
        }
        if (inner.type === "table") {
          y = cy;
          renderTable(inner.table, inner.currency, inner.columnAlign, 0, x, w);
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
            drawRichLine(plan, line, i, x, x + w, cy - plan.size);
            cy -= plan.lineHeight;
          });
          cy -= richGapAfter(inner, cell.blocks[at + 1]);
          continue;
        }
        const { size, lines } = cellText(inner, w);
        for (const line of lines) {
          const lineWidth = measure(line, size, inner.bold),
            lx =
              inner.align === "right"
                ? x + w - lineWidth
                : inner.align === "center"
                  ? x + (w - lineWidth) / 2
                  : x;
          draw(
            line,
            lx,
            cy - size,
            size,
            inner.bold ? "bold" : "regular",
            inkOf(inner.color),
          );
          cy -= size * 1.3;
        }
        cy -= 8;
      }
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
    page.drawImage(picture, {
      x,
      y: y - dims.height,
      width: dims.width,
      height: dims.height,
    });
    y -= dims.height + 8;
  };
  /**
   * Height the money summary starting at `from` (spacers between it and the table included) takes on the page, so a
   * table can keep its last row group with it. 0 when no summary follows.
   */
  const totalsReserve = (from: number) => {
    let gap = 12,
      at = from;
    for (; spec.blocks[at]?.type === "spacer"; at++)
      gap += finite((spec.blocks[at] as { height: number }).height, "spacer height", 0, 2000);
    let run = 0;
    while (spec.blocks[at + run]?.type === "money") run++;
    if (!run) return 0;
    return gap + (run > 1 ? run * moneyRowHeight : 30);
  };
  for (const [index, block] of spec.blocks.entries()) {
    if (block.type === "page-break") {
      newPage();
      continue;
    }
    if (block.type === "text")
      paragraph(block, leadHeight(spec.blocks[index + 1]));
    else if (block.type === "rich")
      richParagraph(
        block,
        spec.blocks[index + 1],
        leadHeight(spec.blocks[index + 1]),
      );
    else if (block.type === "table")
      renderTable(
        block.table,
        block.currency,
        block.columnAlign,
        totalsReserve(index + 1),
      );
    else if (block.type === "columns") renderColumns(block);
    else if (block.type === "image") renderImage(block);
    else if (block.type === "spacer") {
      const h = finite(block.height, "spacer height", 0, 2000);
      // Blank space never opens a page of its own: what does not fit is dropped at the page foot.
      y = Math.max(floor, y - h);
    } else if (block.type === "rule") {
      const spacing = finite(block.spacing ?? 6, "rule spacing", 0, 200),
        thickness = finite(block.thickness ?? 0.5, "rule thickness", 0.1, 12);
      ensure(Math.min(2 * spacing + thickness, capacity()));
      y -= spacing;
      page.drawLine({
        start: { x: margin, y },
        end: { x: width - margin, y },
        thickness,
        color: block.color ? inkOf(block.color) : border,
      });
      y -= spacing + thickness;
    } else {
      // A run of summary rows stays on one page whenever it fits on one.
      if (spec.blocks[index - 1]?.type !== "money") {
        let run = 0;
        while (spec.blocks[index + run]?.type === "money") run++;
        if (run > 1 && run * moneyRowHeight <= capacity())
          ensure(run * moneyRowHeight);
      }
      ensure(30);
      drawMoney(block, margin, available);
      y -= moneyRowHeight;
    }
  }
  const overlays = await Promise.all(
    (spec.overlays ?? []).map(async (overlay) => ({
      ...overlay,
      embedded: await image(overlay.image, "invalid-layout"),
    })),
  );
  for (let index = 0; index < pages.length; index++) {
    page = pages[index]!;
    draw(
      `Page ${index + 1} of ${pages.length}`,
      margin,
      footerBaseline,
      footerSize,
    );
    footerLines.forEach((line, i) =>
      draw(
        line,
        (width - measure(line, footerSize)) / 2,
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
  return doc.save();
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
