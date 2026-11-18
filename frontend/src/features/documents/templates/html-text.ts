/**
 * Rich text of a canvas block (`contentHtml`) as the plain lines the PDF engine prints. The engine draws one font per
 * line, so only the structure survives: paragraphs, line breaks, bullet / numbered list items and headings (bold).
 * Inline bold keeps a line bold only when the whole line is bold. Every other tag is dropped, and the content of
 * `script` / `style` is discarded. There is no DOM here, so the same code runs in the browser, a worker and tests.
 */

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
