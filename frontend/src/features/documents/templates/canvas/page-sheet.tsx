import { useRef, type CSSProperties, type FC, type ReactNode } from "react";
import type { TemplateLayoutSchema } from "../types/template-schema";
import { mmToPx, sheetSizeMm } from "./sheet-metrics";
import { useElementSize } from "./use-element-size";
import "./templates-v2-print.css";
import "../studio/studio-shell.css";

export interface PageSheetProps {
  schema: TemplateLayoutSchema;
  /** Zoom: the sheet keeps its real size in millimetres and is scaled as a whole. */
  scale?: number;
  /** Edit mode also draws the margin guides. */
  mode?: "edit" | "view";
  children: ReactNode;
}

export const DEFAULT_MARGINS_MM = { top: 15, right: 15, bottom: 15, left: 15 };

/**
 * The paper: a sheet drawn at the template's real page size and orientation (A4 or Letter), with its margins as padding,
 * its fonts and brand colours, and its watermark. Zooming scales the sheet and reserves exactly the scaled space around
 * it, so the scroll area always matches what is drawn. The rows are its children.
 */
export const PageSheet: FC<PageSheetProps> = ({
  schema,
  scale = 1,
  mode = "view",
  children,
}) => {
  const { pageConfig, brandConfig } = schema;
  const margins = pageConfig.marginsMm ?? DEFAULT_MARGINS_MM;
  const size = sheetSizeMm(pageConfig);
  const zoom = scale > 0 ? scale : 1;
  const sheetRef = useRef<HTMLDivElement>(null);
  const measured = useElementSize(sheetRef);

  const frameStyle: CSSProperties = {
    width: mmToPx(size.width) * zoom,
    height: Math.max(mmToPx(size.height), measured.height) * zoom,
  };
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
  };

  const watermarkUrl =
    pageConfig.watermark?.url || pageConfig.backgroundWatermarkUrl;
  const watermarkText = pageConfig.watermark?.text;
  const watermarkOn =
    (pageConfig.watermark?.enabled ?? (!!watermarkUrl || !!watermarkText)) &&
    (!!watermarkUrl || !!watermarkText);
  const watermarkOpacity = (pageConfig.watermark?.opacityPct ?? 6) / 100;

  return (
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
        {children}
      </div>
    </div>
  );
};
