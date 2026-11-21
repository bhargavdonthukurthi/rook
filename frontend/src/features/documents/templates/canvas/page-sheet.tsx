import { useRef, type CSSProperties, type FC, type ReactNode } from "react";
import type { TemplateLayoutSchema } from "../types/template-schema";
import { SettingsLink } from "../template-controls";
import {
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

  // The PDF decides with the same function, so the sheet shows a letterhead exactly when the PDF prints on one.
  const letterhead = letterheadInEffect(pageConfig, organization, pdfLayout);
  const backdrop = useLetterheadBackdrop(organization, letterhead);
  const shown = letterhead && backdrop.status === "ready" && !!backdrop.url;
  const base = pageConfig.marginsMm ?? DEFAULT_MARGINS_MM;
  const margins = shown
    ? {
        top: Math.max(base.top, LETTERHEAD_MIN_MM.top),
        right: Math.max(base.right, LETTERHEAD_MIN_MM.side),
        bottom: Math.max(base.bottom, LETTERHEAD_MIN_MM.bottom),
        left: Math.max(base.left, LETTERHEAD_MIN_MM.side),
      }
    : base;
  const pagePx = mmToPx(size.height);
  // Where the real pages break: the letterhead repeats on every page and the PDF cuts the content at these heights.
  const pageCount = shown ? Math.max(1, Math.ceil((measured.height - 1) / pagePx)) : 1;

  const frameStyle: CSSProperties = {
    width: mmToPx(size.width) * zoom,
    height: Math.max(mmToPx(size.height), measured.height) * zoom,
    // Read by the touch styles: tools inside the zoomed sheet scale themselves back up to a finger-sized target.
    ["--sheet-scale" as string]: zoom,
  };
  // The PDF keeps the top and bottom of every page clear for the letterhead; the sheet only pads its first top and its
  // last bottom, so the bands show where that space is on the later pages and at every page end.
  const sheetHeightMm = Math.max(size.height, measured.height / PX_PER_MM);
  const reserved: { key: string; edge: "top" | "bottom"; at: number; height: number }[] = [];
  if (shown) {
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
    minHeight: `${size.height}mm`,
    paddingTop: `${margins.top}mm`,
    paddingRight: `${margins.right}mm`,
    paddingBottom: `${margins.bottom}mm`,
    paddingLeft: `${margins.left}mm`,
    fontSize: `${pageConfig.baseFontSizePt || 10}pt`,
    fontFamily: `'${pageConfig.fontFamilyEn || "Inter"}', sans-serif`,
    transform: zoom !== 1 ? `scale(${zoom})` : undefined,
    transformOrigin: "top left",
    ["--doc-accent-color" as string]: brandConfig.accentColor,
    ["--doc-tint-color" as string]: brandConfig.secondaryTintColor,
    ["--doc-font-ar" as string]: `'${pageConfig.fontFamilyAr || "Cairo"}', sans-serif`,
    // The PDF stretches the letterhead over each page and repeats it on every page.
    ...(shown
      ? {
          backgroundImage: `url("${backdrop.url}")`,
          backgroundSize: `100% ${size.height}mm`,
          backgroundRepeat: "repeat-y",
        }
      : {}),
  };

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
        style={sheetStyle}
      >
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
            <span className="studio-reserved-label">
              Kept clear in the PDF for the letterhead
            </span>
          </div>
        ))}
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
        {children}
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
