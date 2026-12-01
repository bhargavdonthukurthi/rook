import { normalizeHex } from "../../../domain/color";
import type {
  TableDensity,
  TableGridStyle,
  TableHeaderStyle,
  TemplateBlockId,
} from "../template-customization";
import type { TemplateKind } from "./template-model";
import type { TemplateLayoutSchema } from "./types/template-schema";

/** Plain-words names for template choices, in one place so the gallery and the editor never describe a setting two ways. */

export const KIND_LABEL: Record<TemplateKind, { one: string; many: string }> = {
  quote: { one: "quote", many: "quotes" },
  invoice: { one: "invoice", many: "invoices" },
  receipt: { one: "receipt", many: "receipts" },
  letter: { one: "letter", many: "letters" },
};

/** The document type as a card shows it. */
export const KIND_TYPE_LABEL: Record<TemplateKind, string> = {
  quote: "Quote",
  invoice: "Invoice",
  receipt: "Receipt",
  letter: "Letter or agreement",
};

export const HEADER_STYLE_OPTIONS: readonly {
  value: TableHeaderStyle | "black" | "plain";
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
  {
    value: "black",
    label: "Black",
    hint: "Filled with black, white bold headings.",
  },
  {
    value: "plain",
    label: "Plain",
    hint: "No fill, black bold headings.",
  },
];

export const GRID_STYLE_OPTIONS: readonly {
  value: TableGridStyle | "classic";
  label: string;
}[] = [
  { value: "bordered", label: "Bordered" },
  { value: "horizontal", label: "Horizontal lines" },
  { value: "minimal", label: "Minimal" },
  { value: "classic", label: "Classic (black grid)" },
];

export const DENSITY_OPTIONS: readonly {
  value: TableDensity;
  label: string;
}[] = [
  { value: "compact", label: "Compact" },
  { value: "standard", label: "Standard" },
  { value: "relaxed", label: "Relaxed" },
];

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

/** A colour safe to hand to a CSS custom property: a valid `#RRGGBB`, or null. */
export function swatchColour(accent: string): string | null {
  return normalizeHex(accent);
}

/** What a block is called when a design is summarised ("Line items", "Totals", ...). */
const BLOCK_TYPE_LABEL: Record<string, string> = {
  company_header: "Company header",
  document_title: "Title",
  party_card: "Party details",
  key_value_grid: "Reference and dates",
  rich_text_section: "Text",
  dynamic_table: "Line items",
  custom_table: "Custom table",
  waterfall_totals: "Totals",
  signature_matrix: "Signatures",
  bank_details: "Bank details",
  payment_terms: "Payment terms",
  text: "Text",
  image: "Image",
  divider: "Divider",
  spacer: "Spacer",
  page_break: "Page break",
};

/**
 * The block types of a design in reading order, each once ("Company header", "Title", "Line items" ...). Hidden rows are
 * left out. This is what the gallery shows instead of a look-alike picture, which could drift from the PDF.
 */
export function designSummary(schema: TemplateLayoutSchema): string[] {
  const seen: string[] = [];
  for (const row of schema.rows) {
    if (row.visible === false) continue;
    for (const column of row.columns) {
      const label = BLOCK_TYPE_LABEL[column.block.type] ?? column.block.type;
      if (!seen.includes(label)) seen.push(label);
    }
  }
  return seen;
}
