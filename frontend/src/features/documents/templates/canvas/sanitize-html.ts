/**
 * Allowlist sanitizer for the rich text blocks. The markup is parsed by the browser (`DOMParser`, which runs no script
 * and loads nothing) and written out again from scratch: only the tags below survive, with no attributes at all.
 * Elements whose content is not text (script, style, svg, iframe...) are dropped with their content; any other unknown
 * element is unwrapped and its text kept. Output is rebuilt as a string, so nothing parsed leaks through.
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

function write(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return escapeText(node.textContent ?? "");
  if (node.nodeType !== Node.ELEMENT_NODE) return "";
  const tag = (node as Element).localName.toLowerCase();
  if (DROPPED_WITH_CONTENT.has(tag)) return "";
  const inner = Array.from(node.childNodes).map(write).join("");
  if (!ALLOWED_TAGS.has(tag)) return inner;
  if (tag === "br") return "<br>";
  return `<${tag}>${inner}</${tag}>`;
}

/** Returns safe markup for `html`: allowlisted tags without attributes. Empty input gives an empty string. */
export function sanitizeRichText(html: string): string {
  if (!html) return "";
  const doc = new DOMParser().parseFromString(html, "text/html");
  return Array.from(doc.body.childNodes).map(write).join("");
}
