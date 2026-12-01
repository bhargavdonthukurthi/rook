import { breakWord } from "./table-layout";

/**
 * Pure layout of styled runs: word wrap across runs with per-run measurement. No PDF here, so it is unit-testable and
 * the renderer only has to draw what this returns.
 */

/** Heading sizes in points for `heading` 1 to 4 (design sizes: the renderer scales them by the base font size). */
export const HEADING_SIZES = [18, 15, 13, 11] as const;
/** Space above (skipped at the top of a page) and below a heading, in points. Plain paragraphs keep their 8 pt below. */
export const HEADING_SPACE_BEFORE = 6;
export const HEADING_SPACE_AFTER = 4;
/** Indent of every list level, in points. */
export const LIST_INDENT = 14;
/** Italic has no font face: the regular (or bold) face is skewed by this angle and measured unskewed. */
export const ITALIC_SKEW_DEGREES = 12;
/** Underline offset below the baseline and thickness, as fractions of the font size (thickness is at least 0.4 pt). */
export const UNDERLINE_OFFSET = 0.12;
export const UNDERLINE_THICKNESS = 0.05;

export type Piece = {
  text: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
};
export type RichLine = {
  pieces: Piece[];
  width: number;
  /** False for the last line of the paragraph (or before an explicit line break): justify never stretches it. */
  stretch: boolean;
};
/** Width of a piece's text at the block's font size (italic is measured with the upright face). */
export type PieceMeasure = (text: string, bold: boolean, italic?: boolean) => number;

const sameStyle = (a: Piece, b: Piece) =>
  a.bold === b.bold && a.italic === b.italic && a.underline === b.underline;

/** Appends text to a piece list, merging into the last piece when the style is the same. */
function append(list: Piece[], text: string, style: Piece) {
  if (!text) return;
  const last = list.at(-1);
  if (last && sameStyle(last, style))
    list[list.length - 1] = { ...last, text: last.text + text };
  else list.push({ ...style, text });
}
function joined(...parts: Piece[][]): Piece[] {
  const out: Piece[] = [];
  for (const part of parts)
    for (const piece of part) append(out, piece.text, piece);
  return out;
}
/** The pieces of one line without the white space at either end (empty pieces dropped). */
function trimmedLine(pieces: Piece[]): Piece[] {
  const out = pieces.map((p) => ({ ...p }));
  for (;;) {
    const first = out[0];
    if (!first) break;
    first.text = first.text.trimStart();
    if (first.text) break;
    out.shift();
  }
  for (;;) {
    const last = out.at(-1);
    if (!last) break;
    last.text = last.text.trimEnd();
    if (last.text) break;
    out.pop();
  }
  return out;
}

type Word = { pieces: Piece[]; gap: Piece | null };

/** The words of one hard line; `gap` is the style of the first space before the word (null for the first word). */
function wordsOf(pieces: Piece[]): Word[] {
  const words: Word[] = [];
  let current: Piece[] = [];
  let gap: Piece | null = null;
  let pendingGap: Piece | null = null;
  const finish = () => {
    if (!current.length) return;
    words.push({ pieces: current, gap: words.length ? gap : null });
    current = [];
  };
  for (const piece of pieces)
    for (const chunk of piece.text.split(/(\s+)/)) {
      if (!chunk) continue;
      if (/^\s+$/.test(chunk)) {
        finish();
        pendingGap ??= piece;
      } else {
        if (!current.length) {
          gap = pendingGap;
          pendingGap = null;
        }
        append(current, chunk, piece);
      }
    }
  finish();
  return words;
}

/**
 * Wraps styled pieces into lines no wider than `width`. Same rules as `wrapText`: a literal "/n" or "\n" and a real line
 * feed start a new line, each line is trimmed, words split at white space, a line breaks before the word that does not
 * fit, and with `breakLong` a word wider than the line is broken by character. A paragraph of one style therefore wraps
 * exactly as `wrapText` would wrap its text.
 */
export function layoutRuns(
  source: Piece[],
  width: number,
  measure: PieceMeasure,
  breakLong = true,
): RichLine[] {
  const widthOf = (pieces: Piece[]) =>
    pieces.reduce((sum, p) => sum + measure(p.text, p.bold, p.italic), 0);
  // Hard lines: split every piece at line feeds (the "/n" and "\n" spellings count, as in `normalizeCanonical`).
  const hard: Piece[][] = [[]];
  for (const piece of source) {
    const parts = piece.text
      .replaceAll("/n", "\n")
      .replaceAll("\\n", "\n")
      .split("\n");
    parts.forEach((part, i) => {
      if (i > 0) hard.push([]);
      append(hard.at(-1)!, part, piece);
    });
  }
  const result: RichLine[] = [];
  for (const line of hard) {
    const words = wordsOf(trimmedLine(line));
    const lines: Piece[][] = [];
    let current: Piece[] = [];
    for (const word of words) {
      if (breakLong && widthOf(word.pieces) > width) {
        const parts = breakStyled(word.pieces, width, measure);
        if (current.length) lines.push(current);
        lines.push(...parts.slice(0, -1));
        current = parts.at(-1)!;
        continue;
      }
      const candidate = current.length
        ? joined(
            current,
            [{ ...(word.gap ?? word.pieces[0]!), text: " " }],
            word.pieces,
          )
        : word.pieces;
      if (current.length && widthOf(candidate) > width) {
        lines.push(current);
        current = word.pieces;
      } else current = candidate;
    }
    lines.push(current);
    lines.forEach((pieces, i) =>
      result.push({
        pieces,
        width: widthOf(pieces),
        stretch: i < lines.length - 1,
      }),
    );
  }
  return result;
}

/** A word wider than the line, broken by character (the widest prefix that fits); keeps every character's style. */
function breakStyled(
  word: Piece[],
  width: number,
  measure: PieceMeasure,
): Piece[][] {
  if (word.length === 1) {
    const only = word[0]!;
    return breakWord(
      only.text,
      width,
      0,
      (t, _size, b) => measure(t, !!b, only.italic),
      only.bold,
    ).map((part) => [{ ...only, text: part }]);
  }
  const widthOf = (pieces: Piece[]) =>
    pieces.reduce((sum, p) => sum + measure(p.text, p.bold, p.italic), 0);
  const parts: Piece[][] = [];
  let current: Piece[] = [];
  for (const piece of word)
    for (const ch of Array.from(piece.text)) {
      const next = joined(current, [{ ...piece, text: ch }]);
      if (current.length && widthOf(next) > width) {
        parts.push(current);
        current = [{ ...piece, text: ch }];
      } else current = next;
    }
  parts.push(current);
  return parts;
}
