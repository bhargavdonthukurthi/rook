import { rgb } from "pdf-lib";
import { BORDER_SIDES, BOX_STYLE_LIMITS, MM_TO_PT } from "./box-style-limits";
import { hexInk } from "./text-style";
import type { PdfBoxStyle } from "./types";

/**
 * The box around a block (`PdfBoxStyle`), checked and converted to points for the renderer. Pure: no PDF drawing here.
 *
 * A style never fails a render: a number outside its range is clamped, a value of the wrong kind is ignored, and a style
 * that would change nothing (no padding, no visible border, no fill, no margin) normalises to `null`, which the renderer
 * treats exactly like no box at all.
 */

export { BORDER_SIDES, BOX_STYLE_LIMITS, MM_TO_PT };

export type Side = (typeof BORDER_SIDES)[number];

export type NormBox = {
  /** Padding in points, measured from the inner edge of the border. */
  pad: Record<Side, number>;
  /** Border width in points (0: no border) and which sides draw it. */
  borderWidth: number;
  sides: Record<Side, boolean>;
  dashed: boolean;
  borderInk: ReturnType<typeof rgb>;
  fill?: ReturnType<typeof rgb>;
  /** Room above and below the frame, in points. */
  before: number;
  after: number;
  /** How far the content sits in from each edge of the frame: padding plus the border on that side. */
  inset: Record<Side, number>;
};

const num = (
  value: unknown,
  range: { min: number; max: number },
): number | undefined =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.min(range.max, Math.max(range.min, value))
    : undefined;

const black = rgb(0, 0, 0);

/** The usable part of a box style, in points, or null when it holds nothing the renderer would act on. */
export function normalizeBoxStyle(
  style: PdfBoxStyle | undefined | null,
): NormBox | null {
  if (!style || typeof style !== "object") return null;
  const mm = BOX_STYLE_LIMITS.paddingMm;
  const padOf = (side: Side): number => {
    const p = style.paddingMm;
    const value =
      typeof p === "number" ? num(p, mm) : p && typeof p === "object" ? num(p[side], mm) : undefined;
    return (value ?? 0) * MM_TO_PT;
  };
  const pad = {
    top: padOf("top"),
    right: padOf("right"),
    bottom: padOf("bottom"),
    left: padOf("left"),
  };
  const borderWidth = num(style.borderWidthPt, BOX_STYLE_LIMITS.borderWidthPt) ?? 0;
  const named = Array.isArray(style.borderSides)
    ? BORDER_SIDES.filter((side) => style.borderSides!.includes(side))
    : [];
  // An empty or absent list is every side; a list of unknown names is ignored the same way.
  const drawn = named.length ? named : BORDER_SIDES;
  const sides = {
    top: borderWidth > 0 && drawn.includes("top"),
    right: borderWidth > 0 && drawn.includes("right"),
    bottom: borderWidth > 0 && drawn.includes("bottom"),
    left: borderWidth > 0 && drawn.includes("left"),
  };
  const fill = hexInk(style.backgroundColor);
  const before = (num(style.marginBeforeMm, BOX_STYLE_LIMITS.marginBeforeMm) ?? 0) * MM_TO_PT;
  const after = (num(style.marginAfterMm, BOX_STYLE_LIMITS.marginAfterMm) ?? 0) * MM_TO_PT;
  const visible = borderWidth > 0 && Object.values(sides).some(Boolean);
  const padded = Object.values(pad).some((v) => v > 0);
  if (!visible && !fill && !padded && !before && !after) return null;
  const edge = (side: Side) => pad[side] + (sides[side] ? borderWidth : 0);
  return {
    pad,
    borderWidth: visible ? borderWidth : 0,
    sides: visible ? sides : { top: false, right: false, bottom: false, left: false },
    dashed: style.borderStyle === "dashed",
    borderInk: hexInk(style.borderColor) ?? black,
    ...(fill ? { fill } : {}),
    before,
    after,
    inset: {
      top: edge("top"),
      right: edge("right"),
      bottom: edge("bottom"),
      left: edge("left"),
    },
  };
}
