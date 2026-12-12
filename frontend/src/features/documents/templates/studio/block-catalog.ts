import {
  Building2,
  Calculator,
  FileText,
  Heading,
  ImageIcon,
  Landmark,
  LayoutGrid,
  ListChecks,
  Minus,
  MoveVertical,
  PenTool,
  Puzzle,
  SeparatorHorizontal,
  SquareDot,
  Table,
  Table2,
  Type,
  UserCheck,
  Users,
  type LucideIcon,
} from "lucide-react";
import { matchesCapability } from "../../../../app/capabilities";
import { BLOCK_CATALOG, type BlockCatalogEntry } from "../layout-ops";
import { isLetterSchemaKind } from "../letter-variables";
import type { TemplateCapabilityContext } from "../template-model";
import type { LayoutGridRow } from "../types/template-schema";

export interface PaletteEntry {
  type: string;
  label: string;
  description: string;
  icon: LucideIcon;
}

const ICONS: Record<string, LucideIcon> = {
  company_header: Building2,
  document_title: Heading,
  party_card: UserCheck,
  key_value_grid: LayoutGrid,
  text: Type,
  rich_text_section: FileText,
  callout_box: SquareDot,
  image: ImageIcon,
  dynamic_table: Table,
  custom_table: Table2,
  roster_table: Users,
  waterfall_totals: Calculator,
  payment_terms: ListChecks,
  bank_details: Landmark,
  signature_matrix: PenTool,
  divider: Minus,
  spacer: MoveVertical,
  page_break: SeparatorHorizontal,
};

const NON_LETTER_BLOCK_TYPES = new Set(["dynamic_table", "waterfall_totals"]);

/** Catalog block types available for a given canvas kind (existing blocks stay editable on the sheet). */
export function availableCatalogEntries(
  schemaKind?: string,
  capabilityContext?: TemplateCapabilityContext,
): readonly BlockCatalogEntry[] {
  const base = isLetterSchemaKind(schemaKind)
    ? BLOCK_CATALOG.filter((item) => !NON_LETTER_BLOCK_TYPES.has(item.type))
    : BLOCK_CATALOG;
  if (!capabilityContext?.modules) return base;
  return base.filter((item) =>
    matchesCapability(
      item.requiredCapabilities,
      capabilityContext.modules!,
      capabilityContext.organization,
      capabilityContext.role,
    ),
  );
}

/** The Add tab's palette: every applicable block type of the layout engine, grouped as the engine's own catalog groups them. */
export function paletteGroups(
  schemaKind?: string,
  capabilityContext?: TemplateCapabilityContext,
): { group: string; entries: PaletteEntry[] }[] {
  const groups: { group: string; entries: PaletteEntry[] }[] = [];
  for (const item of availableCatalogEntries(schemaKind, capabilityContext)) {
    let section = groups.find((candidate) => candidate.group === item.group);
    if (!section) {
      section = { group: item.group, entries: [] };
      groups.push(section);
    }
    section.entries.push({
      type: item.type,
      label: item.label,
      description: item.description,
      icon: ICONS[item.type] ?? Puzzle,
    });
  }
  return groups;
}

/** Plain name of a block type for lists, tooltips and announcements. */
export function blockLabel(type: string): string {
  const known = BLOCK_CATALOG.find((item) => item.type === type);
  if (known) return known.label;
  const words = type.replace(/_/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function blockIcon(type: string): LucideIcon {
  return ICONS[type] ?? Puzzle;
}

/** A short name of a row for lists and announcements: its blocks' labels, e.g. "Party card + Key-value grid". */
export function rowLabel(row: LayoutGridRow): string {
  return row.columns.map((column) => blockLabel(column.block.type)).join(" + ");
}
