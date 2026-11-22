/**
 * Allowlist sanitizer for the rich text blocks (tags p, br, strong, b, em, i, u, ul, ol, li, h1-h4, span; the only
 * attribute is `style="text-align:left|center|right|justify"` on p, h1-h4 and li). The implementation lives in the
 * design system, next to the rich text editor that shares it; this module is the template engine's stable entry point.
 */
export { sanitizeRichText } from "../../../../design-system/rich-text-sanitize";
