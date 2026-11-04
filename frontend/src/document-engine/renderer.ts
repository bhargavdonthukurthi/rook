import {
  PDFDocument,
  StandardFonts,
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
  type PdfImage,
  type PdfText,
} from "./types";
import {
  mergedCells,
  mergedRowGroups,
  resolveTableLayout,
  wrapText,
  type Measure,
} from "./table-layout";
import { requiresShaping } from "./text-shaping";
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
        () => doc.embedFont(spec.fonts!.bold!, { subset: false }),
      )
    : spec.fonts
      ? font
      : await doc.embedFont(StandardFonts.HelveticaBold);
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
    try {
      font.encodeText(value);
      return value;
    } catch {
      throw new DocumentEngineError(
        "unsupported-text",
        "The document font cannot render a character. Supply an appropriate embedded font.",
      );
    }
  };
  const measure: Measure = (value, size, isBold) => {
    const safe = text(value);
    return requiresShaping(safe)
      ? spec.shaper!.measure(safe, size, !!isBold)
      : (isBold ? bold : font).widthOfTextAtSize(safe, size);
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
    top = finite(spec.page?.top ?? margin, "top margin", 0, height / 2),
    bottom = finite(
      spec.page?.bottom ?? margin,
      "bottom margin",
      0,
      height / 2,
    ),
    available = width - 2 * margin;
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
  let background: PDFImage | PDFEmbeddedPage | null = null;
  if (spec.branding.letterhead) {
    const asset = spec.branding.letterhead;
    if (asset.format === "pdf") {
      background = await decodeAsset(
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
          return (await doc.embedPages([source.getPage(asset.pageIndex)]))[0]!;
        },
      );
    } else background = await image(asset);
  }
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
      shapedDraws.push({
        page,
        text: safe,
        x,
        y: baseline,
        size,
        bold: fontStyle === "bold",
        color: hex,
      });
    } else
      page.drawText(safe, {
        x,
        y: baseline,
        size,
        font: fontStyle === "bold" ? bold : font,
        color: ink,
      });
  };
  const newPage = () => {
    page = doc.addPage([width, height]);
    pages.push(page);
    if (background) {
      if ("scaleToFit" in background)
        page.drawImage(background as PDFImage, { x: 0, y: 0, width, height });
      else
        page.drawPage(background as PDFEmbeddedPage, {
          x: 0,
          y: 0,
          width,
          height,
        });
    }
    y = height - top;
    if (!background) {
      if (logo) {
        const dimensions = logo.scaleToFit(80, 40);
        page.drawImage(logo, {
          x: margin,
          y: y - dimensions.height,
          width: dimensions.width,
          height: dimensions.height,
        });
        y -= dimensions.height + 8;
      }
      for (const line of wrapText(
        spec.branding.name,
        available,
        14,
        measure,
        true,
      )) {
        draw(line, margin, y - 14, 14, "bold", color);
        y -= 18;
      }
      for (const detail of spec.branding.details ?? [])
        for (const line of wrapText(detail, available, 9, measure)) {
          draw(line, margin, y - 9, 9);
          y -= 12;
        }
      y -= 8;
    }
    for (const line of wrapText(
      `${spec.title} ${spec.reference}`.trim(),
      available,
      12,
      measure,
      true,
    )) {
      draw(line, margin, y - 12, 12, "bold", color);
      y -= 16;
    }
    y -= 10;
    bodyTop = y;
    if (bodyTop - bottom < 30)
      throw new DocumentEngineError(
        "invalid-layout",
        "Branding leaves insufficient printable space.",
      );
  };
  newPage();
  const ensure = (required: number, group = false) => {
    if (required > bodyTop - bottom)
      throw new DocumentEngineError(
        group ? "oversized-group" : "invalid-layout",
        group
          ? "A merged row group is taller than a printable page. Reduce row heights/text, split the merge or choose a larger page."
          : "A document block is taller than a printable page.",
      );
    if (y - required < bottom) newPage();
  };
  const paragraph = (block: PdfText) => {
    const size = finite(block.size ?? 10, "font size", 6.5, 100),
      lines = wrapText(text(block.text), available, size, measure, block.bold),
      lineHeight = size * 1.3;
    if (block.keepTogether) ensure(lines.length * lineHeight + 8);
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
      draw(line, x, y - size, size, block.bold ? "bold" : "regular");
      y -= lineHeight;
    }
    y -= 8;
  };
  const renderTable = (table: CustomTable, currency: string) => {
    if (table.label?.trim())
      paragraph({
        type: "text",
        text: table.label.trim(),
        bold: true,
        keepTogether: true,
      });
    const layout = resolveTableLayout(table, available, measure),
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
    const header = () => {
      if (table.hideHeaders) return;
      ensure(headerHeight);
      for (let c = 0; c < widths.length; c++) {
        const x = margin + prefix(widths, c),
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
    header();
    for (const [start, end] of mergedRowGroups(table.rows.length, cells)) {
      const groupHeight = heights
        .slice(start, end + 1)
        .reduce((a, b) => a + b, 0);
      if (groupHeight + headerHeight > bodyTop - bottom)
        throw new DocumentEngineError(
          "oversized-group",
          "A merged row group is taller than a printable page. Reduce row heights/text, split the merge or choose a larger page.",
        );
      if (y - groupHeight < bottom) {
        newPage();
        header();
      }
      for (const cell of prepared.filter(
        (c) => c.row >= start && c.row <= end,
      )) {
        const x = margin + prefix(widths, cell.column),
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
          cell.column === table.amountColumnIndex
            ? "right"
            : /desc|scope|activity|details|job/.test(header) ||
                cell.column === 0
              ? "left"
              : "center";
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
  for (const block of spec.blocks) {
    if (block.type === "page-break") {
      newPage();
      continue;
    }
    if (block.type === "text") paragraph(block);
    else if (block.type === "table") renderTable(block.table, block.currency);
    else {
      safeMinor(block.minor);
      const value = formatMoney(
        block.minor,
        block.currency,
        "en-US",
      ).replaceAll("\u00a0", " ");
      const label = text(block.label),
        rendered = text(value),
        rowWidth = block.boxed ? Math.min(280, available) : available,
        padding = block.boxed ? 6 : 0,
        gap = 8,
        labelWidth = measure(label, 10, true),
        amountWidth = measure(rendered, 10, true),
        rowX = width - margin - rowWidth;
      if (labelWidth + gap + amountWidth > rowWidth - 2 * padding)
        throw new DocumentEngineError(
          "invalid-layout",
          "Money summary does not fit its available width. Shorten the label or use a wider unboxed summary.",
        );
      ensure(30);
      if (block.boxed)
        page.drawRectangle({
          x: rowX,
          y: y - 24,
          width: rowWidth,
          height: 24,
          borderWidth: 1,
          borderColor: color,
        });
      draw(label, rowX + padding, y - 16, 10, "bold");
      draw(
        rendered,
        rowX + rowWidth - padding - amountWidth,
        y - 16,
        10,
        "bold",
      );
      y -= 32;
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
      Math.max(8, bottom - 16),
      8,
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
