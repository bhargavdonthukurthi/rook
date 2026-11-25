import type { PageConfig, PaperSize } from "../types/template-schema";
import { paperSizeMm } from "../page-settings";

/** CSS pixels in one millimetre (96 per inch). */
export const PX_PER_MM = 96 / 25.4;

/**
 * Paper size in millimetres, turned on its side for landscape: the design's `paperSize` when it has one, else its
 * `size` (A4 or Letter). The paper table is shared with the PDF mapping (`../page-settings`), so sheet and PDF agree.
 */
export function sheetSizeMm(
  page: Pick<PageConfig, "size" | "orientation"> & { paperSize?: PaperSize },
): {
  width: number;
  height: number;
} {
  return paperSizeMm(page);
}

export function mmToPx(mm: number): number {
  return mm * PX_PER_MM;
}

/** The zoom that makes a sheet exactly as wide as `availableWidthPx`, kept within the zoom range. */
export function fitScale(
  sheetWidthMm: number,
  availableWidthPx: number,
): number {
  if (!Number.isFinite(availableWidthPx) || availableWidthPx <= 0) return 1;
  const raw = availableWidthPx / mmToPx(sheetWidthMm);
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.floor(raw * 100) / 100));
}

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 2;
export const ZOOM_STEP = 0.1;

export function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(zoom * 100) / 100));
}
