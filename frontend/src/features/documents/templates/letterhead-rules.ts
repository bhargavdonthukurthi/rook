import type { HeaderOnLetterhead } from "./types/template-schema";

/**
 * The two decisions about a letterhead page, in one place so the PDF and the editor canvas cannot disagree.
 * Pure: no React, no assets. Whether the organization actually has a letterhead file is the caller's concern.
 */

/** The part of `PageConfig` these rules read. */
export interface LetterheadPageConfig {
  isPreprintedLetterhead?: boolean;
  headerOnLetterhead?: HeaderOnLetterhead;
}

/**
 * Whether a document asks for the organization's letterhead page: its "PDF page layout" is Letterhead, or its canvas
 * design is flagged as pre-printed stationery (`pageConfig.isPreprintedLetterhead`). A document with no canvas design
 * passes no page config and asks only through its layout.
 *
 * `orgDefaultLayout` is the organization's default layout, used only when the document names no layout at all (the
 * template preview, whose draft layout is resolved the same way in `previewDraft`).
 */
export function wantsLetterhead(input: {
  pageConfig?: LetterheadPageConfig | null;
  pdfLayout?: string | null;
  orgDefaultLayout?: string | null;
}): boolean {
  const { pageConfig, pdfLayout, orgDefaultLayout } = input;
  const layout = pdfLayout ? pdfLayout : (orgDefaultLayout ?? null);
  return layout === "letterhead" || pageConfig?.isPreprintedLetterhead === true;
}

/**
 * Whether the company header (logo, name, details) is printed. With no letterhead in effect it always is. On a
 * letterhead or pre-printed page it is left out unless the design says `headerOnLetterhead: "print"`; absent and
 * `"hide"` both keep the original behaviour (left out).
 */
export function headerPrintsOnLetterhead(
  pageConfig: LetterheadPageConfig | null | undefined,
  letterheadInEffect: boolean,
): boolean {
  if (!letterheadInEffect) return true;
  return pageConfig?.headerOnLetterhead === "print";
}
