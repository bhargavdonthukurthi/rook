import {
  headerPrintsOnLetterhead,
  wantsLetterhead,
} from "../letterhead-rules";
import type { PageConfig } from "../types/template-schema";

/** What the sheet reads from the organization (an `Organization` fits). */
export interface LetterheadOrganization {
  id: number;
  letterhead_url?: unknown;
  default_pdf_template?: unknown;
}

const text = (value: unknown): string | null =>
  typeof value === "string" && value ? value : null;

/**
 * Whether the design asks for the organization's letterhead page, decided with the PDF's own function: the document's
 * page layout (or, when it names none, the organization's default layout) is Letterhead, or the design is flagged as
 * pre-printed stationery.
 */
export function letterheadInEffect(
  pageConfig: PageConfig,
  organization: LetterheadOrganization | undefined,
  pdfLayout: string | null | undefined,
): boolean {
  return wantsLetterhead({
    pageConfig,
    pdfLayout,
    orgDefaultLayout: text(organization?.default_pdf_template),
  });
}

/**
 * Whether the company header is dimmed on the canvas because the PDF leaves it out. The engine leaves it out when the
 * design is flagged pre-printed, or when a letterhead page is actually drawn behind the content, which needs the file
 * (a Letterhead layout with nothing uploaded prints the usual header, see `pdf-layouts.ts`). `headerOnLetterhead:
 * "print"` overrides both, as in `schemaPdfSpec`.
 */
export function headerLeftOutOnCanvas(
  pageConfig: PageConfig,
  organization: LetterheadOrganization | undefined,
  pdfLayout: string | null | undefined,
): boolean {
  const hasLetterheadFile = text(organization?.letterhead_url) !== null;
  const inEffect =
    pageConfig.isPreprintedLetterhead === true ||
    (letterheadInEffect(pageConfig, organization, pdfLayout) &&
      hasLetterheadFile);
  return !headerPrintsOnLetterhead(pageConfig, inEffect);
}
