/* eslint-disable local/feature-policy -- A4 document canvas renders printable document tables, custom document fonts, CSS variables, and layout (design-standard §7) */
import { useState, type CSSProperties, type FC } from "react";
import { splitAddressLines } from "../../../../domain/address";
import { splitGstTax } from "../../../../domain/discount-math";
import {
  exponentForCurrency,
  formatMoney,
  toMinor,
} from "../../../../domain/money";
import { formatNumber } from "../../../../domain/number-format";
import { formatTaxRate } from "../../../../domain/sales-tax";
import type { Organization } from "../../../../api/contracts";
import type {
  BankDetailsBlock,
  BrandConfig,
  CalloutBoxBlock,
  CompanyHeaderBlock,
  DocumentTitleBlock,
  BlockColor,
  CustomTableBlock,
  DividerBlock,
  DynamicTableBlock,
  ImageBlock,
  KeyValueGridBlock,
  PageBreakBlock,
  PageChrome,
  PartyCardBlock,
  PaymentTermsBlock,
  RichTextSectionBlock,
  RosterTableBlock,
  SignatureColumn,
  SignatureMatrixBlock,
  SpacerBlock,
  TemplateBlock,
  TemplateLayoutSchema,
  TextBlock,
  TemplateFieldType,
  WaterfallItem,
  WaterfallTotalsBlock,
} from "../types/template-schema";
import { Badge } from "../../../../design-system";
import { amountInWords } from "../amount-in-words";
import {
  resolveHeader,
  resolveHeaderSlots,
  type HeaderSlotKey,
  type ResolvedHeader,
  type ResolvedHeaderSlotItem,
} from "../header-model";
import {
  classicTitleStrip,
  formatLongDate,
  stripCarriesDate,
} from "../page-chrome";
import {
  CLASSIC_BADGE_PT,
  CLASSIC_LOGO_PT,
  initialsOf,
} from "./classic-metrics";
import { sanitizeRichText } from "./sanitize-html";
import { BankBoxView, bankBoxRows, BulletLines } from "./labelled-blocks";
import {
  SAMPLE_BANK_TEXT,
  SAMPLE_BANNER,
  SAMPLE_RETENTION_PERCENT,
  SAMPLE_ROSTER_WORKERS,
  SAMPLE_TAX_PERCENT,
  sampleBreakdown,
  sampleCellMoney,
  sampleTableRows,
} from "../sample-data";
import { sectionOfBlock } from "../section-order";
import { resolveVariables, sampleVariableContext } from "../variables";
import {
  calculateWaterfallTotals,
  computeCustomTableSubtotalMinor,
  evaluateTableFormula,
} from "../formula-engine";

export interface BlockRenderContext {
  brand: BrandConfig;
  sampleMode?: boolean;
  organization?: Organization;
  /** A letterhead page is in effect and the design does not print the company header on it: the header is shown dimmed. */
  headerNotPrinted?: boolean;
  /** Document kind, which picks the sample values for {{variables}}. */
  kind?: string;
  /** The design's `pageConfig.chrome`: `classic` draws the header, title strip and tables as the Flutter-look PDF does. */
  chrome?: PageChrome;
  /** Ids of the design's table blocks in reading order: every table but the last may end with a Subtotal row. */
  tableBlockIds?: readonly string[];
  onResizeColumn?: (tableId: string, colId: string, deltaPct: number) => void;
}

/** The parts of a block's render context that come from the design itself (page chrome, which tables there are). */
export function designRenderContext(
  schema: TemplateLayoutSchema,
): Pick<BlockRenderContext, "chrome" | "tableBlockIds"> {
  const tableBlockIds = schema.rows
    .filter((row) => row.visible !== false)
    .flatMap((row) => row.columns)
    .filter((col) => col.block.type === "dynamic_table")
    .map((col) => col.block.id);
  return { chrome: schema.pageConfig.chrome, tableBlockIds };
}

/** Replaces {{keys}} anywhere in a block text with sample values (real company details where the organization has them). */
function useResolver(context: BlockRenderContext): (text: string | undefined) => string {
  const ctx = sampleVariableContext(context.kind ?? "quote", context.organization);
  return (text) => resolveVariables(text ?? "", ctx);
}

const escapeHtml = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export const AtomicBlockRenderer: FC<{
  block: TemplateBlock;
  context: BlockRenderContext;
}> = ({ block, context }) => {
  switch (block.type) {
    case "company_header":
      return <CompanyHeaderBlockView block={block} context={context} />;
    case "document_title":
      return <DocumentTitleBlockView block={block} context={context} />;
    case "party_card":
      return <PartyCardBlockView block={block} context={context} />;
    case "key_value_grid":
      return <KeyValueGridBlockView block={block} context={context} />;
    case "rich_text_section":
      return <RichTextSectionBlockView block={block} context={context} />;
    case "callout_box":
      return <CalloutBoxBlockView block={block} context={context} />;
    case "dynamic_table":
      return <DynamicTableBlockView block={block} context={context} />;
    case "custom_table":
      return <CustomTableBlockView block={block} context={context} />;
    case "roster_table":
      return <RosterTableBlockView block={block} context={context} />;
    case "waterfall_totals":
      return <WaterfallTotalsBlockView block={block} context={context} />;
    case "signature_matrix":
      return <SignatureMatrixBlockView block={block} context={context} />;
    case "payment_terms":
      return <PaymentTermsBlockView block={block} context={context} />;
    case "bank_details":
      return <BankDetailsBlockView block={block} context={context} />;
    case "text":
      return <TextBlockView block={block} context={context} />;
    case "image":
      return <ImageBlockView block={block} context={context} />;
    case "divider":
      return <DividerBlockView block={block} />;
    case "spacer":
      return <SpacerBlockView block={block} />;
    case "page_break":
      return <PageBreakBlockView block={block} />;
    default:
      return null;
  }
};

/* 1. CompanyHeaderBlockView */

/** The header colour choices as the sheet's own colour variables (the PDF's accent, dark and muted inks). */
const HEADER_INK = {
  accent: "var(--doc-accent-color)",
  dark: "var(--doc-text-color)",
  muted: "var(--doc-muted-color)",
} as const;

/**
 * The classic (Flutter-look) header, from the same `resolveHeader` data as the PDF's classic header: the logo (95 x 70, or
 * the 70 x 70 initials badge when there is none) at the left, the Arabic name (22 pt, right to left, brand colour) above
 * the English name (bold, brand colour) beside it, the tagline / tax / registration lines under that, and a 1.5 pt brand
 * rule below. Address, e-mail and phone are not here: they are the contact line of the page foot.
 */
const ClassicHeaderView: FC<{
  header: ResolvedHeader;
  block: CompanyHeaderBlock;
  ghost: boolean;
}> = ({ header, block, ghost }) => {
  const { style } = header;
  const offsetMm = block.settings?.offsetTopMm ?? 0;
  const nameInk =
    style.color === "dark" ? HEADER_INK.dark : style.color === "muted" ? HEADER_INK.muted : HEADER_INK.accent;
  const detailInk = style.color === "muted" ? HEADER_INK.muted : HEADER_INK.dark;
  const details = [header.tagline, header.taxLine, header.regLine].filter((line) => line !== "");
  const initials = initialsOf(header.name);
  const boxScale = style.logoMaxWidthPt / CLASSIC_LOGO_PT.mediumWidth;
  const empty = header.name === "" && header.arabicName === "" && details.length === 0 && header.logoUrl === null;
  const onRight = style.logoPosition === "right";
  const box = header.logoUrl ? (
    <img
      src={header.logoUrl}
      alt={header.name || "Company logo"}
      className="doc-header-logo-img doc-header-classic-logo"
      style={{
        maxWidth: `${CLASSIC_LOGO_PT.width * boxScale}pt`,
        maxHeight: `${CLASSIC_LOGO_PT.height * boxScale}pt`,
      }}
    />
  ) : header.showLogo && initials !== "" ? (
    <div
      className="doc-header-badge"
      aria-hidden="true"
      style={{
        width: `${CLASSIC_BADGE_PT.size}pt`,
        height: `${CLASSIC_BADGE_PT.size}pt`,
        borderRadius: `${CLASSIC_BADGE_PT.radius}pt`,
        fontSize: `${CLASSIC_BADGE_PT.text / 10}em`,
      }}
    >
      {initials}
    </div>
  ) : null;

  return (
    <div
      className="doc-header doc-header-classic"
      data-testid={ghost ? "company-header-repeat" : "company-header"}
      data-header-style="classic"
      aria-hidden={ghost ? true : undefined}
      style={{ paddingTop: offsetMm > 0 ? `${offsetMm}mm` : undefined }}
    >
      {empty ? (
        ghost ? null : (
          <p className="doc-header-empty" data-editor-only="true">
            Company details are not set
          </p>
        )
      ) : (
        <>
          <div
            className="doc-header-classic-row"
            style={{ flexDirection: onRight ? "row-reverse" : "row" }}
          >
            {box && <div className="doc-header-classic-box">{box}</div>}
            <div className="doc-header-text doc-header-classic-text" style={{ textAlign: style.align }}>
              {header.arabicName !== "" && (
                <div
                  className="doc-header-ar-line doc-header-arabic"
                  dir="rtl"
                  style={{
                    fontSize: "2.2em",
                    lineHeight: 1.25,
                    color: HEADER_INK.accent,
                    fontFamily: "var(--doc-font-ar)",
                    marginBottom: "6pt",
                    // An Arabic line at a left-aligned header sits at the right edge of the text column, as it reads.
                    textAlign: style.align === "center" ? "center" : "right",
                  }}
                >
                  {header.arabicName}
                </div>
              )}
              {header.name !== "" && (
                <div
                  className="doc-header-name"
                  style={{
                    fontSize: `${style.nameSizePt / 10}em`,
                    lineHeight: 18 / 14,
                    fontWeight: 700,
                    color: nameInk,
                  }}
                >
                  {header.name}
                </div>
              )}
              {details.map((line, index) => (
                <div
                  key={`${index}-${line}`}
                  className="doc-header-detail"
                  style={{
                    fontSize: `${style.detailSizePt / 10}em`,
                    lineHeight: 12 / 9,
                    color: detailInk,
                  }}
                >
                  {line}
                </div>
              ))}
            </div>
          </div>
          <div className="doc-header-classic-rule" aria-hidden="true" />
        </>
      )}
    </div>
  );
};

/**
 * The company header, drawn from `resolveHeader`: the same function the PDF reads, so the canvas shows exactly the
 * logo, name and detail lines the PDF prints (design sizes in points scaled by the page's base font size, which the
 * sheet's own font size already carries, hence `em`). Nothing is invented: an element the organization has not set is
 * left out, and a header with nothing to show says so in editor-only chrome. When a letterhead page is in effect and
 * the design does not print the header on it, the block is dimmed and says so.
 */
export const CompanyHeaderBlockView: FC<{
  block: CompanyHeaderBlock;
  context: BlockRenderContext;
  /** The copy of the header the classic page repeats at the top of each later page: not interactive, hidden from assistive tech. */
  ghost?: boolean;
}> = ({ block, context, ghost = false }) => {
  const resolveText = useResolver(context);
  const notPrinted = context.headerNotPrinted === true;
  const offsetMm = block.settings?.offsetTopMm ?? 0;

  if (notPrinted && !ghost) {
    return (
      <div
        className="doc-header doc-header-safe-zone"
        data-testid="company-header"
        data-not-printed="true"
        style={{
          paddingTop: offsetMm > 0 ? `${offsetMm}mm` : undefined,
        }}
      >
        <div
          className="doc-header-notice"
          data-editor-only="true"
          data-testid="letterhead-safe-zone"
        >
          <Badge tone="neutral">
            Letterhead header zone — managed by your letterhead
          </Badge>
        </div>
      </div>
    );
  }

  if (block.settings?.layoutMode === "slots") {
    const resolved = resolveHeaderSlots({
      organization: context.organization,
      settings: block.settings,
      brand: context.brand,
      resolveText,
    });
    const { style, widthsPct } = resolved;
    const nameInk = style.color === "dark" ? HEADER_INK.dark : style.color === "muted" ? HEADER_INK.muted : HEADER_INK.accent;
    const detailInk = style.color === "muted" ? HEADER_INK.muted : HEADER_INK.dark;
    const slotOrder: Array<{ key: HeaderSlotKey; items: ResolvedHeaderSlotItem[]; width: number }> = [
      { key: "start", items: resolved.start, width: widthsPct[0] },
      { key: "middle", items: resolved.middle, width: widthsPct[1] },
      { key: "end", items: resolved.end, width: widthsPct[2] },
    ];
    const activeSlots = slotOrder.filter((s) => s.width > 0);

    const renderSlotItem = (item: ResolvedHeaderSlotItem, slotKey: HeaderSlotKey, idx: number) => {
      if (item.kind === "logo") {
        const marginLeft = slotKey === "end" ? "auto" : slotKey === "middle" ? "auto" : undefined;
        const marginRight = slotKey === "middle" ? "auto" : undefined;
        return item.logoUrl ? (
          <img
            key={`logo-${idx}`}
            src={item.logoUrl}
            alt="Company logo"
            className="doc-header-logo-img"
            style={{
              maxWidth: `${style.logoMaxWidthPt}pt`,
              maxHeight: `${style.logoMaxHeightPt}pt`,
              display: "block",
              marginLeft,
              marginRight,
            }}
          />
        ) : (
          <div
            key={`logo-${idx}`}
            className="doc-header-logo-placeholder"
            title="Upload a logo in Settings > Branding & Assets"
            data-editor-only="true"
            style={{ marginLeft, marginRight }}
          >
            <span>LOGO</span>
          </div>
        );
      }
      if (item.kind === "name") {
        return item.lines.map((line, li) => (
          <div
            key={`name-${idx}-${li}`}
            className="doc-header-name"
            style={{
              fontSize: `${style.nameSizePt / 10}em`,
              lineHeight: 18 / 14,
              fontWeight: 700,
              color: nameInk,
            }}
          >
            {line}
          </div>
        ));
      }
      return item.lines.map((line, li) => (
        <div
          key={`${item.kind}-${idx}-${li}`}
          className={item.isArabic ? "doc-header-detail doc-header-ar-line" : "doc-header-detail"}
          dir={item.isArabic ? "rtl" : undefined}
          style={{
            fontSize: `${style.detailSizePt / 10}em`,
            lineHeight: 12 / 9,
            color: detailInk,
            fontFamily: item.isArabic ? "var(--doc-font-ar)" : undefined,
          }}
        >
          {line}
        </div>
      ));
    };

    return (
      <div
        className="doc-header"
        data-testid={ghost ? "company-header-repeat" : "company-header"}
        aria-hidden={ghost ? true : undefined}
        data-layout-mode="slots"
        data-not-printed={notPrinted ? "true" : undefined}
        style={{
          paddingTop: offsetMm > 0 ? `${offsetMm}mm` : undefined,
          opacity: notPrinted ? 0.45 : undefined,
        }}
      >
        {notPrinted && !ghost && (
          <div className="doc-header-notice" data-editor-only="true">
            <Badge tone="neutral">Not printed: your letterhead provides these</Badge>
          </div>
        )}
        {activeSlots.length === 0 ? (
          <p className="doc-header-empty" data-editor-only="true">
            Header slots are empty
          </p>
        ) : (
          <div
            className="doc-header-slots-grid"
            style={{
              display: "grid",
              gridTemplateColumns: activeSlots.map((s) => `${s.width}%`).join(" "),
              gap: "8pt",
              alignItems: "start",
            }}
          >
            {activeSlots.map((slot) => (
              <div
                key={slot.key}
                data-header-slot={slot.key}
                style={{
                  minWidth: 0,
                  textAlign: slot.key === "start" ? "left" : slot.key === "middle" ? "center" : "right",
                }}
              >
                {slot.items.map((item, idx) => renderSlotItem(item, slot.key, idx))}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  const header = resolveHeader({
    organization: context.organization,
    settings: block.settings,
    brand: context.brand,
  });
  const { style } = header;
  // The classic chrome prints the Flutter-look header unless the block asks for the standard one (a header the PDF
  // leaves out on a letterhead page stays the dimmed standard block).
  if (
    context.chrome === "classic" &&
    (block.settings?.headerStyle ?? "classic") === "classic" &&
    !notPrinted
  )
    return <ClassicHeaderView header={header} block={block} ghost={ghost} />;
  const nameInk = style.color === "dark" ? HEADER_INK.dark : style.color === "muted" ? HEADER_INK.muted : HEADER_INK.accent;
  const detailInk = style.color === "muted" ? HEADER_INK.muted : HEADER_INK.dark;
  // Details in the order the PDF prints them: Arabic name, address, email, phone, tagline, tax line, registration line.
  const rows: { text: string; arabic: boolean }[] = [
    { text: header.arabicName, arabic: true },
    ...header.contactLines.map((text) => ({ text, arabic: false })),
    ...[header.tagline, header.taxLine, header.regLine].map((text) => ({ text, arabic: false })),
  ].filter((row) => row.text !== "");
  const empty = header.name === "" && rows.length === 0 && header.logoUrl === null;
  const beside = style.logoPosition !== "above";
  const flexAlign = style.align === "right" ? "flex-end" : style.align === "center" ? "center" : "flex-start";

  const logo = header.logoUrl ? (
    <img
      src={header.logoUrl}
      alt={header.name || "Company logo"}
      className="doc-header-logo-img"
      style={{
        maxWidth: `${style.logoMaxWidthPt}pt`,
        maxHeight: `${style.logoMaxHeightPt}pt`,
      }}
    />
  ) : header.showLogo && !empty ? (
    <div
      className="doc-header-logo-placeholder"
      title="Upload a logo in Settings > Branding & Assets"
      data-editor-only="true"
    >
      <span>LOGO</span>
    </div>
  ) : null;

  const text = (
    <div
      className="doc-header-text"
      style={{ textAlign: style.align, flex: beside ? "1 1 0" : undefined, minWidth: 0 }}
    >
      {header.name !== "" && (
        <div
          className="doc-header-name"
          style={{
            fontSize: `${style.nameSizePt / 10}em`,
            lineHeight: 18 / 14,
            fontWeight: 700,
            color: nameInk,
          }}
        >
          {header.name}
        </div>
      )}
      {rows.map((row, index) => (
        <div
          key={`${index}-${row.text}`}
          className={row.arabic ? "doc-header-detail doc-header-ar-line" : "doc-header-detail"}
          dir={row.arabic ? "rtl" : undefined}
          style={{
            fontSize: `${style.detailSizePt / 10}em`,
            lineHeight: 12 / 9,
            color: detailInk,
            fontFamily: row.arabic ? "var(--doc-font-ar)" : undefined,
          }}
        >
          {row.text}
        </div>
      ))}
    </div>
  );

  return (
    <div
      className="doc-header"
      data-testid={ghost ? "company-header-repeat" : "company-header"}
      aria-hidden={ghost ? true : undefined}
      data-not-printed={notPrinted ? "true" : undefined}
      style={{
        paddingTop: offsetMm > 0 ? `${offsetMm}mm` : undefined,
        opacity: notPrinted ? 0.45 : undefined,
      }}
    >
      {notPrinted && !ghost && (
        <div className="doc-header-notice" data-editor-only="true">
          <Badge tone="neutral">Not printed: your letterhead provides these</Badge>
        </div>
      )}
      {empty ? (
        ghost ? null : (
          <p className="doc-header-empty" data-editor-only="true">
            Company details are not set
          </p>
        )
      ) : beside ? (
        <div className="doc-header-row" style={{ display: "flex", gap: "10pt", alignItems: "flex-start", flexDirection: style.logoPosition === "right" ? "row-reverse" : "row" }}>
          {logo && <div style={{ flex: "none" }}>{logo}</div>}
          {text}
        </div>
      ) : (
        <div className="doc-header-stack" style={{ display: "flex", flexDirection: "column", alignItems: flexAlign, gap: "8pt" }}>
          {logo}
          {text}
        </div>
      )}
    </div>
  );
};

/* 2. DocumentTitleBlockView */
export const DocumentTitleBlockView: FC<{
  block: DocumentTitleBlock;
  context: BlockRenderContext;
}> = ({ block: raw, context }) => {
  const r = useResolver(context);
  const block = { ...raw, title: r(raw.title), subtitle: raw.subtitle ? r(raw.subtitle) : raw.subtitle };
  const is3Col = block.layoutStyle === "center_title_ref_left_date_right";
  const isCenter = block.layoutStyle === "center_title_only";
  const isLeftOnly = block.layoutStyle === "left_title_only";

  const hasUnderline = block.underline !== undefined ? block.underline : is3Col;
  const titleUnderlineStyle = {
    textDecoration: hasUnderline ? "underline" : "none",
    textUnderlineOffset: "4px",
  };

  const sampleRef = context.organization ? "SAMPLE-001" : "INV-2026-0006";
  // The sample day. `dateFormat` writes it as the PDF does: `iso` (2026-11-24) or `long` (November 24, 2026); a title
  // block that says nothing keeps the canvas's own sample text.
  const sampleIso = context.organization
    ? new Date().toISOString().slice(0, 10)
    : "2026-09-29";
  const todayStr =
    block.dateFormat === "long"
      ? formatLongDate(sampleIso)
      : block.dateFormat === "iso"
        ? sampleIso
        : context.organization
          ? sampleIso
          : "September 29, 2026";

  if (context.chrome === "classic") {
    // The Flutter title strip, drawn from the same function as the PDF: the reference at the left margin, the title bold
    // black centred (or at the left), the date at the right margin, and a 60 pt rule under the title when asked.
    const referenceLabel = (block.referenceLabel ?? "").trim();
    // The PDF writes a date as ISO unless the block says long.
    const stripDate = block.dateFormat === "long" ? formatLongDate(sampleIso) : sampleIso;
    const dateLine = `${block.dateLabel?.trim() || "Date:"} ${stripDate}`.trim();
    const strip = classicTitleStrip({
      block,
      title: block.title,
      reference:
        block.showReferenceBadge === false ? "" : `${referenceLabel} ${sampleRef}`.trim(),
      date: block.showDate ? dateLine : "",
    });
    const centered = strip.align === "center";
    return (
      <div
        className="doc-title-container doc-title-classic"
        data-layout={block.layoutStyle ?? "left_title_badge_right"}
        data-align={strip.align}
      >
        <div className={`doc-title-classic-strip ${centered ? "is-centered" : "is-left"}`}>
          {centered && (
            <div className="doc-title-classic-left">{strip.left ?? ""}</div>
          )}
          <div className="doc-title-classic-title">
            <div className="doc-title-classic-text">{strip.title}</div>
            {strip.underline && <div className="doc-title-classic-rule" aria-hidden="true" />}
          </div>
          <div className="doc-title-classic-right">{strip.right ?? ""}</div>
        </div>
        {block.subtitle && <div className="doc-title-classic-line">{block.subtitle}</div>}
        {block.showDate && !stripCarriesDate(block) && (
          <div className="doc-title-classic-line">{dateLine}</div>
        )}
      </div>
    );
  }

  if (is3Col) {
    return (
      <div className="doc-title-container doc-title-3col">
        <div className="doc-title-ref-left">
          <span className="doc-title-meta-label">{block.referenceLabel ?? "Ref:"}</span>{" "}
          <span className="doc-title-meta-val">{sampleRef}</span>
        </div>
        <div className="doc-title-center">
          <div className="doc-title-text" style={titleUnderlineStyle}>
            {block.title}
          </div>
          {block.subtitle && <div className="doc-subtitle-text">{block.subtitle}</div>}
        </div>
        <div className="doc-title-date-right">
          <span className="doc-title-meta-label">{block.dateLabel ?? "Date:"}</span>{" "}
          <span className="doc-title-meta-val">{todayStr}</span>
        </div>
      </div>
    );
  }

  if (isCenter) {
    return (
      <div className="doc-title-container doc-title-center-only">
        <div className="doc-title-center">
          <div className="doc-title-text" style={titleUnderlineStyle}>
            {block.title}
          </div>
          {block.subtitle && <div className="doc-subtitle-text">{block.subtitle}</div>}
        </div>
      </div>
    );
  }

  return (
    <div className="doc-title-container">
      <div>
        <div className="doc-title-text" style={titleUnderlineStyle}>
          {block.title}
        </div>
        {block.subtitle && <div className="doc-subtitle-text">{block.subtitle}</div>}
      </div>
      {block.showReferenceBadge !== false && !isLeftOnly && (
        <div className="doc-ref-badge">
          {block.referenceLabel ?? "Ref #:"} {sampleRef}
        </div>
      )}
    </div>
  );
};

/* 3. PartyCardBlockView */

/**
 * The party card as the classic (Flutter-look) PDF prints it: no box and no fill, the title as typed ("To:", "To,", never
 * capitals, none when the design has none), the name in bold and the details as plain lines under it.
 */
const PlainPartyCard: FC<{ title: string; name: string; lines: string[] }> = ({
  title,
  name,
  lines,
}) => (
  <div className="party-card-container party-card-plain" data-party-style="plain">
    {title && <div className="party-card-title">{title}</div>}
    {name && <div className="party-card-name">{name}</div>}
    {lines.length > 0 && <div className="party-card-lines">{lines.join("\n")}</div>}
  </div>
);

export const PartyCardBlockView: FC<{
  block: PartyCardBlock;
  context: BlockRenderContext;
}> = ({ block, context }) => {
  const r = useResolver(context);
  // The client's tax number prints on a client card only, when it is on and the document has one: the canvas shows the
  // sample client's, labelled like the PDF does (the design's tax label). Never a made-up number on any other card.
  const clientTaxId =
    block.partyType === "client" && block.showTaxId !== false
      ? r("{{client.tax_id}}").trim()
      : "";
  const taxLabel = context.brand.trnLabel.replace(/:?\s*$/, "") || "Tax number";
  if (block.partyType !== "client") {
    // Any other card is the organization's own, exactly as the PDF prints it (schema-to-pdf `partyBlocks`): a custom
    // name alone, else the organization's name, address, email, phone and (when "show tax number" is on) its tax
    // number. Only values the organization has are shown; nothing is invented and no sample client appears here.
    const org = (context.organization ?? {}) as Record<string, unknown>;
    const orgText = (key: string) => {
      const value = org[key];
      return typeof value === "string" ? value.trim() : "";
    };
    const custom = r(block.customPartyName).trim();
    const name = custom || orgText("name");
    const details = custom
      ? []
      : [
          ...(block.showAddress !== false
            ? splitAddressLines(orgText("address"))
            : []),
          block.showEmail !== false && orgText("email"),
          block.showPhone !== false && orgText("phone"),
        ].filter((line): line is string => !!line);
    const orgTaxId =
      !custom && block.showTrn !== false ? orgText("tax_id") : "";
    if (context.chrome === "classic")
      return (
        <PlainPartyCard
          title={r(block.title)}
          name={name || "Your company name"}
          lines={[...details, ...(orgTaxId ? [`${taxLabel}: ${orgTaxId}`] : [])]}
        />
      );
    return (
      <div className="party-card-container">
        {r(block.title) && <div className="party-card-title">{r(block.title)}</div>}
        <div className="party-card-name">{name || "Your company name"}</div>
        {details.map((line) => (
          <div key={line} style={{ color: "var(--doc-muted-color)", marginBottom: "2px" }}>
            {line}
          </div>
        ))}
        {orgTaxId && (
          <div className="doc-trn-badge" style={{ marginTop: "4px" }}>
            {`${taxLabel}: ${orgTaxId}`}
          </div>
        )}
      </div>
    );
  }
  if (context.chrome === "classic")
    return (
      <PlainPartyCard
        title={r(block.title)}
        name={r(block.customPartyName) || "Sample Client"}
        lines={[
          ...(block.showAddress !== false ? ["Sample address, Sample city"] : []),
          ...(block.showEmail !== false ? ["sample.client@example.com"] : []),
          ...(clientTaxId ? [`${taxLabel}: ${clientTaxId}`] : []),
        ]}
      />
    );
  return (
    <div className="party-card-container">
      <div className="party-card-title">{r(block.title) || "Billed To / Recipient"}</div>
      <div className="party-card-name">
        {r(block.customPartyName) || "Sample Client"}
      </div>
      {block.showAddress !== false && (
        <div style={{ color: "var(--doc-muted-color)", marginBottom: "2px" }}>
          Sample address, Sample city
        </div>
      )}
      {block.showEmail !== false && (
        <div style={{ color: "var(--doc-muted-color)", marginBottom: "2px" }}>
          sample.client@example.com
        </div>
      )}
      {clientTaxId && (
        <div className="doc-trn-badge" style={{ marginTop: "4px" }}>
          {`${taxLabel}: ${clientTaxId}`}
        </div>
      )}
    </div>
  );
};

/* 4. KeyValueGridBlockView */
export const KeyValueGridBlockView: FC<{
  block: KeyValueGridBlock;
  context: BlockRenderContext;
}> = ({ block, context }) => {
  const r = useResolver(context);

  return (
    <div className="kv-grid-container">
      {block.pairs.map((pair, idx) => {
        const val = r(pair.value);
        return (
          <div key={idx} className="kv-grid-row">
            <div className="kv-grid-label">{r(pair.label)}</div>
            <div className="kv-grid-value">{val}</div>
          </div>
        );
      })}
    </div>
  );
};

export function sanitizeHtml(html: string): string {
  return sanitizeRichText(html) || "<p>No content specified.</p>";
}

/* 5. RichTextSectionBlockView */
export const RichTextSectionBlockView: FC<{
  block: RichTextSectionBlock;
  context: BlockRenderContext;
}> = ({ block, context }) => {
  const r = useResolver(context);
  // A notes / terms section with no written content and `listStyle: "bullets"` prints the document's own text, a bullet per line.
  const section = sectionOfBlock(block);
  if (
    block.listStyle === "bullets" &&
    (section === "notes" || section === "terms") &&
    !sanitizeRichText(block.contentHtml).replace(/<[^>]*>/g, "").trim()
  )
    return (
      <div className="rich-text-container">
        {block.title && <div className="rich-text-title">{r(block.title)}</div>}
        <BulletLines
          lines={r(section === "notes" ? "{{doc.notes}}" : "{{doc.payment_terms}}").split(/\r?\n/)}
        />
      </div>
    );
  // Sanitise first, then fill the variables with escaped values, so a value can never add markup.
  const html = sanitizeHtml(block.contentHtml).replace(/\{\{\s*[\w.]+\s*\}\}/g, (whole) => {
    const filled = r(whole);
    return filled === whole ? whole : escapeHtml(filled);
  });
  return (
    <div className="rich-text-container">
      {block.title && <div className="rich-text-title">{r(block.title)}</div>}
      <div
        dangerouslySetInnerHTML={{
          __html: html,
        }}
      />
    </div>
  );
};

/* 6. DynamicTableBlockView */

/** The columns that hold a count, not money: the PDF prints them as they are. */
const QUANTITY_KEY = /qty|quantity/i;

export const DynamicTableBlockView: FC<{
  block: DynamicTableBlock;
  context: BlockRenderContext;
}> = ({ block, context }) => {
  const visibleCols = block.columns.filter((c) => c.visible);
  // The sample items of a plain item table are the preview PDF's own (`sample-data.ts`): the same lines, serials 1..n and
  // amounts spelled as the PDF spells them. A table with rows of its own, or a progress valuation, keeps its own sample.
  const sharedSample = !block.sampleRows && !block.isProgressValuation;
  const currency = context.organization?.currency || "AED";

  // Sample data for progress valuation or standard BOQ
  const sampleRows =
    block.sampleRows ??
    (block.isProgressValuation
      ? block.columns.some(
          (c) =>
            c.key === "certified_current_amount" ||
            c.key === "contract_value",
        )
        ? [
            {
              sn: "1",
              description: "MEASURED WORK AT SITE",
              contract_value: 103932,
              certified_amount: 52246,
              previous: 0,
              certified_current_amount: 52246,
            },
            {
              sn: "2",
              description: "NET CERTIFIED VALUE",
              contract_value: 0,
              certified_amount: 52246,
              previous: 0,
              certified_current_amount: 52246,
            },
            {
              sn: "3",
              description: "RETENTION LESS 10%",
              contract_value: 0,
              certified_amount: 5224.6,
              previous: 0,
              certified_current_amount: 5224.6,
            },
            {
              sn: "4",
              description: "NET CERTIFIED VALUE AFTER RETENTION",
              contract_value: 0,
              certified_amount: 47021.4,
              previous: 0,
              certified_current_amount: 47021.4,
            },
            {
              sn: "5",
              description: "VALUE ADDED TAX (VAT) 5%",
              contract_value: 0,
              certified_amount: 2351.07,
              previous: 0,
              certified_current_amount: 2351.07,
            },
            {
              sn: "6",
              description: "TOTAL AMOUNT CURRENT CERTIFICATE",
              contract_value: 103932,
              certified_amount: 49372.47,
              previous: 0,
              certified_current_amount: 49372.47,
            },
          ]
        : [
            {
              item_number: "1.1",
              description: "Supply and installation of main distribution board (MDB)",
              uom: "Set",
              contract_qty: 2,
              rate: 45000,
              previous_qty: 1,
              current_qty: 1,
            },
            {
              item_number: "1.2",
              description: "Sub-main cables 4C x 70 sq.mm XLPE/SWA/PVC",
              uom: "Mtr",
              contract_qty: 650,
              rate: 180,
              previous_qty: 250,
              current_qty: 300,
            },
            {
              item_number: "2.1",
              description: "Final circuit wiring for lighting fixtures in conduits",
              uom: "Point",
              contract_qty: 1200,
              rate: 65,
              previous_qty: 400,
              current_qty: 500,
            },
          ]
      : sampleTableRows());

  const headerClass = `header-${block.headerStyle || "solid"}`;
  const gridClass = `grid-${block.gridStyle || "bordered"}`;
  const densityClass = `density-${block.density || "standard"}`;
  // The classic grid is black unless the design gives it a colour (#RRGGBB), as the PDF engine reads it.
  const gridColor =
    block.gridStyle === "classic" && /^#[0-9a-f]{6}$/i.test(block.gridColor ?? "") ? block.gridColor : undefined;
  // The Flutter heading looks centre their text (the PDF does); the others follow the column's alignment.
  const centredHeading = block.headerStyle === "black" || block.headerStyle === "plain";

  // Section banner (opt-in): a row whose first cell spans the table, bold on a grey fill. It needs at least two columns,
  // as in the PDF. A sample banner opens the sample rows.
  const banner = block.bannerRows === true && visibleCols.length > 1;
  const bannerFill = block.bannerFill ?? "grey100";

  // Subtotal row (opt-in): every table of the design with showSubtotals enabled ends with one, including the last and
  // single tables. The label sits right aligned across the cells before the amount column, the sum under the amount
  // column (the PDF's rule: the amount column cannot be the first one).
  const tableIds = context.tableBlockIds ?? [];
  const tablePosition = tableIds.indexOf(block.id);
  const amountAt = (() => {
    for (let at = visibleCols.length - 1; at >= 0; at -= 1)
      if (/amount|total|value/i.test(visibleCols[at]!.key)) return at;
    return visibleCols.length - 1;
  })();
  const subtotal =
    block.showSubtotals === true &&
    tablePosition >= 0 &&
    amountAt >= 1 &&
    sampleRows.length > 0;
  const subtotalValue = (() => {
    if (!subtotal) return 0;
    const col = visibleCols[amountAt]!;
    return sampleRows.reduce((sum, row) => {
      const raw = col.formula
        ? evaluateTableFormula(col.formula, row)
        : (row as Record<string, unknown>)[col.key];
      const value = Number(raw);
      return Number.isFinite(value) ? sum + value : sum;
    }, 0);
  })();

  return (
    <div className="doc-table-container">
      <table
        className={`doc-table ${gridClass} ${densityClass}`}
        style={gridColor ? ({ "--doc-grid-color": gridColor } as CSSProperties) : undefined}
      >
        <thead>
          <tr>
            {visibleCols.map((col) => (
              <th
                key={col.id}
                className={headerClass}
                style={{
                  width: `${col.widthPct}%`,
                  textAlign: centredHeading ? "center" : col.align || "left",
                }}
              >
                {col.header || col.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {banner && (
            <tr className={`doc-table-banner banner-${bannerFill}`}>
              <td colSpan={visibleCols.length}>{SAMPLE_BANNER}</td>
            </tr>
          )}
          {sampleRows.map((row, rowIdx) => (
            <tr key={rowIdx}>
              {visibleCols.map((col) => {
                let cellVal: string | number = (row as Record<string, unknown>)[col.key] as string | number;
                if (sharedSample) {
                  // As the PDF prints a table cell: a plain decimal for money, the quantity as a whole.
                  if (col.formula) cellVal = evaluateTableFormula(col.formula, row);
                  if (typeof cellVal === "number")
                    cellVal = QUANTITY_KEY.test(col.key)
                      ? String(cellVal)
                      : sampleCellMoney(cellVal, currency);
                } else if (col.formula) {
                  cellVal = evaluateTableFormula(col.formula, row);
                  if (col.key === "work_done_pct") {
                    cellVal = `${cellVal}%`;
                  } else {
                    cellVal = formatNumber(Number(cellVal), {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    });
                  }
                } else if (typeof cellVal === "number" && col.key !== "item_number" && col.key !== "sn") {
                  cellVal = formatNumber(cellVal, {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  });
                }
                return (
                  <td
                    key={col.id}
                    style={{ textAlign: col.align || "left" }}
                  >
                    {cellVal ?? "—"}
                  </td>
                );
              })}
            </tr>
          ))}
          {subtotal && (
            <tr className="doc-table-subtotal">
              <td colSpan={amountAt}>Subtotal</td>
              <td>
                {sharedSample
                  ? sampleCellMoney(subtotalValue, currency)
                  : formatNumber(subtotalValue, {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    })}
              </td>
              {visibleCols.slice(amountAt + 1).map((col) => (
                <td key={col.id} />
              ))}
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
};

/* 16. RosterTableBlockView */
export const RosterTableBlockView: FC<{
  block: RosterTableBlock;
  context: BlockRenderContext;
}> = ({ block, context }) => {
  const resolveText = useResolver(context);
  const densityClass = `density-${block.density ?? "compact"}`;
  const gridClass = `grid-${block.gridStyle ?? "bordered"}`;
  const headerClass = `header-${block.headerStyle ?? "subtle"}`;
  const gridColor =
    block.gridStyle === "classic" && /^#[0-9a-f]{6}$/i.test(block.gridColor ?? "")
      ? block.gridColor
      : undefined;
  const centredHeading =
    block.headerStyle === "black" || block.headerStyle === "plain";
  const cols = block.columns.filter((c) => c.visible !== false);
  const totalWeight = cols.reduce((sum, c) => sum + (c.widthPct || 1), 0) || 1;
  const formatRowNo = (idx: number, fmt?: "plain" | "dot" | "padded") => {
    const n = idx + 1;
    if (fmt === "dot") return `${n}.`;
    if (fmt === "padded") return String(n).padStart(2, "0");
    return String(n);
  };
  return (
    <div className="doc-custom-table-block" data-testid={`roster-table-${block.id}`}>
      {block.title && (
        <div
          className="doc-section-title"
          style={{ marginBottom: "4pt", fontWeight: 600 }}
        >
          {resolveText(block.title)}
        </div>
      )}
      <table
        className={`doc-table ${densityClass} ${gridClass}`}
        style={gridColor ? ({ "--doc-grid-color": gridColor } as CSSProperties) : undefined}
      >
        <thead>
          <tr>
            {cols.map((col) => (
              <th
                key={col.id}
                className={headerClass}
                style={{
                  width: `${((col.widthPct || 1) / totalWeight) * 100}%`,
                  textAlign: centredHeading ? "center" : (col.align ?? "left"),
                }}
              >
                {resolveText(col.label)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {SAMPLE_ROSTER_WORKERS.map((worker, rowIdx) => (
            <tr key={rowIdx}>
              {cols.map((col) => {
                const raw =
                  col.key === "row_number"
                    ? formatRowNo(rowIdx, col.numberFormat)
                    : String(worker[col.key] ?? "");
                return (
                  <td key={col.id} style={{ textAlign: col.align ?? "left" }}>
                    {col.uppercase ? raw.toUpperCase() : raw}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

/* 17. CalloutBoxBlockView */
export const CalloutBoxBlockView: FC<{
  block: CalloutBoxBlock;
  context: BlockRenderContext;
}> = ({ block, context }) => {
  const resolveText = useResolver(context);
  const html = sanitizeHtml(block.contentHtml).replace(/\{\{\s*[\w.]+\s*\}\}/g, (whole) => {
    const filled = resolveText(whole);
    return filled === whole ? whole : escapeHtml(filled);
  });
  return (
    <div
      className="rich-text-container"
      data-testid={`callout-box-${block.id}`}
      style={{
        borderStyle: "solid",
        borderColor: block.borderColor ?? "#cbd5e1",
        borderWidth: `${block.borderWidthPt ?? 1}pt`,
        backgroundColor: block.backgroundColor ?? "#f8fafc",
        padding: `${block.paddingPt ?? 10}pt`,
      }}
    >
      {block.title && (
        <div className="rich-text-title" style={{ marginBottom: "4pt", fontWeight: 600 }}>
          {resolveText(block.title)}
        </div>
      )}
      <div dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );
};

/**
 * A tax or retention line of the ruled totals, labelled as the PDF labels it: the rate is written as typed (up to two
 * decimals, trailing zeros trimmed: 7.5%, 5%, 12.25%), never rounded to a whole number. A rate already in the label is
 * replaced, otherwise it is added in brackets.
 */
export function ruledPercentLabel(label: string, percent: number): string {
  const text = formatNumber(percent, { maximumFractionDigits: 2 });
  return /\d+(\.\d+)?\s*%/.test(label)
    ? label.replace(/\d+(\.\d+)?\s*%/, `${text}%`)
    : `${label} (${text}%)`;
}

/**
 * A sample money line spelled as the PDF spells one (`formatMoney` in en-US, with the currency's own number of decimals:
 * KWD 3, JPY 0). Text that is not a currency keeps the plain two-decimal form.
 */
function sampleMoneyMinor(minor: number, currency: string): string {
  try {
    return formatMoney(minor, currency, "en-US").replaceAll(" ", " ");
  } catch {
    const exponent = exponentForCurrency(currency);
    const scale = 10 ** exponent;
    return `${minor < 0 ? "-" : ""}${currency} ${formatNumber(Math.abs(minor) / scale, {
      minimumFractionDigits: exponent,
      maximumFractionDigits: exponent,
    })}`;
  }
}

/** The sample amounts a totals block reads (a document's breakdown in major units, or a certificate's). */
interface SampleTotals {
  subtotal: number;
  discountAmount: number;
  taxAmount: number;
  shippingCharges: number;
  adjustment: number;
  roundOff: number;
  grossTotal: number;
  previouslyCertified: number;
  advanceRecoveryAmount: number;
  retentionAmount: number;
  vatAmount: number;
  balanceDue: number;
  grandTotal: number;
}

/** The kinds the PDF leaves out of the totals when the document's amount for them is nothing. */
const OMITTED_WHEN_ZERO = new Set(["discount", "shipping", "adjustment", "round_off"]);

/* 7. WaterfallTotalsBlockView */
export const WaterfallTotalsBlockView: FC<{
  block: WaterfallTotalsBlock;
  context: BlockRenderContext;
}> = ({ block, context }) => {
  const visibleItems = block.items.filter((i) => i.visible);

  const hasInvoiceItems = visibleItems.some(
    (i) =>
      i.kind === "discount" ||
      i.kind === "tax" ||
      i.kind === "shipping" ||
      i.kind === "adjustment" ||
      i.kind === "round_off" ||
      i.kind === "gross_total" ||
      i.kind === "balance_due",
  );

  const isIpc = visibleItems.some((i) => i.kind === "previously_certified");
  // An invoice or quote shows the preview PDF's own sample totals (`sample-data.ts`, by the same breakdown code a document
  // uses); only a progress certificate (and no invoice-style line) keeps its certificate sample.
  const certificate = isIpc && !hasInvoiceItems;

  const curr = block.currency || context.organization?.currency || "AED";
  const exponent = exponentForCurrency(curr);
  const major = (minor: number) => minor / 10 ** exponent;
  const sample = sampleBreakdown(exponent);
  const totals: SampleTotals = certificate
    ? calculateWaterfallTotals({
        subtotal: 250000,
        previouslyCertified: 100000,
        advanceRecoveryPercent: 10,
        retentionPercent: 10,
        vatPercent: SAMPLE_TAX_PERCENT,
        isProgressiveValuation: true,
      })
    : {
        subtotal: major(sample.subtotal),
        discountAmount: major(sample.discount),
        taxAmount: major(sample.tax),
        shippingCharges: major(sample.shipping),
        adjustment: major(sample.adjustment),
        roundOff: major(sample.roundOff),
        grossTotal: major(sample.total),
        previouslyCertified: 0,
        advanceRecoveryAmount: 0,
        retentionAmount: major(sample.retention),
        vatAmount: major(sample.tax),
        balanceDue: major(sample.balance),
        grandTotal: major(sample.total),
      };
  // The sample grand total in minor units (exact for the currency's decimal places), spelled out as the PDF spells a total.
  const sampleWords = amountInWords(Math.round(totals.grandTotal * 10 ** exponent), curr);

  const getAmount = (item: WaterfallItem): { val: number; isNegative: boolean } => {
    if (typeof item.customValue === "number") {
      const isNeg =
        item.kind === "discount" ||
        item.kind === "retention" ||
        item.kind === "advance_recovery" ||
        item.kind === "previously_certified";
      return { val: item.customValue, isNegative: isNeg };
    }

    switch (item.kind) {
      case "subtotal":
        return { val: totals.subtotal, isNegative: false };
      case "discount":
        return { val: totals.discountAmount, isNegative: true };
      case "tax":
        return { val: totals.taxAmount, isNegative: false };
      case "shipping":
        return { val: totals.shippingCharges, isNegative: false };
      case "adjustment":
        return { val: totals.adjustment, isNegative: false };
      case "round_off":
        return { val: totals.roundOff, isNegative: false };
      case "gross_total":
        return { val: totals.grossTotal, isNegative: false };
      case "previously_certified":
        return { val: totals.previouslyCertified, isNegative: true };
      case "advance_recovery":
        return { val: totals.advanceRecoveryAmount, isNegative: true };
      case "retention":
        return { val: totals.retentionAmount, isNegative: true };
      case "vat":
        return { val: totals.vatAmount, isNegative: false };
      case "balance_due":
        return { val: totals.balanceDue, isNegative: false };
      case "grand_total":
      default:
        return { val: totals.grandTotal, isNegative: false };
    }
  };

  // As in the PDF, a discount, shipping, adjustment or round off line with nothing to show is not printed,
  // and gross_total is omitted when retention is not active alongside a closing total line.
  const hasVisibleRetention = visibleItems.some((i) => i.kind === "retention");
  const hasClosingTotal = visibleItems.some(
    (i) => i.kind === "balance_due" || i.kind === "grand_total",
  );
  const shownItems = visibleItems.filter(
    (item) =>
      !(item.kind === "gross_total" && !hasVisibleRetention && hasClosingTotal) &&
      (certificate ||
        typeof item.customValue === "number" ||
        !OMITTED_WHEN_ZERO.has(item.kind) ||
        getAmount(item).val !== 0),
  );

  // The ruled look (opt-in, the Flutter totals): a 240 pt box, plain grey lines, and the last total line bold between two
  // 1 pt black rules; no brand colour, so neither the boxed nor the clean-ruled classes apply.
  const ruled = block.totalsStyle === "ruled";
  const isCleanRuled =
    !ruled && (block.layoutStyle === "clean_ruled" || hasInvoiceItems);
  const isTotalLine = (item: WaterfallItem) =>
    item.kind === "grand_total" ||
    item.kind === "balance_due" ||
    item.label.toLowerCase().includes("balance due");
  // The PDF makes the last of the total lines (gross, grand, balance due) the ruled one.
  const finalItem = [...shownItems]
    .reverse()
    .find((item) => isTotalLine(item) || item.kind === "gross_total");
  // `full_width` stretches the lines over the whole page (the default compact card sits at the right). The ruled box is
  // always the 240 pt box at the right edge, so it never takes the alignment.
  const isFullWidth = !ruled && block.totalsAlign === "full_width";
  const sampleRetentionPercent = certificate ? 10 : SAMPLE_RETENTION_PERCENT;

  return (
    <div
      className={`waterfall-totals-container ${ruled ? "waterfall-ruled" : isCleanRuled ? "clean-ruled" : ""} ${isFullWidth ? "is-full-width" : ""}`}
      data-totals-style={ruled ? "ruled" : undefined}
    >
      {shownItems.map((item) => {
        const { val, isNegative } = getAmount(item);
        const isFinal = ruled && item === finalItem;
        const isGrand = ruled ? isFinal : isTotalLine(item);
        const label =
          ruled && (item.kind === "tax" || item.kind === "vat")
            ? ruledPercentLabel(item.label, SAMPLE_TAX_PERCENT)
            : ruled && item.kind === "retention" && sampleRetentionPercent > 0
              ? ruledPercentLabel(item.label, sampleRetentionPercent)
              : item.label;

        const formattedAmt = sampleMoneyMinor(
          (isNegative ? -1 : 1) *
            toMinor(Math.abs(val), exponentForCurrency(curr)),
          curr,
        );

        const releaseText =
          item.releaseDate && !item.label.includes(item.releaseDate)
            ? ` (Release: ${item.releaseDate})`
            : "";

        // `taxDisplay: cgst_sgst` shows the tax as two lines at half the rate, split by the same function as the PDF
        // (CGST takes the ceiling half), so the two always add up to the tax line.
        if (
          (item.kind === "tax" || item.kind === "vat") &&
          block.taxDisplay === "cgst_sgst"
        ) {
          const scale = 10 ** exponentForCurrency(curr);
          const split = splitGstTax(Math.round(Math.abs(val) * scale), false);
          const half = formatTaxRate(SAMPLE_TAX_PERCENT / 2);
          return [
            ["cgst", `CGST (${half})`, split.cgstMinor],
            ["sgst", `SGST (${half})`, split.sgstMinor],
          ].map(([key, label, minor]) => (
            <div key={`${item.id}-${key}`} className="waterfall-item-row">
              <span className="waterfall-item-label">{label}</span>
              <span className="waterfall-item-value">
                {sampleMoneyMinor(minor as number, curr)}
              </span>
            </div>
          ));
        }

        return (
          <div
            key={item.id}
            className={`waterfall-item-row ${isGrand ? (ruled ? "is-ruled-final" : "is-balance-due is-grand-total") : ""}`}
          >
            <span className="waterfall-item-label">
              {label}
              {releaseText}
            </span>
            <span className="waterfall-item-value">{formattedAmt}</span>
          </div>
        );
      })}

      {/* Off unless exactly true, like the inspector toggle and the PDF; the sample total is spelled by the PDF's own module. */}
      {block.showAmountInWords === true && sampleWords && (
        <div className="waterfall-amount-words">
          Amount in words: {sampleWords}
        </div>
      )}
    </div>
  );
};

/** One typed field (from the Signers and fields drawer): only what its type needs is drawn. */
const TypedFieldColumn: FC<{
  col: SignatureColumn;
  fieldType: TemplateFieldType;
  context: BlockRenderContext;
}> = ({ col, fieldType, context }) => {
  const signer = col.name || "Signer 1";
  const needsBox = fieldType === "signature" || fieldType === "initials";
  let value: string | null = null;
  if (fieldType === "full_name") value = signer;
  else if (fieldType === "email_address") value = "signer@example.com";
  else if (fieldType === "title") value = "Title";
  else if (fieldType === "company")
    value = context.organization?.name || "Company name";
  return (
    <div className="sig-col" data-field-type={fieldType}>
      <div className="sig-col-label">{col.label}</div>
      {needsBox && (
        <div
          className="sig-bounding-box"
          role="img"
          aria-label={`${col.label} box for ${signer}`}
        >
          <span className="sig-box-tag">
            {fieldType === "initials" ? "Initials" : "Signature"}
          </span>
        </div>
      )}
      {fieldType === "checkbox" && (
        <div className="sig-checkbox" aria-hidden="true" />
      )}
      {value !== null && <div className="sig-field-value">{value}</div>}
      {fieldType === "date_signed" && (
        <div
          className="sig-date-slot"
          style={{ fontSize: "9.5px", color: "var(--doc-muted-color)" }}
        >
          Date: 04 Nov 2026
        </div>
      )}
      {(needsBox || fieldType === "textbox") && <div className="sig-col-line" />}
      <div style={{ color: "var(--doc-muted-color)", fontSize: "10px" }}>
        {signer}
      </div>
    </div>
  );
};

/* 8. SignatureMatrixBlockView */
export const SignatureMatrixBlockView: FC<{
  block: SignatureMatrixBlock;
  context: BlockRenderContext;
}> = ({ block, context }) => {
  const [activeSlotIdx, setActiveSlotIdx] = useState<number | null>(0);
  const cols = block.columns;
  const gridStyle = {
    gridTemplateColumns: `repeat(${Math.min(cols.length, 4)}, 1fr)`,
  };

  return (
    <div className="signature-matrix-container" style={gridStyle}>
      {cols.map((col, idx) => {
        const isActive = activeSlotIdx === idx;
        if (col.fieldType) {
          return (
            <TypedFieldColumn
              key={idx}
              col={col}
              fieldType={col.fieldType}
              context={context}
            />
          );
        }
        return (
          <div key={idx} className="sig-col">
            <div className="sig-col-label">{col.label}</div>

            {/* Interactive signature bounding box */}
            <div
              className={`sig-bounding-box ${isActive ? "active-signature-box" : ""}`}
              onClick={() => setActiveSlotIdx(idx)}
              role="button"
              tabIndex={0}
              aria-label={`Signature slot for ${col.name || col.label}`}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setActiveSlotIdx(idx);
                }
              }}
            >
              {isActive && <span className="sig-box-tag">Signature</span>}
              <svg
                className="sig-vector-signature"
                viewBox="0 0 200 60"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
                aria-label="Signature vector"
              >
                <path
                  d="M 20 44 C 32 32, 48 14, 56 18 C 64 22, 58 46, 72 40 C 84 34, 102 12, 110 16 C 118 20, 102 48, 126 42 C 146 37, 168 22, 185 26"
                  stroke="var(--primary, #0284C7)"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <path
                  d="M 45 42 C 75 40, 125 41, 175 38"
                  stroke="var(--primary, #0284C7)"
                  strokeWidth="1.2"
                  strokeLinecap="round"
                  opacity="0.5"
                />
              </svg>
            </div>

            <div className="sig-col-line" />
            <div style={{ fontWeight: 700, fontSize: "11px" }}>
              {col.name || (idx === 0 ? (context.organization?.name || "Authorized Signatory") : "Authorized Signatory")}
            </div>
            <div style={{ color: "var(--doc-muted-color)", fontSize: "10px" }}>
              {col.designation || "Signatory"}
            </div>
            {col.date !== false && (
              <div
                className="sig-date-slot"
                style={{ fontSize: "9.5px", color: "var(--doc-muted-color)", marginTop: "4px" }}
              >
                Date: 04 Nov 2026
              </div>
            )}
            {col.stamp && (
              <div className="sig-stamp-box sig-stamp-badge">Official Stamp</div>
            )}
          </div>
        );
      })}
    </div>
  );
};

/* 9. PaymentTermsBlockView */
export const PaymentTermsBlockView: FC<{
  block: PaymentTermsBlock;
  context: BlockRenderContext;
}> = ({ block, context }) => {
  const r = useResolver(context);
  const title = r(block.title ?? "Payment Terms:");
  if (block.listStyle === "bullets")
    return (
      <div className="payment-terms-container">
        {title && <div className="payment-terms-title">{title}</div>}
        <BulletLines lines={(block.terms || []).flatMap((term) => r(term).split(/\r?\n/))} />
      </div>
    );
  return (
    <div className="payment-terms-container">
      {title && <div className="payment-terms-title">{title}</div>}
      <ul className="payment-terms-list">
        {(block.terms || []).map((term, idx) => (
          <li key={idx} className="payment-terms-item">
            {r(term)}
          </li>
        ))}
      </ul>
    </div>
  );
};

/* 10. BankDetailsBlockView */
export const BankDetailsBlockView: FC<{
  block: BankDetailsBlock;
  context: BlockRenderContext;
}> = ({ block, context }) => {
  const r = useResolver(context);
  const orgBank = (context.organization as Record<string, unknown> | undefined)?.bank_details;
  const hasOrgBank = typeof orgBank === "string" && orgBank.trim() !== "";
  const hasLegacyFields = Boolean(
    block.accountName.trim() ||
      block.accountNumber.trim() ||
      block.iban.trim() ||
      block.bankName.trim() ||
      block.branch?.trim() ||
      block.swiftCode?.trim(),
  );
  const resolvedBankText = hasOrgBank
    ? (orgBank as string)
    : hasLegacyFields
      ? ""
      : SAMPLE_BANK_TEXT;
  if (block.style === "box")
    return <BankBoxView block={block} resolve={r} documentText={resolvedBankText} />;

  // Plain lines: pull live Org Settings bank_details first; fall back to legacy block fields or sample text when empty.
  const rows =
    resolvedBankText !== ""
      ? bankBoxRows(block, resolvedBankText)
      : [
          block.accountName.trim() && { label: "Account Name", value: block.accountName.trim() },
          block.accountNumber.trim() && { label: "Account No", value: block.accountNumber.trim() },
          block.iban.trim() && { label: "IBAN", value: block.iban.trim() },
          block.bankName.trim() && { label: "Bank Name", value: block.bankName.trim() },
          block.branch?.trim() && { label: "Branch", value: block.branch.trim() },
          block.swiftCode?.trim() && { label: "SWIFT CODE", value: block.swiftCode.trim() },
        ].filter((row): row is { label: string; value: string } => Boolean(row));

  return (
    <div className="doc-bank-card">
      {block.title && <div className="bank-card-title">{r(block.title)}</div>}
      <div className="bank-grid">
        {rows.map((row, idx) =>
          row.label ? (
            <div key={idx} className="contents">
              <span className="bank-label">{row.label}:</span>
              <span className="bank-value">{row.value}</span>
            </div>
          ) : (
            <span key={idx} className="bank-value col-span-2">
              {row.value}
            </span>
          ),
        )}
      </div>
    </div>
  );
};

/* 11-14. Free-form blocks: text, image, divider, spacer */

/** The document canvas colour for a named palette colour. Mirrors the PDF engine, which has the same names. */
const BLOCK_COLOR_VAR: Record<BlockColor, string> = {
  default: "var(--doc-text-color)",
  muted: "var(--doc-muted-color)",
  accent: "var(--doc-accent-color)",
  success: "#188044",
  warning: "#b36b0a",
  danger: "#bf2626",
};

const TEXT_LEVEL_STYLE = {
  h1: { fontSize: "22px", fontWeight: 700, lineHeight: 1.25 },
  h2: { fontSize: "17px", fontWeight: 700, lineHeight: 1.3 },
  h3: { fontSize: "14px", fontWeight: 700, lineHeight: 1.3 },
  paragraph: { fontSize: "12px", fontWeight: 400, lineHeight: 1.5 },
} as const;

export const TextBlockView: FC<{
  block: TextBlock;
  context: BlockRenderContext;
}> = ({ block, context }) => {
  const r = useResolver(context);
  const level = block.level ?? "paragraph";
  const base = TEXT_LEVEL_STYLE[level];
  const value = r(block.text);
  return (
    <div
      className="doc-text-block"
      data-level={level}
      style={{
        ...base,
        fontWeight: level === "paragraph" ? (block.bold ? 700 : 400) : block.bold === false ? 400 : 700,
        fontStyle: block.italic ? "italic" : "normal",
        textAlign: block.align ?? "left",
        color: BLOCK_COLOR_VAR[block.color ?? "default"],
        whiteSpace: "pre-wrap",
        overflowWrap: "anywhere",
      }}
    >
      {value || <span style={{ color: "var(--doc-muted-color)" }}>Empty text</span>}
    </div>
  );
};

const IMAGE_BOX: Record<NonNullable<ImageBlock["size"]>, { w: number; h: number }> = {
  small: { w: 80, h: 40 },
  medium: { w: 150, h: 75 },
  large: { w: 240, h: 120 },
};
const IMAGE_SOURCE_LABEL: Record<ImageBlock["source"], string> = {
  logo: "Company logo",
  letterhead: "Letterhead",
  stamp: "Company stamp",
  signature: "Signature",
};

/** The organization asset an image block names, or null when it has none. */
export function imageBlockUrl(
  block: ImageBlock,
  organization: Organization | undefined,
): string | null {
  const record = organization as Record<string, unknown> | undefined;
  const url = record?.[`${block.source}_url`];
  return typeof url === "string" && url ? url : null;
}

export const ImageBlockView: FC<{
  block: ImageBlock;
  context: BlockRenderContext;
}> = ({ block, context }) => {
  const box = IMAGE_BOX[block.size ?? "medium"];
  const url = imageBlockUrl(block, context.organization);
  const justify =
    block.align === "right" ? "flex-end" : block.align === "center" ? "center" : "flex-start";
  const label = IMAGE_SOURCE_LABEL[block.source] ?? "Image";
  return (
    <div className="doc-image-block" style={{ display: "flex", justifyContent: justify }}>
      {url ? (
        <img
          src={url}
          alt={block.alt?.trim() || label}
          style={{ maxWidth: box.w, maxHeight: box.h, objectFit: "contain" }}
        />
      ) : (
        <div
          className="doc-image-placeholder"
          role="img"
          aria-label={`${label} (not set)`}
          style={{
            width: box.w,
            height: box.h,
            border: "1px dashed var(--doc-border-color)",
            color: "var(--doc-muted-color)",
            fontSize: "10px",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            textAlign: "center",
          }}
        >
          {label}
          <br />
          not set
        </div>
      )}
    </div>
  );
};

export const DividerBlockView: FC<{ block: DividerBlock }> = ({ block }) => (
  <div
    className="doc-divider-block"
    role="separator"
    style={{
      borderTop: `${block.thickness ?? 0.5}pt solid ${
        block.color && block.color !== "default"
          ? BLOCK_COLOR_VAR[block.color]
          : "var(--doc-border-color)"
      }`,
      marginTop: `${block.spacingMm ?? 3}mm`,
      marginBottom: `${block.spacingMm ?? 3}mm`,
    }}
  />
);

/** A dashed line labelled "Page break" (the label also says the condition when the break is conditional). */
export const PageBreakBlockView: FC<{ block: PageBreakBlock }> = ({ block }) => (
  <div
    className="doc-page-break-block"
    role="separator"
    aria-label="Page break"
    data-min-remaining-mm={block.minRemainingMm}
  >
    <span className="doc-page-break-label">
      {block.minRemainingMm
        ? `Page break (only if less than ${block.minRemainingMm} mm is left)`
        : "Page break"}
    </span>
  </div>
);

export const SpacerBlockView: FC<{ block: SpacerBlock }> = ({ block }) => (
  <div
    className="doc-spacer-block"
    aria-hidden="true"
    data-height-mm={block.heightMm}
    style={{ height: `${block.heightMm}mm` }}
  />
);

/* 15. CustomTableBlockView */
export const CustomTableBlockView: FC<{
  block: CustomTableBlock;
  context: BlockRenderContext;
}> = ({ block, context }) => {
  const resolveText = useResolver(context);
  const curr = block.currency || "AED";
  const exponent = exponentForCurrency(curr);
  const densityClass = `density-${block.density ?? "standard"}`;
  const gridClass = `grid-${block.gridStyle ?? "bordered"}`;
  const headerClass = `header-${block.headerStyle ?? "solid"}`;
  const cols = block.columns;
  const totalWeight = cols.reduce((sum, c) => sum + (c.widthPct || 1), 0) || 1;
  const amountCol = block.amountColumnId
    ? cols.find((c) => c.id === block.amountColumnId)
    : undefined;
  const showSub = Boolean(block.showSubtotal && amountCol);
  const { totalMinor } = showSub
    ? computeCustomTableSubtotalMinor(block.rows, amountCol?.id, exponent, resolveText)
    : { totalMinor: 0 };

  return (
    <div className="doc-custom-table-block" data-testid={`custom-table-${block.id}`}>
      {block.title && (
        <div
          className="doc-section-title"
          style={{ marginBottom: "4pt", fontWeight: 600 }}
        >
          {resolveText(block.title)}
        </div>
      )}
      <table className={`doc-table ${densityClass} ${gridClass} ${headerClass}`}>
        <thead>
          <tr>
            {cols.map((col) => (
              <th
                key={col.id}
                style={{
                  width: `${((col.widthPct || 1) / totalWeight) * 100}%`,
                  textAlign: col.align ?? "left",
                }}
              >
                {resolveText(col.label)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {block.rows.map((row) => (
            <tr key={row.id}>
              {cols.map((col) => (
                <td key={col.id} style={{ textAlign: col.align ?? "left" }}>
                  {resolveText(row.cells[col.id] ?? "")}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        {showSub && amountCol && (
          <tfoot>
            <tr className="doc-custom-table-subtotal">
              {cols.map((col, idx) => {
                if (col.id === amountCol.id) {
                  return (
                    <td
                      key={col.id}
                      style={{ textAlign: col.align ?? "right", fontWeight: 700 }}
                    >
                      {sampleMoneyMinor(totalMinor, curr)}
                    </td>
                  );
                }
                const labelIdx = cols.findIndex((c) => c.id !== amountCol.id);
                return (
                  <td
                    key={col.id}
                    style={{ textAlign: col.align ?? "left", fontWeight: 700 }}
                  >
                    {idx === labelIdx ? (block.subtotalLabel?.trim() || "Subtotal") : ""}
                  </td>
                );
              })}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
};
