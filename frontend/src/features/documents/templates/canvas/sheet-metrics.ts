import type { PageConfig } from "../types/template-schema";

/** CSS pixels in one millimetre (96 per inch). */
export const PX_PER_MM = 96 / 25.4;

const PAGE_SIZES_MM: Record<
  PageConfig["size"],
  { width: number; height: number }
> = {
  A4: { width: 210, height: 297 },
  LETTER: { width: 215.9, height: 279.4 },
};

/** Paper size in millimetres, turned on its side for landscape. */
export function sheetSizeMm(page: Pick<PageConfig, "size" | "orientation">): {
  width: number;
  height: number;
} {
  const size = PAGE_SIZES_MM[page.size] ?? PAGE_SIZES_MM.A4;
  return page.orientation === "landscape"
    ? { width: size.height, height: size.width }
    : size;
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
