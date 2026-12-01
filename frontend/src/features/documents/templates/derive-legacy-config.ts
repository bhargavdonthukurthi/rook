import {
  DEFAULT_BLOCK_ORDER,
  DEFAULT_TEMPLATE_CONFIG,
  defaultDocumentTitle,
  type DocumentTemplateConfig,
  type HeaderLayout,
  type TableGridStyle,
  type TableHeaderStyle,
  type TemplateBlockId,
} from "../template-customization";
import { sectionOfBlock } from "./section-order";
import type {
  BrandConfig,
  DynamicTableBlock,
  TemplateBlock,
  TemplateLayoutSchema,
} from "./types/template-schema";

/**
 * The canvas design is the only design a user sees or edits. The flat `DocumentTemplateConfig` survives as an INTERNAL
 * compatibility layer: documents saved before canvas designs print through it, and the few fields the document form still
 * reads (`showSubtotal`, `hideTableHeaders`) and the PDF still takes from it (margins, watermark, headings) are derived
 * here from the canvas so there is a single source of truth. Pure.
 */

export type DerivedKind = "quote" | "invoice" | "receipt" | "letter";

/** The settings panel knows four heading looks and three grids: a canvas table's Flutter look maps to the nearest one. */
const LEGACY_HEADER: Record<
  DynamicTableBlock["headerStyle"],
  TableHeaderStyle
> = {
  solid: "solid",
  charcoal: "charcoal",
  subtle: "subtle",
  clean: "clean",
  black: "charcoal",
  plain: "clean",
};
const LEGACY_GRID: Record<DynamicTableBlock["gridStyle"], TableGridStyle> = {
  bordered: "bordered",
  horizontal: "horizontal",
  minimal: "minimal",
  classic: "bordered",
};

/** The template kind a canvas kind belongs to. */
export function templateKindOfSchema(schema: TemplateLayoutSchema): DerivedKind {
  switch (schema.kind) {
    case "tax_invoice":
    case "ipc_payment_app":
    case "delivery_note":
      return "invoice";
    case "sales_receipt":
      return "receipt";
    case "subcontract_agreement":
    case "completion_certificate":
    case "offer_letter":
    case "noc_letter":
      return "letter";
    default:
      return "quote";
  }
}

const HEADER_LAYOUT_OF: Record<BrandConfig["headerLayout"], HeaderLayout> = {
  bilingual_3col: "standard",
  split_2col: "modern",
  banner_full: "letterhead",
  minimal_left: "minimal",
};

type Entry = { block: TemplateBlock; visible: boolean };

function entriesOf(schema: TemplateLayoutSchema): Entry[] {
  return schema.rows.flatMap((row) =>
    row.columns.map((column) => ({
      block: column.block,
      visible: row.visible !== false,
    })),
  );
}

/** `blockOrder` and `hiddenBlocks` as the canvas rows say. A section with no block at all is not hidden. */
function sectionOrder(entries: Entry[]) {
  const order: TemplateBlockId[] = ["header"];
  const shown = new Set<TemplateBlockId>(["header"]);
  const present = new Set<TemplateBlockId>();
  for (const { block, visible } of entries) {
    const id = sectionOfBlock(block);
    if (!id || id === "header") continue;
    if (!order.includes(id)) order.push(id);
    present.add(id);
    if (visible) shown.add(id);
  }
  for (const id of DEFAULT_BLOCK_ORDER) if (!order.includes(id)) order.push(id);
  const hiddenBlocks = [...present].filter((id) => !shown.has(id));
  return { blockOrder: order, hiddenBlocks };
}

export function deriveLegacyConfig(
  schema: TemplateLayoutSchema,
  kind: DerivedKind = templateKindOfSchema(schema),
  options: { presetId?: string } = {},
): DocumentTemplateConfig {
  const base = DEFAULT_TEMPLATE_CONFIG;
  const entries = entriesOf(schema);
  const shown = entries.filter((e) => e.visible);
  const brand = schema.brandConfig;
  const page = schema.pageConfig;

  const pick = <T extends TemplateBlock["type"]>(type: T) => {
    const found =
      shown.find((e) => e.block.type === type) ??
      entries.find((e) => e.block.type === type);
    return found?.block as Extract<TemplateBlock, { type: T }> | undefined;
  };
  const header = pick("company_header");
  const docTitle = pick("document_title");
  const itemsTable = pick("dynamic_table");
  const totals = pick("waterfall_totals");
  const clientCard = shown
    .map((e) => e.block)
    .find(
      (b): b is Extract<TemplateBlock, { type: "party_card" }> =>
        b.type === "party_card" && b.partyType === "client",
    );
  const sectionTitle = (section: TemplateBlockId, fallback: string) => {
    for (const { block } of entries) {
      if (sectionOfBlock(block) !== section) continue;
      if (
        (block.type === "rich_text_section" || block.type === "payment_terms") &&
        block.title?.trim()
      )
        return block.title.trim();
    }
    return fallback;
  };
  const lines = totals?.items ?? [];
  const lineShown = (kinds: readonly string[]) =>
    lines.some((i) => kinds.includes(i.kind) && i.visible);

  const bankBlocks = entries.filter((e) => e.block.type === "bank_details");
  const signatureBlocks = shown
    .map((e) => e.block)
    .filter(
      (b): b is Extract<TemplateBlock, { type: "signature_matrix" }> =>
        b.type === "signature_matrix",
    );
  const signatory = signatureBlocks
    .flatMap((b) => [...b.columns].reverse())
    .find((c) => !c.fieldId);
  const flags = header?.settings ?? {};
  const watermarkText =
    page.watermark?.enabled && page.watermark.text?.trim()
      ? page.watermark.text.trim().slice(0, 30)
      : undefined;

  return {
    ...base,
    ...(options.presetId ? { presetId: options.presetId } : {}),
    accentColor: brand.accentColor.startsWith("#")
      ? brand.accentColor
      : `#${brand.accentColor}`,
    headerLayout: page.isPreprintedLetterhead
      ? "letterhead"
      : HEADER_LAYOUT_OF[brand.headerLayout],
    documentTitle: docTitle?.title.trim() || defaultDocumentTitle(kind),
    referencePrefix: docTitle?.referenceLabel?.trim() || base.referencePrefix,
    recipientPrefix: clientCard?.title?.trim() || base.recipientPrefix,

    showLogo: flags.showLogo ?? brand.showLogo,
    showArabicName: flags.showArabicName ?? brand.showArabicName,
    showTaxId: flags.showTrn ?? brand.showTrn,
    showRegistration: flags.showCrn ?? brand.showCrn,
    showContactInfo: flags.showContactDetails ?? brand.showContactDetails,
    showTagline: flags.showTagline ?? brand.showTagline,

    showClientAddress: clientCard ? clientCard.showAddress !== false : true,
    showClientEmail: clientCard ? clientCard.showEmail !== false : true,

    // The settings panel knows four heading looks and three grids: the Flutter looks map to the nearest of them.
    tableHeaderStyle: itemsTable
      ? LEGACY_HEADER[itemsTable.headerStyle]
      : base.tableHeaderStyle,
    tableGridStyle: itemsTable
      ? LEGACY_GRID[itemsTable.gridStyle]
      : base.tableGridStyle,
    tableDensity: itemsTable?.density ?? base.tableDensity,
    hideTableHeaders: false,

    // A totals block that names no style prints boxed (what the plain design always did).
    totalsStyle: totals?.layoutStyle === "clean_ruled" ? "inline" : "boxed",
    // The totals block decides: a document prints its subtotal line only when the design shows one.
    showSubtotal: totals
      ? lineShown(["subtotal"])
      : (itemsTable?.showSubtotal ?? true),
    showTaxBreakdown: totals ? lineShown(["tax", "vat"]) : true,
    showRetention: totals ? lineShown(["retention"]) : true,

    notesTitle: sectionTitle("notes", base.notesTitle),
    termsTitle: sectionTitle("terms", base.termsTitle),
    showBankDetails:
      bankBlocks.length > 0 ? bankBlocks.some((e) => e.visible) : true,
    showSignatoryBlock: signatureBlocks.length > 0,
    signatoryName: signatory?.name?.trim() || base.signatoryName,
    signatoryTitle: signatory?.designation?.trim() || base.signatoryTitle,
    showStampBox: signatureBlocks.some((b) => b.columns.some((c) => c.stamp)),
    // The canvas has no footer text of its own: nothing to derive.
    footerNote: "",

    ...sectionOrder(entries),

    pageMarginsMm: { ...page.marginsMm },
    pageOrientation: page.orientation,
    ...(watermarkText ? { watermarkText } : {}),
  };
}
