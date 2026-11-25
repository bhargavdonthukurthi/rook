/* eslint-disable local/feature-policy -- page fill and frame colours are user-facing document data, not application theme colours (design-standard section 7) */
import type {
  PageBorder,
  PageConfig,
  PageNumberFormat,
  PageNumberPosition,
  PaperSize,
} from "./types/template-schema";

/**
 * The page settings of a design that more than one layer reads (the PDF mapping, the editor sheet and the Document
 * panel): the paper table, the paper a design means, and the defaults the panel starts a setting from. Pure.
 */

/** Millimetres to PDF points. */
export const MM_TO_PT = 72 / 25.4;

/** One paper: its label, its sides in millimetres (the sheet) and in points (the PDF), both portrait. */
export interface PaperDef {
  id: PaperSize;
  label: string;
  widthMm: number;
  heightMm: number;
  widthPt: number;
  heightPt: number;
}

/** The points are the standard ones (A4 595.28 x 841.89, Letter 612 x 792, ...), not a rounding of the millimetres. */
export const PAPERS: readonly PaperDef[] = [
  { id: "a4", label: "A4 (210 x 297 mm)", widthMm: 210, heightMm: 297, widthPt: 595.28, heightPt: 841.89 },
  { id: "a5", label: "A5 (148 x 210 mm)", widthMm: 148, heightMm: 210, widthPt: 419.53, heightPt: 595.28 },
  { id: "a3", label: "A3 (297 x 420 mm)", widthMm: 297, heightMm: 420, widthPt: 841.89, heightPt: 1190.55 },
  { id: "letter", label: "Letter (216 x 279 mm)", widthMm: 215.9, heightMm: 279.4, widthPt: 612, heightPt: 792 },
  { id: "legal", label: "Legal (216 x 356 mm)", widthMm: 215.9, heightMm: 355.6, widthPt: 612, heightPt: 1008 },
];

const A4 = PAPERS[0]!;

/** The paper a design means: `paperSize` when it has one, else the older `size` (A4 or Letter). */
export function resolvePaper(
  page: Pick<PageConfig, "size"> & { paperSize?: PaperSize },
): PaperDef {
  const id: PaperSize =
    page.paperSize ?? (page.size === "LETTER" ? "letter" : "a4");
  return PAPERS.find((paper) => paper.id === id) ?? A4;
}

/** The sheet's sides in millimetres, turned on its side for landscape. */
export function paperSizeMm(
  page: Pick<PageConfig, "size" | "orientation"> & { paperSize?: PaperSize },
): { width: number; height: number } {
  const paper = resolvePaper(page);
  return page.orientation === "landscape"
    ? { width: paper.heightMm, height: paper.widthMm }
    : { width: paper.widthMm, height: paper.heightMm };
}

/**
 * The page size the PDF engine is given, in points. A4 gives nothing (the engine's own default, so an A4 design prints
 * byte for byte as it always did); the engine swaps the sides itself for landscape from `orientation`, but a size given
 * explicitly is not swapped, so this swaps it here.
 */
export function paperSizePt(
  page: Pick<PageConfig, "size" | "orientation"> & { paperSize?: PaperSize },
): { width: number; height: number } | undefined {
  const paper = resolvePaper(page);
  if (paper.id === "a4") return undefined;
  return page.orientation === "landscape"
    ? { width: paper.heightPt, height: paper.widthPt }
    : { width: paper.widthPt, height: paper.heightPt };
}

/** What the engine takes for `page.pageNumbers`, from the design's two keys. Absent when the design sets neither. */
export function pageNumbersSpec(
  page: Pick<PageConfig, "pageNumbers" | "pageNumberFormat">,
):
  | {
      position?: "left" | "center" | "right" | "none";
      format?: "page_of" | "page_only";
    }
  | undefined {
  if (!page.pageNumbers && !page.pageNumberFormat) return undefined;
  const position = page.pageNumbers
    ? ({
        footer_left: "left",
        footer_center: "center",
        footer_right: "right",
        none: "none",
      } as const)[page.pageNumbers]
    : undefined;
  return {
    ...(position ? { position } : {}),
    ...(page.pageNumberFormat ? { format: page.pageNumberFormat } : {}),
  };
}

/** What the engine takes for `page.border` (inset in points), from the design's frame. */
export function pageBorderSpec(
  border: PageBorder | undefined,
): { width: number; color: string; inset: number } | undefined {
  return border
    ? { width: border.widthPt, color: border.color, inset: border.insetMm * MM_TO_PT }
    : undefined;
}

/** Where a page label sits when the design does not say (the standard page: left; the classic page: right). */
export function defaultPageNumberPosition(
  chrome: PageConfig["chrome"],
): PageNumberPosition {
  return chrome === "classic" ? "footer_right" : "footer_left";
}

export const DEFAULT_PAGE_NUMBER_FORMAT: PageNumberFormat = "page_of";

/** The fill the panel starts with when the switch is turned on: a warm paper tone. */
export const DEFAULT_PAGE_BACKGROUND = "#FFF8E7";

/** Light fills that keep text readable, offered as swatches of the page fill. */
export const PAGE_BACKGROUND_SWATCHES: readonly string[] = [
  "#FFFFFF",
  "#FFF8E7",
  "#F5F5F5",
  "#EEF4FF",
  "#ECFDF5",
  "#FEF2F2",
  "#F3E8FF",
  "#FEF9C3",
];

/** The frame the panel starts with when the switch is turned on. */
export const DEFAULT_PAGE_BORDER: PageBorder = {
  widthPt: 1,
  color: "#9E9E9E",
  insetMm: 8,
};

/** Frame colours offered as swatches. */
export const PAGE_BORDER_SWATCHES: readonly string[] = [
  "#9E9E9E",
  "#18181B",
  "#334155",
  "#1E3A8A",
  "#0F766E",
  "#B45309",
];
