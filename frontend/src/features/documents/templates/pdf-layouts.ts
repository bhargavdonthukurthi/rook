/**
 * Honest names for the `pdf_layout` choices. Every description below is written only from what the code does:
 * `documentPageMargins` (document-engine/table-layout.ts) sets the page margins per layout, `documentPdfSpec`
 * (features/documents/pdf.ts) forces boxed totals for the classic and construction layouts, and `createDocumentPdf`
 * draws the organization's uploaded letterhead behind the page for the letterhead layout only.
 */

import { deriveCapabilities } from "../../../app/capabilities";
import type { TemplateCapabilityContext } from "./template-model";

export const PDF_LAYOUT_IDS = [
  "letterhead",
  "modern",
  "classic_corporate",
  "construction_subcontractor",
  "creative_studio",
  "compact_clean",
] as const;

export type PdfLayoutId = (typeof PDF_LAYOUT_IDS)[number];

export interface PdfLayoutLabel {
  id: PdfLayoutId;
  label: string;
  /** One line on what really changes on the page. */
  description: string;
}

export const pdfLayoutLabels: readonly PdfLayoutLabel[] = [
  {
    id: "letterhead",
    label: "Letterhead",
    description:
      "Prints on your uploaded letterhead, with room kept clear at the top. Without an upload it prints the usual header.",
  },
  {
    id: "modern",
    label: "Standard",
    description: "Standard page margins and no letterhead background.",
  },
  {
    id: "classic_corporate",
    label: "Classic corporate",
    description: "Wide page margins and boxed totals.",
  },
  {
    id: "construction_subcontractor",
    label: "Construction",
    description:
      "Slightly narrower margins and boxed totals, including retention and balance due.",
  },
  {
    id: "creative_studio",
    label: "Creative studio",
    description: "Slightly narrower page margins than standard.",
  },
  {
    id: "compact_clean",
    label: "Compact",
    description: "The narrowest margins, so more fits on a page.",
  },
];

export function isPdfLayoutId(value: unknown): value is PdfLayoutId {
  return (
    typeof value === "string" &&
    (PDF_LAYOUT_IDS as readonly string[]).includes(value)
  );
}

/** Filter available PDF layouts by workspace capability, while keeping the already-selected layout intact. */
export function availablePdfLayoutLabels(
  capabilityContext?: TemplateCapabilityContext,
  currentLayoutId?: string | null,
): readonly PdfLayoutLabel[] {
  if (!capabilityContext?.modules) return pdfLayoutLabels;
  const capabilities = deriveCapabilities(
    capabilityContext.modules,
    capabilityContext.organization,
    capabilityContext.role,
  );
  return pdfLayoutLabels.filter(
    (layout) =>
      layout.id !== "construction_subcontractor" ||
      capabilities.progressiveBilling ||
      currentLayoutId === "construction_subcontractor",
  );
}

/** Label for any stored `pdf_layout` value; an unknown id reads as the standard layout, as the PDF engine treats it. */
export function pdfLayoutLabel(id: string | null | undefined): PdfLayoutLabel {
  return (
    pdfLayoutLabels.find((l) => l.id === id) ??
    pdfLayoutLabels.find((l) => l.id === "modern")!
  );
}
