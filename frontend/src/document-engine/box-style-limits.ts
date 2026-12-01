/**
 * The ranges and names of block box controls (`PdfBoxStyle`: padding, border, background, margins). Plain data with no
 * PDF library behind it, so the template schema and the editor share the very numbers the renderer clamps to.
 */
export const BOX_STYLE_LIMITS = {
  paddingMm: { min: 0, max: 30 },
  borderWidthPt: { min: 0, max: 6 },
  marginBeforeMm: { min: 0, max: 30 },
  marginAfterMm: { min: 0, max: 30 },
} as const;

export const BORDER_STYLES = ["solid", "dashed"] as const;

export const BORDER_SIDES = ["top", "right", "bottom", "left"] as const;

/** Millimetres to PDF points. */
export const MM_TO_PT = 72 / 25.4;
