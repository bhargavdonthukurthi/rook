import { useRef, type CSSProperties, type FC, type ReactNode } from "react";
import type { Organization } from "../../../../api/contracts";
import type {
  CompanyHeaderBlock,
  TemplateLayoutSchema,
} from "../types/template-schema";
import { SettingsLink } from "../template-controls";
import { classicContactLine } from "../page-chrome";
import { CompanyHeaderBlockView, type BlockRenderContext } from "./atomic-blocks";
import {
  CLASSIC_HEADER_TOP_PT,
  CLASSIC_INSET_PT,
  CLASSIC_PAGE_PT,
  ptToMm,
} from "./classic-metrics";
import {
  headerLeftOutOnCanvas,
  letterheadInEffect,
  type LetterheadOrganization,
} from "./letterhead-in-effect";
import { PX_PER_MM, mmToPx, sheetSizeMm } from "./sheet-metrics";
import { useElementSize } from "./use-element-size";
import { useLetterheadBackdrop } from "./use-letterhead-backdrop";
import "./templates-v2-print.css";
import "../studio/studio-shell.css";

export interface PageSheetProps {
  schema: TemplateLayoutSchema;
  /** Zoom: the sheet keeps its real size in millimetres and is scaled as a whole. */
  scale?: number;
  /** Edit mode also draws the margin guides. */
  mode?: "edit" | "view";
  /** The organization: its letterhead is shown behind the sheet while the design asks for a letterhead page. */
  organization?: LetterheadOrganization;
  /** The document's PDF page layout, with the same meaning as in the preview draft (`null`: use the organization's default). */
  pdfLayout?: string | null;
  children: ReactNode;
}

export const DEFAULT_MARGINS_MM = { top: 15, right: 15, bottom: 15, left: 15 };

/** A letterhead page reserves its own space (document pdf.ts: 105 / 60 / 30 pt); the page margins can only widen it. */
const PT_MM = 25.4 / 72;
const LETTERHEAD_MIN_MM = {
  top: 105 * PT_MM,
  bottom: 60 * PT_MM,
  side: 30 * PT_MM,
};

/** The first company header of the design that prints (a hidden row prints nothing). */
function findHeaderBlock(
  schema: TemplateLayoutSchema,
): CompanyHeaderBlock | null {
  for (const row of schema.rows) {
    if (row.visible === false) continue;
    for (const col of row.columns)
      if (col.block.type === "company_header") return col.block;
  }
  return null;
}

const isDefaultMargins = (mm: {
  top: number;
  right: number;
  bottom: number;
  left: number;
}) =>
  mm.top === DEFAULT_MARGINS_MM.top &&
  mm.right === DEFAULT_MARGINS_MM.right &&
  mm.bottom === DEFAULT_MARGINS_MM.bottom &&
  mm.left === DEFAULT_MARGINS_MM.left;

/**
 * The paper: a sheet drawn at the template's real page size and orientation (A4 or Letter), with its margins as padding,
 * its fonts and brand colours, and its watermark. Zooming scales the sheet and reserves exactly the scaled space around
 * it, so the scroll area always matches what is drawn. The rows are its children.
 */
export const PageSheet: FC<PageSheetProps> = ({
  schema,
  scale = 1,
  mode = "view",
  organization,
  pdfLayout,
  children,
}) => {
  const { pageConfig, brandConfig } = schema;
  const size = sheetSizeMm(pageConfig);
  const zoom = scale > 0 ? scale : 1;
  const sheetRef = useRef<HTMLDivElement>(null);
  const measured = useElementSize(sheetRef);
  // The classic sheet is kept a whole number of pages tall (see `sheetMinPx`), so its content is measured on its own.
  const contentRef = useRef<HTMLDivElement>(null);
  const content = useElementSize(contentRef);

  // The PDF decides with the same function, so the sheet shows a letterhead exactly when the PDF prints on one.
  const letterhead = letterheadInEffect(pageConfig, organization, pdfLayout);
  const backdrop = useLetterheadBackdrop(organization, letterhead);
  const shown = letterhead && backdrop.status === "ready" && !!backdrop.url;

  // The classic chrome (opt-in): the PDF prints its header on every page and its foot on every page, on the Flutter page
  // (30 side / 120 top / 60 bottom, 105 top over a letterhead) unless the design chose margins of its own. The header
  // and foot stay out when a letterhead or pre-printed page is in the way, decided as the PDF decides.
  const classic = pageConfig.chrome === "classic";
  const headerOff =
    classic && headerLeftOutOnCanvas(pageConfig, organization, pdfLayout);
  const classicOn = classic && !headerOff;
  const designBase = pageConfig.marginsMm ?? DEFAULT_MARGINS_MM;
  const base =
    classic && isDefaultMargins(designBase)
      ? {
          top: ptToMm(
            headerOff && shown
              ? CLASSIC_PAGE_PT.topLetterhead
              : CLASSIC_PAGE_PT.top,
          ),
          right: ptToMm(CLASSIC_PAGE_PT.margin),
          bottom: ptToMm(CLASSIC_PAGE_PT.bottom),
          left: ptToMm(CLASSIC_PAGE_PT.margin),
        }
      : designBase;
  const margins = shown
    ? {
        top: Math.max(base.top, LETTERHEAD_MIN_MM.top),
        right: Math.max(base.right, LETTERHEAD_MIN_MM.side),
        bottom: Math.max(base.bottom, LETTERHEAD_MIN_MM.bottom),
        left: Math.max(base.left, LETTERHEAD_MIN_MM.side),
      }
    : base;
  const pagePx = mmToPx(size.height);
  const paged = shown || classic;

  // The classic header: part of the content (selectable) when a visible row holds it, otherwise only repeated.
  const headerBlock = classic ? findHeaderBlock(schema) : null;
  const classicLook =
    (headerBlock?.settings?.headerStyle ?? "classic") === "classic";
  // The classic-look header starts 20 pt from the top edge, so the sheet's own top padding is only that and the header
  // fills the rest of the PDF's top margin; the standard-look header starts at the top margin like the PDF's.
  const headerTopMm =
    classicOn && classicLook
      ? ptToMm(CLASSIC_HEADER_TOP_PT)
      : margins.top;
  const paddingTopMm = classicOn && headerBlock && classicLook ? headerTopMm : margins.top;
  const sideMm = Math.max(margins.left, margins.right);
  // Where the real pages break: the letterhead (or the classic header and foot) repeats on every page and the PDF cuts
  // the content at these heights. The classic sheet is as tall as its content plus its own padding (the sheet is never
  // shorter than that, so the smaller of the two is the content's), so that growing it to whole pages cannot keep it tall.
  const naturalPx = classic
    ? Math.min(measured.height, content.height + mmToPx(paddingTopMm + margins.bottom))
    : measured.height;
  const pageCount = paged ? Math.max(1, Math.ceil((naturalPx - 1) / pagePx)) : 1;
  // A classic page ends where the PDF's page ends: the sheet is whole pages tall, so every page's foot sits at the bottom
  // of its own page (the last one too, not at the end of the content).
  const sheetMinPx = pagePx * (classic ? pageCount : 1);
  const contactLine = classicOn
    ? classicContactLine(
        organization,
        headerBlock?.settings?.showContactDetails ??
          brandConfig.showContactDetails,
      )
    : "";
  const repeatContext: BlockRenderContext = {
    brand: brandConfig,
    sampleMode: true,
    organization: organization as Organization | undefined,
    kind: schema.kind,
    chrome: "classic",
  };
  const repeatedHeader: CompanyHeaderBlock = headerBlock ?? {
    type: "company_header",
    id: "classic-page-header",
  };
  // Pages that carry a copy of the header: every later page, and the first too when no row holds the header.
  const headerPages = classicOn
    ? Array.from(
        { length: pageCount - (headerBlock ? 1 : 0) },
        (_, index) => index + (headerBlock ? 1 : 0),
      )
    : [];

  const frameStyle: CSSProperties = {
    width: mmToPx(size.width) * zoom,
    height: Math.max(sheetMinPx, measured.height) * zoom,
    // Read by the touch styles: tools inside the zoomed sheet scale themselves back up to a finger-sized target.
    ["--sheet-scale" as string]: zoom,
  };
  // The PDF keeps the top and bottom of every page clear for the letterhead; the sheet only pads its first top and its
  // last bottom, so the bands show where that space is on the later pages and at every page end.
  const sheetHeightMm = Math.max(sheetMinPx, measured.height) / PX_PER_MM;
  const reserved: { key: string; edge: "top" | "bottom"; at: number; height: number }[] = [];
  if (paged) {
    for (let page = 0; page < pageCount; page += 1) {
      if (page > 0)
        reserved.push({
          key: `top-${page}`,
          edge: "top",
          at: page * size.height,
          height: margins.top,
        });
      const end = (page + 1) * size.height;
      if (end <= sheetHeightMm + 0.5)
        reserved.push({
          key: `bottom-${page}`,
          edge: "bottom",
          at: end - margins.bottom,
          height: margins.bottom,
        });
    }
  }
  const sheetStyle: CSSProperties = {
    width: `${size.width}mm`,
    minHeight: `${classic ? pageCount * size.height : size.height}mm`,
    paddingTop: `${paddingTopMm}mm`,
    paddingRight: `${margins.right}mm`,
    paddingBottom: `${margins.bottom}mm`,
    paddingLeft: `${margins.left}mm`,
    fontSize: `${pageConfig.baseFontSizePt || 10}pt`,
    fontFamily: `'${pageConfig.fontFamilyEn || "Inter"}', sans-serif`,
    transform: zoom !== 1 ? `scale(${zoom})` : undefined,
    transformOrigin: "top left",
    ["--doc-accent-color" as string]: brandConfig.accentColor,
    ["--doc-tint-color" as string]: brandConfig.secondaryTintColor,
    // The page fill and frame colours of the design (read by the sheet's own CSS; the PDF draws them on every page).
    ...(pageConfig.pageBackground
      ? { ["--doc-sheet-fill" as string]: pageConfig.pageBackground }
      : {}),
    ...(pageConfig.pageBorder
      ? { ["--doc-frame-color" as string]: pageConfig.pageBorder.color }
      : {}),
    ["--doc-font-ar" as string]: `'${pageConfig.fontFamilyAr || "Cairo"}', sans-serif`,
    // The classic header reads where the body starts (its top margin) and the side margin it is wider than.
    ...(classic
      ? {
          ["--doc-classic-body-top" as string]: `${margins.top}mm`,
          ["--doc-classic-side" as string]: `${sideMm}mm`,
        }
      : {}),
    // The PDF stretches the letterhead over each page and repeats it on every page.
    ...(shown
      ? {
          backgroundImage: `url("${backdrop.url}")`,
          backgroundSize: `100% ${size.height}mm`,
          backgroundRepeat: "repeat-y",
        }
      : {}),
  };

  // The frame is printed on every page: one per page the sheet covers (the classic sheet counts its pages; the others
  // are as tall as their content).
  const frame = pageConfig.pageBorder;
  const framePages = frame
    ? Math.max(pageCount, Math.ceil((Math.max(sheetMinPx, measured.height) - 1) / pagePx))
    : 0;
  // The classic foot's label follows `pageConfig.pageNumbers` and `pageNumberFormat` as the PDF's classic foot does.
  const numberPosition = pageConfig.pageNumbers ?? "footer_right";

  const watermarkUrl =
    pageConfig.watermark?.url || pageConfig.backgroundWatermarkUrl;
  const watermarkText = pageConfig.watermark?.text;
  const watermarkOn =
    (pageConfig.watermark?.enabled ?? (!!watermarkUrl || !!watermarkText)) &&
    (!!watermarkUrl || !!watermarkText);
  const watermarkOpacity = (pageConfig.watermark?.opacityPct ?? 6) / 100;

  const note = !letterhead
    ? null
    : backdrop.status === "missing"
      ? "missing"
      : backdrop.status === "error"
        ? "error"
        : null;

  return (
    <>
    <div
      className="studio-sheet-frame"
      data-testid="page-sheet-frame"
      style={frameStyle}
    >
      <div
        ref={sheetRef}
        className="canvas-a4-sheet studio-sheet"
        data-testid="page-sheet"
        data-page-size={pageConfig.size}
        data-orientation={pageConfig.orientation}
        data-mode={mode}
        data-letterhead={letterhead ? backdrop.status : undefined}
        data-chrome={classic ? "classic" : undefined}
        data-page-fill={pageConfig.pageBackground ? "" : undefined}
        style={sheetStyle}
      >
        {frame &&
          Array.from({ length: framePages }, (_, index) => (
            <div
              key={`frame-${index}`}
              className="doc-page-frame"
              data-testid="page-frame"
              aria-hidden="true"
              style={{
                top: `${index * size.height + frame.insetMm}mm`,
                left: `${frame.insetMm}mm`,
                width: `${size.width - 2 * frame.insetMm}mm`,
                height: `${size.height - 2 * frame.insetMm}mm`,
                borderWidth: `${frame.widthPt}pt`,
              }}
            />
          ))}
        {watermarkOn && (
          <div
            className="doc-watermark-overlay"
            style={{ opacity: watermarkOpacity }}
            aria-hidden="true"
          >
            {watermarkUrl ? (
              <img src={watermarkUrl} alt="" />
            ) : (
              <div className="doc-watermark-text">{watermarkText}</div>
            )}
          </div>
        )}
        {mode === "edit" && (
          <div
            className="studio-margin-guides"
            aria-hidden="true"
            data-testid="margin-guides"
            style={{
              top: `${margins.top}mm`,
              right: `${margins.right}mm`,
              bottom: `${margins.bottom}mm`,
              left: `${margins.left}mm`,
            }}
          />
        )}
        {reserved.map((band) => (
          <div
            key={band.key}
            className="studio-reserved-band"
            data-testid="reserved-band"
            data-edge={band.edge}
            aria-hidden="true"
            style={{ top: `${band.at}mm`, height: `${band.height}mm` }}
          >
            {shown && (
              <span className="studio-reserved-label">
                Kept clear in the PDF for the letterhead
              </span>
            )}
          </div>
        ))}
        {/* The classic page repeats its header at the top of every page (the first too when no row holds it). */}
        {headerPages.map((page) => (
          <div
            key={`header-${page}`}
            className="doc-classic-page-header"
            data-testid="classic-header-repeat"
            aria-hidden="true"
            style={{ top: `${page * size.height + headerTopMm}mm` }}
          >
            <CompanyHeaderBlockView
              block={repeatedHeader}
              context={repeatContext}
              ghost
            />
          </div>
        ))}
        {/* The classic foot: brand rule and centred contact line (not over a letterhead), "Page X of Y" at the right. */}
        {classic &&
          Array.from({ length: pageCount }, (_, page) => {
            return (
              <div
                key={`foot-${page}`}
                className="doc-classic-foot"
                data-testid="classic-footer"
                aria-hidden="true"
                style={{
                  height: `${margins.bottom}mm`,
                  top: `${(page + 1) * size.height - margins.bottom}mm`,
                }}
              >
                {contactLine && (
                  <div className="doc-classic-foot-contact">{contactLine}</div>
                )}
                {numberPosition !== "none" && (
                  <div
                    className="doc-classic-foot-page"
                    data-position={numberPosition}
                    style={
                      numberPosition === "footer_left"
                        ? { left: `${margins.left}mm` }
                        : numberPosition === "footer_center"
                          ? { left: "50%", transform: "translateX(-50%)" }
                          : { right: `${Math.max(0, sideMm - ptToMm(CLASSIC_INSET_PT))}mm` }
                    }
                  >
                    {pageConfig.pageNumberFormat === "page_only"
                      ? `Page ${page + 1}`
                      : `Page ${page + 1} of ${pageCount}`}
                  </div>
                )}
              </div>
            );
          })}
        {Array.from({ length: pageCount - 1 }, (_, index) => (
          <div
            key={index}
            className="studio-page-break"
            data-testid="page-boundary"
            aria-hidden="true"
            style={{ top: `${(index + 1) * size.height}mm` }}
          >
            <span className="studio-page-break-label">{`Page ${index + 2}`}</span>
          </div>
        ))}
        {classic ? (
          <div ref={contentRef} className="studio-sheet-content">
            {children}
          </div>
        ) : (
          children
        )}
      </div>
    </div>
    {note && (
      <p
        className="field-hint studio-letterhead-note"
        role="status"
        style={{ width: frameStyle.width }}
        data-testid="letterhead-note"
      >
        {note === "missing" ? (
          <>
            No letterhead uploaded yet:{" "}
            {organization ? (
              <SettingsLink orgId={organization.id} section="branding">
                add it in Settings &gt; Branding &amp; Assets
              </SettingsLink>
            ) : (
              "add it in Settings > Branding & Assets"
            )}
            .
          </>
        ) : (
          "Could not show your letterhead."
        )}
      </p>
    )}
    </>
  );
};
