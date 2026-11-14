import { normalizeHex } from "../../../domain/color";
import type {
  DocumentTemplateConfig,
  TableDensity,
  TableGridStyle,
  TableHeaderStyle,
  TemplateBlockId,
  TotalsStyle,
} from "../template-customization";
import { pdfLayoutLabel } from "./pdf-layouts";
import type { TemplateKind } from "./template-model";

/**
 * Plain-words names for every template choice, in one place so the gallery cards and the settings panel never describe
 * the same setting two ways. Each label is written only from what the PDF engine does with the value.
 */

export const KIND_LABEL: Record<TemplateKind, { one: string; many: string }> = {
  quote: { one: "quote", many: "quotes" },
  invoice: { one: "invoice", many: "invoices" },
  letter: { one: "letter", many: "letters" },
};

export const HEADER_STYLE_OPTIONS: readonly {
  value: TableHeaderStyle;
  label: string;
  hint: string;
}[] = [
  {
    value: "solid",
    label: "Solid colour",
    hint: "Filled with the accent colour.",
  },
  { value: "charcoal", label: "Charcoal", hint: "Filled with dark grey." },
  { value: "subtle", label: "Light", hint: "Filled with a light tint." },
  { value: "clean", label: "None", hint: "No fill behind the headings." },
];

export const GRID_STYLE_OPTIONS: readonly {
  value: TableGridStyle;
  label: string;
}[] = [
  { value: "bordered", label: "Bordered" },
  { value: "horizontal", label: "Horizontal lines" },
  { value: "minimal", label: "Minimal" },
];

export const DENSITY_OPTIONS: readonly {
  value: TableDensity;
  label: string;
}[] = [
  { value: "compact", label: "Compact" },
  { value: "standard", label: "Standard" },
  { value: "relaxed", label: "Relaxed" },
];

export const TOTALS_STYLE_LABEL: Record<TotalsStyle, string> = {
  boxed: "Boxed",
  inline: "Plain list",
};

function labelOf<T extends string>(
  options: readonly { value: T; label: string }[],
  value: T,
): string {
  return options.find((option) => option.value === value)?.label ?? value;
}

/** Block names without the old studio's trade jargon. */
export const BLOCK_LABEL: Record<TemplateBlockId, string> = {
  header: "Company name and details",
  meta: "Reference and dates",
  recipient: "Bill to",
  scope: "Project and subject",
  items: "Line items table",
  notes: "Notes",
  terms: "Payment terms and bank details",
  totals: "Totals",
  signatures: "Signature and stamp",
};

/** Page layouts that always box the totals, whatever the template says (documentPdfSpec). */
const BOXED_LAYOUTS: readonly string[] = [
  "classic_corporate",
  "construction_subcontractor",
];

export function layoutForcesBoxedTotals(pdfLayout: string | null): boolean {
  return pdfLayout !== null && BOXED_LAYOUTS.includes(pdfLayout);
}

export const ORG_DEFAULT_LAYOUT_LABEL = "Organization default";

export function pageLabel(pdfLayout: string | null): string {
  return pdfLayout === null
    ? ORG_DEFAULT_LAYOUT_LABEL
    : pdfLayoutLabel(pdfLayout).label;
}

/** A colour safe to hand to a CSS custom property: a valid `#RRGGBB`, or null. */
export function swatchColour(accent: string): string | null {
  return normalizeHex(accent);
}

/**
 * Three to four plain lines that describe a template from its real settings (the gallery shows these instead of a
 * look-alike picture, which could drift from the PDF).
 */
export function traitLines(
  config: DocumentTemplateConfig,
  pdfLayout: string | null,
  kind: TemplateKind,
): string[] {
  const boxed =
    config.totalsStyle === "boxed" || layoutForcesBoxedTotals(pdfLayout);
  const extras = [
    config.showSignatoryBlock ? "Signature line" : null,
    config.showStampBox ? "Stamp box" : null,
    kind === "invoice" && config.showBankDetails ? "Bank details" : null,
  ].filter((item): item is string => item !== null);
  return [
    `Table header: ${labelOf(HEADER_STYLE_OPTIONS, config.tableHeaderStyle)} · Grid: ${labelOf(GRID_STYLE_OPTIONS, config.tableGridStyle)} · Rows: ${labelOf(DENSITY_OPTIONS, config.tableDensity)}`,
    `Totals: ${boxed ? TOTALS_STYLE_LABEL.boxed : TOTALS_STYLE_LABEL.inline}`,
    `Page: ${pageLabel(pdfLayout)}`,
    extras.length > 0 ? `Includes: ${extras.join(", ")}` : "No signature line or stamp box",
  ];
}
