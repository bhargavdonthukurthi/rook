/**
 * The ranges and names of block typography (`PdfTextStyle`). Plain data with no PDF library behind it, so the template
 * schema and the editor can share the very numbers the renderer clamps to without loading the PDF engine.
 */
export const TEXT_STYLE_LIMITS = {
  fontSize: { min: 6, max: 48 },
  lineHeight: { min: 1, max: 2.5 },
  spaceBeforePt: { min: 0, max: 60 },
  spaceAfterPt: { min: 0, max: 60 },
  letterSpacingPt: { min: -1, max: 5 },
} as const;

export const FONT_FAMILIES = ["inter", "helvetica", "times", "courier"] as const;

export const TEXT_ALIGNS = ["left", "center", "right", "justify"] as const;

/** Table cell formatting (`PdfCellStyle`): the alignments and the widest merge a cell style may ask for. */
export const CELL_ALIGNS = ["left", "center", "right"] as const;
export const CELL_VALIGNS = ["top", "middle", "bottom"] as const;
export const CELL_STYLE_LIMITS = { colSpan: { min: 1, max: 6 } } as const;
