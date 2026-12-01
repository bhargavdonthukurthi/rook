import { StandardFonts, rgb } from "pdf-lib";
import { FONT_FAMILIES, TEXT_STYLE_LIMITS } from "./text-style-limits";
import type {
  PdfBlock,
  PdfDocumentSpec,
  PdfFontFamily,
  PdfTextStyle,
} from "./types";

/**
 * Typography of a text block (`PdfTextStyle`), checked and shaped for the renderer. Pure: no PDF here.
 *
 * A style never fails a render: a number outside its range is clamped, a value of the wrong kind is ignored, and a style
 * that says nothing usable normalises to `null`, which the renderer treats exactly like no style at all (so a design
 * without typography prints byte for byte what it printed before).
 */

export { FONT_FAMILIES, TEXT_STYLE_LIMITS };

/** The standard (nothing to embed) fonts of each non-document family: regular, bold, italic, bold italic. */
export const STANDARD_FACES: Record<
  Exclude<PdfFontFamily, "inter">,
  readonly [StandardFonts, StandardFonts, StandardFonts, StandardFonts]
> = {
  helvetica: [
    StandardFonts.Helvetica,
    StandardFonts.HelveticaBold,
    StandardFonts.HelveticaOblique,
    StandardFonts.HelveticaBoldOblique,
  ],
  times: [
    StandardFonts.TimesRoman,
    StandardFonts.TimesRomanBold,
    StandardFonts.TimesRomanItalic,
    StandardFonts.TimesRomanBoldItalic,
  ],
  courier: [
    StandardFonts.Courier,
    StandardFonts.CourierBold,
    StandardFonts.CourierOblique,
    StandardFonts.CourierBoldOblique,
  ],
};

export const isFamily = (value: unknown): value is PdfFontFamily =>
  typeof value === "string" && (FONT_FAMILIES as readonly string[]).includes(value);

/** The key of one face in the renderer's table of standard fonts. */
export const faceKey = (family: PdfFontFamily, bold: boolean, italic: boolean) =>
  `${family}:${bold ? 1 : 0}${italic ? 1 : 0}`;

/** How a stretch of text is drawn beyond its size, weight and colour. Absent fields are the document's own look. */
export type Look = {
  family?: PdfFontFamily;
  italic?: boolean;
  underline?: boolean;
  /** Points added after every character. */
  spacing?: number;
};

export type NormStyle = {
  look?: Look;
  size?: number;
  bold?: boolean;
  ink?: ReturnType<typeof rgb>;
  align?: "left" | "center" | "right" | "justify";
  lineHeight?: number;
  before?: number;
  after?: number;
};

const num = (
  value: unknown,
  range: { min: number; max: number },
): number | undefined =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.min(range.max, Math.max(range.min, value))
    : undefined;

/** `#RRGGBB` as an ink, or undefined for anything else. */
export function hexInk(value: unknown): ReturnType<typeof rgb> | undefined {
  if (typeof value !== "string" || !/^#[0-9a-f]{6}$/i.test(value))
    return undefined;
  return rgb(
    parseInt(value.slice(1, 3), 16) / 255,
    parseInt(value.slice(3, 5), 16) / 255,
    parseInt(value.slice(5, 7), 16) / 255,
  );
}

/** The usable part of a style, or null when it holds nothing the renderer would act on. */
export function normalizeStyle(
  style: PdfTextStyle | undefined | null,
): NormStyle | null {
  if (!style || typeof style !== "object") return null;
  const out: NormStyle = {};
  const look: Look = {};
  if (isFamily(style.fontFamily)) look.family = style.fontFamily;
  if (style.italic === true) look.italic = true;
  if (style.underline === true) look.underline = true;
  const spacing = num(style.letterSpacingPt, TEXT_STYLE_LIMITS.letterSpacingPt);
  if (spacing) look.spacing = spacing;
  if (Object.keys(look).length) out.look = look;
  const size = num(style.fontSize, TEXT_STYLE_LIMITS.fontSize);
  if (size !== undefined) out.size = size;
  if (typeof style.bold === "boolean") out.bold = style.bold;
  const ink = hexInk(style.color);
  if (ink) out.ink = ink;
  if (
    style.align === "left" ||
    style.align === "center" ||
    style.align === "right" ||
    style.align === "justify"
  )
    out.align = style.align;
  const lineHeight = num(style.lineHeight, TEXT_STYLE_LIMITS.lineHeight);
  if (lineHeight !== undefined) out.lineHeight = lineHeight;
  const before = num(style.spaceBeforePt, TEXT_STYLE_LIMITS.spaceBeforePt);
  if (before !== undefined) out.before = before;
  const after = num(style.spaceAfterPt, TEXT_STYLE_LIMITS.spaceAfterPt);
  if (after !== undefined) out.after = after;
  return Object.keys(out).length ? out : null;
}

/** Every non-document family the spec asks for (the document default included), so only those fonts are embedded. */
export function familiesIn(
  spec: PdfDocumentSpec,
): Set<Exclude<PdfFontFamily, "inter">> {
  const found = new Set<Exclude<PdfFontFamily, "inter">>();
  const add = (family: unknown) => {
    if (isFamily(family) && family !== "inter") found.add(family);
  };
  add(spec.fontFamily);
  const visit = (block: PdfBlock) => {
    if (block.type === "frame") {
      block.blocks.forEach(visit);
      return;
    }
    if (block.type === "columns") {
      for (const cell of block.cells) cell.blocks.forEach(visit);
      return;
    }
    if (block.type === "table") {
      add(block.headerStyle?.fontFamily);
      add(block.bodyStyle?.fontFamily);
      return;
    }
    if ("style" in block) add(block.style?.fontFamily);
  };
  spec.blocks.forEach(visit);
  return found;
}
