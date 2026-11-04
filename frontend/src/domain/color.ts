/**
 * Pure colour helpers for user-chosen colours (document accent, brand). Hex strings only; no DOM, no theme.
 * Canonical form is uppercase `#RRGGBB`.
 */

export type Rgb = readonly [red: number, green: number, blue: number];

const SIX = /^#?([\da-f]{6})$/i;
const THREE = /^#?([\da-f])([\da-f])([\da-f])$/i;

/** `#RGB`, `RGB`, `#RRGGBB` or `RRGGBB` (surrounding spaces ignored) to uppercase `#RRGGBB`; anything else is null. */
export function normalizeHex(input: string): string | null {
  const text = input.trim();
  const six = SIX.exec(text);
  if (six) return `#${six[1]!.toUpperCase()}`;
  const three = THREE.exec(text);
  if (three)
    return `#${three[1]!}${three[1]!}${three[2]!}${three[2]!}${three[3]!}${three[3]!}`.toUpperCase();
  return null;
}

/** Channels 0-255 of a hex colour in any form `normalizeHex` accepts, or null. */
export function hexToRgb(input: string): Rgb | null {
  const hex = normalizeHex(input);
  if (!hex) return null;
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

/** WCAG 2.x relative luminance, 0 (black) to 1 (white). Null when the text is not a hex colour. */
export function relativeLuminance(input: string): number | null {
  const rgb = hexToRgb(input);
  if (!rgb) return null;
  const [red, green, blue] = rgb.map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return red * 0.2126 + green * 0.7152 + blue * 0.0722;
}

/** WCAG contrast ratio (1 to 21) between two hex colours, or null when either is not a hex colour. */
export function contrastRatio(a: string, b: string): number | null {
  const first = relativeLuminance(a);
  const second = relativeLuminance(b);
  if (first === null || second === null) return null;
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

/** Contrast of a colour used as text on a white page. */
export function contrastOnWhite(input: string): number | null {
  return contrastRatio(input, "#FFFFFF");
}

/** AA for normal text. */
export const CONTRAST_GOOD = 4.5;
/** AA for large text and non-text; titles are large text, so below this they are hard to read. */
export const CONTRAST_LOW = 3;

export type ContrastLevel = "good" | "low" | "poor";

/** 4.5 and above is good, 3 up to 4.5 is low, below 3 is poor. Null when the text is not a hex colour. */
export function contrastLevel(input: string): ContrastLevel | null {
  const ratio = contrastOnWhite(input);
  if (ratio === null) return null;
  if (ratio >= CONTRAST_GOOD) return "good";
  return ratio >= CONTRAST_LOW ? "low" : "poor";
}

/** Black or white, whichever reads better on the colour (for a mark drawn on a swatch). */
export function readableInk(input: string): "#FFFFFF" | "#000000" {
  const ratio = contrastRatio(input, "#FFFFFF");
  return ratio !== null && ratio >= CONTRAST_GOOD ? "#FFFFFF" : "#000000";
}
