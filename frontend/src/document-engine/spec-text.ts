import { requiresShaping } from "./text-shaping";
import type { PdfDocumentSpec } from "./types";

/** Keys that hold no document text: font files and the shaping adapter itself. */
const NON_TEXT_KEYS = new Set(["fonts", "shaper"]);

/**
 * True when any text the spec will print needs the Arabic/RTL shaper: the whole spec is walked (title, reference,
 * branding, every block including nested table cells and column cells, footer note, watermark, overlays), skipping only
 * binary data (image bytes, fonts) and the shaper. Callers use this to decide whether to create the shaper before
 * rendering, so a text field cannot be forgotten as the spec grows.
 */
export function specNeedsShaping(spec: PdfDocumentSpec): boolean {
  const seen = new WeakSet<object>();
  const visit = (value: unknown): boolean => {
    if (typeof value === "string") return requiresShaping(value);
    if (!value || typeof value !== "object" || ArrayBuffer.isView(value))
      return false;
    if (value instanceof ArrayBuffer || seen.has(value)) return false;
    seen.add(value);
    if (Array.isArray(value)) return value.some(visit);
    return Object.entries(value).some(
      ([key, item]) => !NON_TEXT_KEYS.has(key) && visit(item),
    );
  };
  return visit(spec);
}
