/**
 * Allowlist sanitizer for rich text (the rich text editor's output and the template rich text blocks). The markup is
 * parsed by the browser (`DOMParser`, which runs no script and loads nothing) and written out again from scratch.
 *
 * The contract (the PDF engine parses exactly this):
 * - tags: p, br, strong, b, em, i, u, ul, ol, li (nested), h1-h4, span; any other element is unwrapped and its text kept;
 * - attributes: none, except `style="text-align:left|center|right|justify"` on p, h1-h4 and li. The value is accepted only
 *   when the whole style attribute is that one declaration, and is written back normalised as `text-align:xxx`. Every
 *   other attribute and every other style (a `url()`, `expression()`, `javascript:`, extra properties) is dropped;
 * - elements whose content is not text (script, style, svg, iframe...) are dropped with their content.
 *
 * Output is rebuilt as a string, so nothing parsed leaks through. This file lives in the design system because the
 * shared editor uses it and shared code cannot import a feature; `templates/canvas/sanitize-html.ts` re-exports it.
 */
const ALLOWED_TAGS = new Set([
  "p",
  "br",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "ul",
  "ol",
  "li",
  "h1",
  "h2",
  "h3",
  "h4",
  "span",
]);

/** The only tags that may carry the alignment style. */
const ALIGNABLE_TAGS = new Set(["p", "h1", "h2", "h3", "h4", "li"]);

const ALIGN_STYLE = /^\s*text-align\s*:\s*(left|center|right|justify)\s*;?\s*$/i;

/** Dropped together with everything inside them. */
const DROPPED_WITH_CONTENT = new Set([
  "script",
  "style",
  "svg",
  "math",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "noscript",
  "template",
  "head",
  "title",
  "link",
  "meta",
  "base",
  "select",
  "option",
  "textarea",
]);

function escapeText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** ` style="text-align:xxx"` when `element` carries a valid alignment on a tag that may have one, else "". */
function alignAttribute(tag: string, element: Element): string {
  if (!ALIGNABLE_TAGS.has(tag)) return "";
  const match = ALIGN_STYLE.exec(element.getAttribute("style") ?? "");
  return match?.[1] ? ` style="text-align:${match[1].toLowerCase()}"` : "";
}

function write(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return escapeText(node.textContent ?? "");
  if (node.nodeType !== Node.ELEMENT_NODE) return "";
  const element = node as Element;
  const tag = element.localName.toLowerCase();
  if (DROPPED_WITH_CONTENT.has(tag)) return "";
  const inner = Array.from(node.childNodes).map(write).join("");
  if (!ALLOWED_TAGS.has(tag)) return inner;
  if (tag === "br") return "<br>";
  return `<${tag}${alignAttribute(tag, element)}>${inner}</${tag}>`;
}

/** Returns safe markup for `html` within the contract above. Empty input gives an empty string. */
export function sanitizeRichText(html: string): string {
  if (!html) return "";
  const doc = new DOMParser().parseFromString(html, "text/html");
  return Array.from(doc.body.childNodes).map(write).join("");
}
