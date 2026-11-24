import type { PDFFont } from "pdf-lib";

/**
 * Measuring and encoding text with an embedded font runs fontkit's full OpenType layout (GSUB/GPOS lookups) on every
 * call, which costs far more than everything else the renderer does. A long letter asks for the same strings over and
 * over (every candidate line while wrapping, then the finished line again to align, justify and draw it, and again on
 * every keystroke), so the calls are memoized. A cached answer is the exact value the font returned the first time, so
 * nothing printed changes; only the repeat work disappears.
 */

type Encoded = ReturnType<PDFFont["encodeText"]>;

/**
 * What one layout of a string tells, per font program and shared by every render of that font: its advance width at a
 * size of 1000 (size independent: pdf-lib's width is that sum times `size / 1000`), or `null` when the font cannot lay
 * the string out (the same condition under which `encodeText` throws).
 */
export type MetricStore = { metrics: Map<string, number | null> };

/** Past this many cached strings the store is emptied rather than grown, so a long session cannot hold unbounded memory. */
export const MAX_CACHED_STRINGS = 400_000;

const stores = new Map<string, MetricStore>();
const fingerprints = new WeakMap<Uint8Array, string>();

/**
 * A fingerprint of a font file: its length and a 64-bit hash of every byte (a few milliseconds for the 0.9 MB Inter),
 * so two renders that load the same file into different arrays share their measurements.
 */
export function fontFingerprint(bytes: Uint8Array): string {
  const known = fingerprints.get(bytes);
  if (known) return known;
  let h1 = 0xdeadbeef,
    h2 = 0x41c6ce57;
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i]!;
    h1 = Math.imul(h1 ^ byte, 2654435761);
    h2 = Math.imul(h2 ^ byte, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const value = `${bytes.length}:${(h2 >>> 0).toString(16)}${(h1 >>> 0).toString(16)}`;
  fingerprints.set(bytes, value);
  return value;
}

/** The metric store for a font file, created on first use. */
export function metricStoreFor(bytes: Uint8Array): MetricStore {
  const key = fontFingerprint(bytes);
  let store = stores.get(key);
  if (!store) {
    store = { metrics: new Map() };
    stores.set(key, store);
  }
  return store;
}

/** Empties every shared store (tests, or a caller that wants nothing retained). */
export function clearFontMemo(): void {
  stores.clear();
}

/** How many real layout calls the memo let through: a probe for tests (a repeated string must not add to it). */
export const fontMemoStats = { metricLayouts: 0, encodeLayouts: 0 };

/** One layout of `text`, remembered for every render of this font: its width at size 1000, or `null` if it cannot be laid out. */
function metricOf(
  text: string,
  store: MetricStore,
  measure1000: (text: string) => number,
): number | null {
  const known = store.metrics.get(text);
  if (known !== undefined) return known;
  if (store.metrics.size >= MAX_CACHED_STRINGS) store.metrics.clear();
  fontMemoStats.metricLayouts++;
  let value: number | null;
  try {
    value = measure1000(text);
  } catch {
    value = null;
  }
  store.metrics.set(text, value);
  return value;
}

const measurers = new WeakMap<PDFFont, (text: string) => number | null>();

/**
 * True when the font can encode the string (`encodeText` would not throw). Both come from the same fontkit layout, so a
 * string already measured is already answered; the renderer asks this for every string before it measures or draws it.
 */
export function canEncode(font: PDFFont, value: string): boolean {
  const measure = measurers.get(font);
  if (!measure) {
    try {
      font.encodeText(value);
      return true;
    } catch {
      return false;
    }
  }
  return measure(value) !== null;
}

/**
 * Replaces `widthOfTextAtSize` and `encodeText` of one embedded font with memoized versions.
 *
 * - Widths (and whether a string lays out at all) depend only on the font program and the string, so they live in
 *   `store` and survive the render. The width at any size is the stored width at 1000 times `size / 1000`, the very
 *   expression pdf-lib evaluates, so it is bit-for-bit what the font returns.
 * - An encoded string (glyph ids) is remembered for this render only, never shared. Encoding is not a pure lookup:
 *   fontkit records the code points of every glyph it lays out, and the embedded font's ToUnicode map (what makes the
 *   text copyable and searchable) is built from exactly that record, so each document must lay out its own text. A
 *   subset also renumbers glyphs and notes which ones the file keeps. A string the font cannot encode remembers its
 *   error and throws it again, as the font would.
 */
export function memoizeFont(font: PDFFont, store: MetricStore): void {
  const width = font.widthOfTextAtSize.bind(font);
  const encode = font.encodeText.bind(font);
  const encoded = new Map<string, { value: Encoded } | { error: unknown }>();
  const measure = (text: string) => metricOf(text, store, (t) => width(t, 1000));
  measurers.set(font, measure);
  font.widthOfTextAtSize = (text: string, size: number): number => {
    if (typeof text !== "string" || typeof size !== "number") return width(text, size);
    const total = measure(text);
    // A string that cannot be laid out fails here exactly as it does inside the font.
    if (total === null) return width(text, size);
    return total * (size / 1000);
  };
  font.encodeText = (text: string): Encoded => {
    const hit = encoded.get(text);
    if (hit) {
      if ("error" in hit) throw hit.error;
      return hit.value;
    }
    fontMemoStats.encodeLayouts++;
    try {
      const value = encode(text);
      encoded.set(text, { value });
      return value;
    } catch (error) {
      encoded.set(text, { error });
      throw error;
    }
  };
}
