import type { PDFDocument, PDFFont } from "pdf-lib";

/**
 * Measuring and encoding text with an embedded font runs fontkit's full OpenType layout (GSUB/GPOS lookups) on every
 * call, which costs far more than everything else the renderer does. A long letter asks for the same strings over and
 * over (every candidate line while wrapping, then the finished line again to align, justify and draw it, and again on
 * every keystroke), so the calls are memoized. A cached answer is the exact value the font returned the first time, so
 * nothing printed changes; only the repeat work disappears.
 */

type Encoded = ReturnType<PDFFont["encodeText"]>;

/** The part of a fontkit font the memo touches (reached through the embedder of an embedded `PDFFont`). */
type FontkitLike = {
  getGlyph: (id: number, codePoints?: number[]) => unknown;
  layout: (text: string, features?: unknown) => { glyphs: { advanceWidth: number }[] };
  /** The font file's stream, and the stream of one table (a WOFF table is inflated into a new stream on every call). */
  stream?: unknown;
  _getTableStream?: (tag: string) => unknown;
};
/** A decoded table stream as fontkit's restructure library makes it (`new DecodeStream(buffer)`). */
type TableStream = { buffer: unknown; constructor: new (buffer: unknown) => unknown };
type EmbedderLike = {
  font?: FontkitLike;
  fontFeatures?: unknown;
  scale?: number;
  subset?: unknown;
  computeWidths?: () => unknown;
};

/**
 * What one layout of a string tells, per font program and shared by every render of that font:
 * - `width`: its advance width at a size of 1000 (size independent: pdf-lib's width is that sum times `size / 1000`), or
 *   `null` when the font cannot lay the string out (the same condition under which `encodeText` throws);
 * - `hex`: the string encoded for a WHOLE-FILE embedded font, where the encoding is the glyph ids and nothing else
 *   (absent for a subset font, whose ids depend on the document, and for a string the font cannot encode);
 * - `glyphs`: the glyph objects the layout created inside the fontkit font, flat `[id, count, ...codePoints]` in the order
 *   the layout first asked for them (see `recordLayout`).
 */
export type LaidOut = {
  width: number | null;
  hex?: Encoded;
  glyphs: Int32Array;
};
export type MetricStore = {
  metrics: Map<string, LaidOut>;
  /** The inflated tables of a WOFF font (by tag), shared by every render of the file (see `shareInflatedTables`). */
  tables: Map<string, { stream: TableStream; buffer: unknown }>;
  /** The `W` array (glyph advance widths) of a whole-file embedding of this font: a function of the font file alone. */
  widths?: unknown;
};

/**
 * Past this many cached strings the store is emptied rather than grown, so a long session cannot hold unbounded memory
 * (an entry holds the encoded string and the glyphs it touched: a few hundred bytes).
 */
export const MAX_CACHED_STRINGS = 60_000;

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
    store = { metrics: new Map(), tables: new Map() };
    stores.set(key, store);
  }
  return store;
}

/** Empties every shared store (tests, or a caller that wants nothing retained). */
export function clearFontMemo(): void {
  stores.clear();
}

/**
 * How many real layout calls the memo let through (a probe for tests: a repeated string must not add to it).
 * `metricLayouts` counts strings laid out for real (one layout also yields the encoding of a whole-file font);
 * `encodeLayouts` counts the encodings of a subset font, which are per document and never shared.
 */
export const fontMemoStats = { metricLayouts: 0, encodeLayouts: 0, inflatedTables: 0 };

/**
 * Runs `run` (one fontkit layout of a string, however it is reached) and records two things about it.
 *
 * - The glyph run fontkit returned, so the width can be read from the layout that made the encoding instead of laying
 *   the string out a second time.
 * - The glyph objects fontkit created meanwhile. fontkit keeps one glyph object per glyph id, created by whichever lookup
 *   reaches the id first, with the code points of that lookup (`getGlyph(id, codePoints)`); an embedded font's ToUnicode
 *   map is built from those objects. So the layout of a string has a side effect that outlives it, and a document that
 *   takes the answer from memory must still cause it: `replayGlyphs` makes the same `getGlyph` calls, in the same order,
 *   so the document's ToUnicode map is what a real layout would have written. A repeated call for an id the string
 *   already asked for is a no-op in any state and is not recorded.
 */
function recordLayout<T>(
  fontkit: FontkitLike | undefined,
  run: () => T,
): { value: T; glyphs: Int32Array; laidOut: { glyphs: { advanceWidth: number }[] } | undefined } {
  if (!fontkit) return { value: run(), glyphs: new Int32Array(0), laidOut: undefined };
  const flat: number[] = [];
  const asked = new Set<number>();
  let laidOut: { glyphs: { advanceWidth: number }[] } | undefined;
  const getGlyph = fontkit.getGlyph;
  const layout = fontkit.layout;
  fontkit.getGlyph = function (id: number, codePoints?: number[]) {
    if (!asked.has(id)) {
      asked.add(id);
      flat.push(id, codePoints ? codePoints.length : 0);
      if (codePoints) for (const codePoint of codePoints) flat.push(codePoint);
    }
    return getGlyph.call(fontkit, id, codePoints);
  };
  fontkit.layout = function (text: string, features?: unknown) {
    laidOut = layout.call(fontkit, text, features);
    return laidOut!;
  };
  try {
    return { value: run(), glyphs: Int32Array.from(flat), laidOut };
  } finally {
    // Both wrappers are own properties shadowing the prototype's methods: dropping them restores fontkit as it was.
    delete (fontkit as { getGlyph?: unknown }).getGlyph;
    delete (fontkit as { layout?: unknown }).layout;
    if (fontkit.getGlyph !== getGlyph) fontkit.getGlyph = getGlyph;
    if (fontkit.layout !== layout) fontkit.layout = layout;
  }
}

/** Makes the `getGlyph` calls a layout of a string made (see `recordLayout`). */
function replayGlyphs(fontkit: FontkitLike, glyphs: Int32Array): void {
  for (let at = 0; at < glyphs.length; ) {
    const id = glyphs[at]!;
    const count = glyphs[at + 1]!;
    fontkit.getGlyph(id, count ? Array.from(glyphs.subarray(at + 2, at + 2 + count)) : undefined);
    at += 2 + count;
  }
}

/**
 * A WOFF table is zlib-compressed, and fontkit inflates it again on EVERY request for its stream: reading one glyph's
 * outline asks for the whole `glyf` table, so embedding the bold WOFF subset (which reads the outline of every glyph it
 * keeps) spent more than 100 ms inflating the same table again and again. The inflated table is a pure function of the
 * file, so it is inflated once and every request (in this and later renders) gets a fresh stream over the same bytes:
 * what fontkit would have returned, minus the repeated work. A table stored uncompressed is the font's own stream and is
 * left alone.
 */
function shareInflatedTables(fontkit: FontkitLike, store: MetricStore): void {
  const original = fontkit._getTableStream;
  if (typeof original !== "function") return;
  fontkit._getTableStream = function (tag: string) {
    const shared = store.tables.get(tag);
    if (shared) return new shared.stream.constructor(shared.buffer);
    const stream = original.call(fontkit, tag) as TableStream | null;
    if (stream && stream !== fontkit.stream && stream.buffer !== undefined && typeof stream.constructor === "function") {
      fontMemoStats.inflatedTables++;
      store.tables.set(tag, { stream, buffer: stream.buffer });
    }
    return stream;
  };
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
 * - One fontkit layout of a string answers everything the font can say about it, and lives in `store`, shared by every
 *   render of that font file: whether it lays out at all, its width (the stored width at 1000 times `size / 1000`, the
 *   very expression pdf-lib evaluates, so it is bit-for-bit what the font returns) and, for a whole-file font, its
 *   encoding (the glyph ids). Measuring then drawing a string, and drawing it again in the next render, lay it out once.
 * - A subset font numbers its glyphs per document and notes which ones the file keeps, so an encoded string is
 *   remembered for this render only, never shared. A string the font cannot encode remembers its error and throws it
 *   again, as the font would.
 * - A document that takes an answer from memory repeats the glyph creations its layout made in its own fontkit font
 *   (`recordLayout`), so the ToUnicode map is the one a real layout would have written.
 */
export function memoizeFont(font: PDFFont, store: MetricStore): void {
  const width = font.widthOfTextAtSize.bind(font);
  const encode = font.encodeText.bind(font);
  const embedder = (font as unknown as { embedder?: EmbedderLike }).embedder;
  const fontkit =
    embedder?.font && typeof embedder.font.getGlyph === "function" && typeof embedder.font.layout === "function"
      ? embedder.font
      : undefined;
  if (fontkit) shareInflatedTables(fontkit, store);
  const scale = embedder?.scale;
  const wholeFile = !!fontkit && !embedder?.subset && typeof scale === "number";
  if (wholeFile && typeof embedder?.computeWidths === "function") {
    // The `W` array lists the advance of every glyph the file maps (not just the ones this document draws), and reading
    // 2,900 glyph metrics is about 12 ms: it depends on the font file alone, so the first document computes it for all.
    const compute = embedder.computeWidths.bind(embedder);
    embedder.computeWidths = () => (store.widths ??= compute());
  }
  /** Strings whose glyph creations this document has already made (by a real layout or a replay). */
  const done = new Set<string>();
  const encoded = new Map<string, { value: Encoded } | { error: unknown }>();

  const lookup = (text: string): LaidOut => {
    const known = store.metrics.get(text);
    if (known) {
      if (!done.has(text)) {
        done.add(text);
        if (fontkit) replayGlyphs(fontkit, known.glyphs);
      }
      // An entry made by a subset font (width only) read by a whole-file one: encode it now.
      if (wholeFile && known.width !== null && known.hex === undefined) {
        fontMemoStats.metricLayouts++;
        known.hex = encode(text);
      }
      return known;
    }
    if (store.metrics.size >= MAX_CACHED_STRINGS) store.metrics.clear();
    fontMemoStats.metricLayouts++;
    let entry: LaidOut;
    if (wholeFile) {
      // Encoding a whole-file font has no side effect of its own, so it is taken with the measurement, from ONE layout:
      // the width is the sum pdf-lib's `widthOfTextAtSize` computes over the same glyph run (same terms, same order, and
      // the factor `size / 1000` is 1 at size 1000).
      const laid = recordLayout(fontkit, () => {
        try {
          return encode(text);
        } catch {
          return undefined;
        }
      });
      entry = { width: null, glyphs: laid.glyphs };
      if (laid.value !== undefined) {
        entry.hex = laid.value;
        if (laid.laidOut) {
          let total = 0;
          for (const glyph of laid.laidOut.glyphs) total += glyph.advanceWidth * scale!;
          entry.width = total * (1000 / 1000);
        } else entry.width = width(text, 1000);
      }
    } else {
      const laid = recordLayout(fontkit, () => {
        try {
          return width(text, 1000);
        } catch {
          return null;
        }
      });
      entry = { width: laid.value, glyphs: laid.glyphs };
    }
    done.add(text);
    store.metrics.set(text, entry);
    return entry;
  };
  const measure = (text: string) => lookup(text).width;
  measurers.set(font, measure);
  font.widthOfTextAtSize = (text: string, size: number): number => {
    if (typeof text !== "string" || typeof size !== "number") return width(text, size);
    const total = measure(text);
    // A string that cannot be laid out fails here exactly as it does inside the font.
    if (total === null) return width(text, size);
    return total * (size / 1000);
  };
  font.encodeText = (text: string): Encoded => {
    if (wholeFile) {
      const entry = lookup(text);
      if (entry.hex !== undefined) return entry.hex;
      // A string the font cannot encode: its own error.
      return encode(text);
    }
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

/* ------------------------------------------------------- embedded font streams */

/**
 * pdf-lib deflates a whole-file embedded font (0.9 MB for Inter, about 120 ms) every time a document is saved. Deflate is
 * a pure function of the bytes (pako gives the same output for the same input), so the finished stream is remembered per
 * font file and handed to the next document, which then writes exactly the bytes it would have computed.
 */
const MAX_DEFLATED_FONTS = 4;
const deflatedFonts = new Map<string, Uint8Array>();

/** Test probe: how many font streams were deflated for real, and how many were answered from memory. */
export const fontStreamStats = { deflated: 0, reused: 0 };

/**
 * The ToUnicode map of a whole-file embedded font lists every glyph the file maps (about 60 KB of text, 8 to 11 ms to
 * deflate), and it is the same text in every render that laid out the same strings, so its deflate is remembered too,
 * by the text itself (the key is the whole string: a different map can never get another's bytes).
 */
const MAX_DEFLATED_CMAPS = 12;
const MIN_CMAP_CHARS = 2_000;
const deflatedCmaps = new Map<string, Uint8Array>();

/** Test probe: the same for ToUnicode maps. */
export const cmapStreamStats = { deflated: 0, reused: 0 };

/** Forgets every remembered deflated font and map (tests). */
export function clearDeflatedFontStreams(): void {
  deflatedFonts.clear();
  deflatedCmaps.clear();
}

/**
 * Makes `doc` reuse an earlier deflate of the whole-file fonts in `fonts` (the very arrays passed to `embedFont` with
 * `subset: false`, which pdf-lib hands to `flateStream` untouched). Any other stream (page content, ToUnicode maps, a
 * subset font program, which is a new array) goes through pdf-lib unchanged.
 */
export function reuseDeflatedFontStreams(
  doc: PDFDocument,
  fonts: readonly (Uint8Array | undefined)[],
): void {
  const wholeFiles = new Set<Uint8Array>();
  for (const bytes of fonts) if (bytes) wholeFiles.add(bytes);
  if (!wholeFiles.size) return;
  const context = doc.context;
  const flate = context.flateStream.bind(context);
  context.flateStream = (contents, dict) => {
    if (typeof contents === "string") {
      // Only a ToUnicode map is long text; every other string stream goes through pdf-lib unchanged.
      if (contents.length < MIN_CMAP_CHARS || !contents.startsWith("/CIDInit")) return flate(contents, dict);
      const known = deflatedCmaps.get(contents);
      if (known) {
        cmapStreamStats.reused++;
        return context.stream(known, { ...dict, Filter: "FlateDecode" });
      }
      cmapStreamStats.deflated++;
      const stream = flate(contents, dict);
      if (deflatedCmaps.size >= MAX_DEFLATED_CMAPS) deflatedCmaps.clear();
      deflatedCmaps.set(contents, stream.contents);
      return stream;
    }
    if (!wholeFiles.has(contents)) return flate(contents, dict);
    const key = fontFingerprint(contents);
    const known = deflatedFonts.get(key);
    if (known) {
      fontStreamStats.reused++;
      // What `flateStream` does after deflating: a raw stream with the FlateDecode filter.
      return context.stream(known, { ...dict, Filter: "FlateDecode" });
    }
    fontStreamStats.deflated++;
    const stream = flate(contents, dict);
    if (deflatedFonts.size >= MAX_DEFLATED_FONTS) deflatedFonts.clear();
    deflatedFonts.set(key, stream.contents);
    return stream;
  };
}
