/**
 * Rich text of a canvas block (`contentHtml`) as the plain lines the PDF engine prints. The engine draws one font per
 * line, so only the structure survives: paragraphs, line breaks, bullet / numbered list items and headings (bold).
 * Inline bold keeps a line bold only when the whole line is bold. Every other tag is dropped, and the content of
 * `script` / `style` is discarded. There is no DOM here, so the same code runs in the browser, a worker and tests.
 */

import type { PdfRichText, PdfRun } from "../../../document-engine/types";
import { resolveVariables, type VariableContext } from "./variables";

export interface HtmlLine {
  text: string;
  bold: boolean;
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "-",
  mdash: "-",
  hellip: "...",
  bull: "•",
};

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body[0] === "#") {
      const code =
        body[1]?.toLowerCase() === "x"
          ? parseInt(body.slice(2), 16)
          : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000
        ? String.fromCodePoint(code)
        : whole;
    }
    return ENTITIES[body.toLowerCase()] ?? whole;
  });
}

const BLOCK_TAGS = new Set([
  "p",
  "div",
  "li",
  "ul",
  "ol",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "blockquote",
  "tr",
]);
const HEADINGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);
const BOLD_TAGS = new Set(["strong", "b"]);
const DROPPED_TAGS = new Set(["script", "style"]);

type Segment = { text: string; bold: boolean };

export function htmlToLines(html: string): HtmlLine[] {
  const lines: HtmlLine[] = [];
  if (!html) return lines;
  if (!/<[a-z!/]/i.test(html)) {
    // Plain text keeps the line breaks it was typed with.
    for (const raw of decode(html).split(/\r?\n/)) {
      const text = raw.replace(/\s+/g, " ").trim();
      if (text) lines.push({ text, bold: false });
    }
    return lines;
  }

  let segments: Segment[] = [];
  let boldDepth = 0;
  let headingDepth = 0;
  let dropDepth = 0;
  const lists: { ordered: boolean; n: number }[] = [];
  let pendingPrefix = "";

  const flush = () => {
    const text = segments
      .map((s) => s.text)
      .join("")
      .replace(/\s+/g, " ")
      .trim();
    const visible = segments.filter((s) => s.text.trim());
    const bold = visible.length > 0 && visible.every((s) => s.bold);
    segments = [];
    if (!text) {
      pendingPrefix = "";
      return;
    }
    lines.push({ text: pendingPrefix + text, bold });
    pendingPrefix = "";
  };

  const tokens = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b[^>]*?(\/?)>|<!--[\s\S]*?-->|([^<]+|<)/g;
  for (const match of html.matchAll(tokens)) {
    const [, closing, rawName, , text] = match;
    if (text !== undefined) {
      if (dropDepth === 0 && text !== "<")
        segments.push({
          text: decode(text),
          bold: boldDepth > 0 || headingDepth > 0,
        });
      continue;
    }
    if (!rawName) continue;
    const name = rawName.toLowerCase();
    const isClose = closing === "/";
    if (DROPPED_TAGS.has(name)) {
      dropDepth = Math.max(0, dropDepth + (isClose ? -1 : 1));
      continue;
    }
    if (dropDepth > 0) continue;
    if (name === "br") {
      flush();
      continue;
    }
    if (BOLD_TAGS.has(name)) {
      boldDepth = Math.max(0, boldDepth + (isClose ? -1 : 1));
      continue;
    }
    if (!BLOCK_TAGS.has(name)) continue;
    flush();
    if (HEADINGS.has(name)) headingDepth = Math.max(0, headingDepth + (isClose ? -1 : 1));
    if (name === "ul" || name === "ol") {
      if (isClose) lists.pop();
      else lists.push({ ordered: name === "ol", n: 0 });
    }
    if (name === "li" && !isClose) {
      const list = lists.at(-1);
      if (list) {
        list.n += 1;
        pendingPrefix = list.ordered ? `${list.n}. ` : "• ";
      } else pendingPrefix = "• ";
    }
  }
  flush();
  return lines;
}

/* ------------------------------------------------------------------ rich blocks */

/**
 * Rich text as the engine's styled paragraphs. The HTML it reads is the editor's contract: p, br, strong, b, em, i, u,
 * ul, ol, li (nested), h1-h4, span (no meaning), and `style="text-align:left|center|right|justify"` on p, h1-h4 and li.
 * Nothing else has a meaning and nothing throws: unknown tags and other attributes are ignored, h5/h6 print as h4,
 * div/blockquote/tr only separate paragraphs, and unclosed or stray tags are tolerated. Text outside any tag is plain
 * text whose line breaks are kept. `<br>` (Tiptap's Shift+Enter) is a tight line break: a new line in the SAME paragraph
 * with no paragraph spacing, carried as a line feed inside a run; a `<br>` at either end of a paragraph is ignored.
 * Only `<p>` and the other block tags start a new paragraph.
 * `{{key}}` merge fields are resolved from `ctx` across run boundaries; an unknown key stays as typed.
 */

type Align = NonNullable<PdfRichText["align"]>;
type Seg = { text: string; bold: boolean; italic: boolean; underline: boolean };
type Entry = {
  tag: string;
  align?: Align;
  heading?: PdfRichText["heading"];
  /** ul / ol: items counted so far. */
  count?: number;
  ordered?: boolean;
  /** li: its marker is still to be printed, and its place in the list. */
  pending?: boolean;
  level?: number;
  index?: number;
};

const RICH_BLOCK_TAGS = new Set(["p", "div", "blockquote", "tr"]);
/** What a `<br>` leaves in a run: the engine breaks the line there without ending the paragraph. */
const LINE_BREAK = "\n";

const ALIGN_DECLARATION =
  /(?:^|;)\s*text-align\s*:\s*(left|center|right|justify)\s*(?:;|$)/i;

function alignOf(attributes: string): Align | undefined {
  const style = /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attributes);
  const value = style?.[1] ?? style?.[2];
  return value
    ? (ALIGN_DECLARATION.exec(decode(value))?.[1]?.toLowerCase() as
        | Align
        | undefined)
    : undefined;
}

type Token =
  | { kind: "text"; text: string }
  | { kind: "tag"; name: string; closing: boolean; attributes: string };

/** Tags and text of the markup, scanned by hand so a stray "<" or an unclosed quote can never hang or throw. */
function* scan(html: string): Generator<Token> {
  let at = 0;
  while (at < html.length) {
    const lt = html.indexOf("<", at);
    if (lt < 0) {
      yield { kind: "text", text: html.slice(at) };
      return;
    }
    if (lt > at) yield { kind: "text", text: html.slice(at, lt) };
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      at = end < 0 ? html.length : end + 3;
      continue;
    }
    const head = /^<(\/?)([a-zA-Z][a-zA-Z0-9]*)/.exec(html.slice(lt, lt + 40));
    if (!head) {
      // A stray "<" (or `<!doctype>`): skipped, the text after it is kept.
      at = lt + 1;
      continue;
    }
    let end = lt + head[0].length;
    let quote = "";
    for (; end < html.length; end++) {
      const ch = html[end]!;
      if (quote) {
        if (ch === quote) quote = "";
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === ">") break;
    }
    if (end >= html.length) {
      // Unterminated tag: drop the "<" and read the rest as text.
      at = lt + 1;
      continue;
    }
    yield {
      kind: "tag",
      name: head[2]!.toLowerCase(),
      closing: head[1] === "/",
      attributes: html.slice(lt + head[0].length, end),
    };
    at = end + 1;
  }
}

/** Segments to runs: white space collapsed (across run boundaries), both ends trimmed, same-style neighbours merged. */
function toRuns(segs: Seg[]): PdfRun[] {
  const out: Seg[] = [];
  for (const seg of segs) {
    // A `<br>` is the only segment that carries a line feed (source text is collapsed when it is read): it is a
    // tight line break, so the spaces before it go, a break at the very start is dropped, and it stays in the run
    // before it whatever that run's style.
    if (seg.text === LINE_BREAK) {
      while (out.length) {
        const before = out.at(-1)!;
        before.text = before.text.replace(/ +$/, "");
        if (before.text) break;
        out.pop();
      }
      if (out.length) out.at(-1)!.text += LINE_BREAK;
      continue;
    }
    let value = seg.text.replace(/\s+/g, " ");
    const last = out.at(-1);
    if (
      value.startsWith(" ") &&
      (!last || last.text.endsWith(" ") || last.text.endsWith(LINE_BREAK))
    )
      value = value.slice(1);
    if (!value) continue;
    if (
      last &&
      last.bold === seg.bold &&
      last.italic === seg.italic &&
      last.underline === seg.underline
    )
      last.text += value;
    else out.push({ ...seg, text: value });
  }
  while (out.length) {
    const last = out.at(-1)!;
    last.text = last.text.trimEnd();
    if (last.text) break;
    out.pop();
  }
  return out.map((seg) => ({
    text: seg.text,
    ...(seg.bold ? { bold: true } : {}),
    ...(seg.italic ? { italic: true } : {}),
    ...(seg.underline ? { underline: true } : {}),
  }));
}

/** Merge fields resolved on the paragraph as a whole, so a field split by a style change still resolves. */
function resolveRuns(runs: PdfRun[], ctx: VariableContext): PdfRun[] {
  const full = runs.map((run) => run.text).join("");
  if (!full.includes("{{")) return runs;
  const owner: number[] = [];
  runs.forEach((run, i) => {
    for (let k = 0; k < run.text.length; k++) owner.push(i);
  });
  const out: PdfRun[] = [];
  const add = (index: number, value: string) => {
    if (!value) return;
    const run = runs[index]!;
    const last = out.at(-1);
    if (
      last &&
      !last.bold === !run.bold &&
      !last.italic === !run.italic &&
      !last.underline === !run.underline
    )
      last.text += value;
    else out.push({ ...run, text: value });
  };
  const copy = (from: number, to: number) => {
    for (let i = from; i < to; ) {
      let j = i;
      while (j < to && owner[j] === owner[i]) j++;
      add(owner[i]!, full.slice(i, j));
      i = j;
    }
  };
  let cursor = 0;
  for (const match of full.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)) {
    copy(cursor, match.index);
    add(owner[match.index]!, resolveVariables(match[0], ctx));
    cursor = match.index + match[0].length;
  }
  copy(cursor, full.length);
  return out;
}

export function htmlToRichBlocks(
  html: string,
  ctx: VariableContext = {},
): PdfRichText[] {
  const blocks: PdfRichText[] = [];
  if (!html) return blocks;
  const emit = (
    runs: PdfRun[],
    extra: Omit<PdfRichText, "type" | "runs"> = {},
  ) => {
    // Blank paragraphs are dropped before merge fields resolve (a field that resolves to nothing keeps its paragraph).
    if (runs.some((run) => run.text.trim()))
      blocks.push({ type: "rich", runs: resolveRuns(runs, ctx), ...extra });
  };
  if (!/<[a-z!/]/i.test(html)) {
    for (const raw of decode(html).split(/\r?\n/))
      emit(
        toRuns([{ text: raw, bold: false, italic: false, underline: false }]),
      );
    return blocks;
  }

  let segs: Seg[] = [];
  let bold = 0,
    italic = 0,
    underline = 0,
    drop = 0;
  const stack: Entry[] = [];
  const lastEntry = (test: (entry: Entry) => boolean) => {
    for (let i = stack.length - 1; i >= 0; i--) if (test(stack[i]!)) return stack[i];
    return undefined;
  };
  const innermost = <K extends keyof Entry>(key: K) =>
    lastEntry((entry) => entry[key] !== undefined)?.[key];

  const flush = () => {
    const runs = toRuns(segs);
    segs = [];
    if (!runs.some((run) => run.text.trim())) return;
    const extra: Omit<PdfRichText, "type" | "runs"> = {};
    const align = innermost("align");
    if (align) extra.align = align;
    const heading = innermost("heading");
    if (heading) {
      extra.heading = heading;
      extra.keepWithNext = true;
    }
    const item = lastEntry((entry) => entry.tag === "li");
    if (item && !heading) {
      extra.list = {
        type: item.ordered ? "number" : "bullet",
        level: item.level ?? 0,
        ...(item.ordered ? { index: item.index } : {}),
        ...(item.pending ? {} : { continued: true }),
      };
      item.pending = false;
    }
    emit(runs, extra);
  };
  /** Closing a tag ends everything opened inside it (an unclosed inner tag cannot swallow the rest). */
  const close = (name: string) => {
    for (let i = stack.length - 1; i >= 0; i--)
      if (stack[i]!.tag === name) {
        stack.length = i;
        return;
      }
  };

  for (const token of scan(html)) {
    if (token.kind === "text") {
      if (!drop)
        segs.push({
          // Line feeds in the source are white space; only a `<br>` breaks a line.
          text: decode(token.text).replace(/\s+/g, " "),
          bold: bold > 0,
          italic: italic > 0,
          underline: underline > 0,
        });
      continue;
    }
    const { name, closing, attributes } = token;
    if (name === "script" || name === "style") {
      drop = Math.max(0, drop + (closing ? -1 : 1));
      continue;
    }
    if (drop) continue;
    if (name === "br") {
      if (!closing)
        segs.push({
          text: LINE_BREAK,
          bold: false,
          italic: false,
          underline: false,
        });
      continue;
    }
    const step = closing ? -1 : 1;
    if (name === "strong" || name === "b") bold = Math.max(0, bold + step);
    else if (name === "em" || name === "i") italic = Math.max(0, italic + step);
    else if (name === "u") underline = Math.max(0, underline + step);
    else if (name === "ul" || name === "ol") {
      flush();
      if (closing) close(name);
      else stack.push({ tag: name, count: 0, ordered: name === "ol" });
    } else if (name === "li") {
      flush();
      if (closing) close("li");
      else {
        const lists = stack.filter(
          (entry) => entry.tag === "ul" || entry.tag === "ol",
        );
        const list = lists.at(-1);
        if (list) list.count = (list.count ?? 0) + 1;
        const align = alignOf(attributes);
        stack.push({
          tag: "li",
          pending: true,
          level: Math.max(0, lists.length - 1),
          ordered: !!list?.ordered,
          index: list?.count ?? 1,
          ...(align ? { align } : {}),
        });
      }
    } else if (/^h[1-6]$/.test(name)) {
      flush();
      if (closing) close(name);
      else {
        const align = alignOf(attributes);
        stack.push({
          tag: name,
          heading: Math.min(4, Number(name[1])) as 1 | 2 | 3 | 4,
          ...(align ? { align } : {}),
        });
      }
    } else if (RICH_BLOCK_TAGS.has(name)) {
      flush();
      if (closing) close(name);
      else {
        const align = name === "p" ? alignOf(attributes) : undefined;
        stack.push({ tag: name, ...(align ? { align } : {}) });
      }
    }
  }
  flush();
  return blocks;
}
