/* eslint-disable local/feature-policy -- document canvas renders user-facing document styles, CSS variables, and custom document markup (design-standard §7) */
import type { CSSProperties, FC } from "react";
import type { Organization } from "../../../../api/contracts";
import type { TemplateLayoutSchema } from "../types/template-schema";
import { AtomicBlockRenderer, type BlockRenderContext } from "./atomic-blocks";
import "./templates-v2-print.css";

export interface DocumentCanvasProps {
  schema: TemplateLayoutSchema;
  sampleMode?: boolean;
  selectedBlockId?: string | null;
  onSelectBlock?: (blockId: string) => void;
  scale?: number;
  organization?: Organization;
}

export const DocumentCanvas: FC<DocumentCanvasProps> = ({
  schema,
  sampleMode = true,
  selectedBlockId,
  onSelectBlock,
  scale = 1,
  organization,
}) => {
  const { pageConfig, brandConfig, rows } = schema;
  const margins = pageConfig.marginsMm || { top: 15, right: 15, bottom: 15, left: 15 };

  const isLandscape = pageConfig.orientation === "landscape";
  const sheetWidth = isLandscape ? "297mm" : "210mm";
  const sheetMinHeight = isLandscape ? "210mm" : "297mm";

  const sheetStyle: CSSProperties = {
    width: sheetWidth,
    minHeight: sheetMinHeight,
    paddingTop: `${margins.top}mm`,
    paddingRight: `${margins.right}mm`,
    paddingBottom: `${margins.bottom}mm`,
    paddingLeft: `${margins.left}mm`,
    fontSize: `${pageConfig.baseFontSizePt || 10}pt`,
    fontFamily: `'${pageConfig.fontFamilyEn || "Inter"}', sans-serif`,
    transform: scale !== 1 ? `scale(${scale})` : undefined,
    transformOrigin: "top center",
    // Custom brand css variables
    ["--doc-accent-color" as string]: brandConfig.accentColor || "#0F172A",
    ["--doc-tint-color" as string]: brandConfig.secondaryTintColor || "#F8FAFC",
  };

  const blockContext: BlockRenderContext = {
    brand: brandConfig,
    sampleMode,
    organization,
  };

  const watermarkUrl =
    pageConfig.watermark?.url || pageConfig.backgroundWatermarkUrl;
  const watermarkText = pageConfig.watermark?.text;
  const isWatermarkActive =
    (pageConfig.watermark?.enabled ?? (!!watermarkUrl || !!watermarkText)) &&
    (!!watermarkUrl || !!watermarkText);
  const watermarkOpacity = (pageConfig.watermark?.opacityPct ?? 6) / 100;

  return (
    <div
      className="canvas-a4-wrapper"
      title="Template preview (sample data)"
      aria-label="Template preview (sample data)"
    >
      <div className="canvas-a4-sheet" style={sheetStyle}>
        {isWatermarkActive && (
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
        {rows
          .filter((row) => row.visible !== false)
          .map((row) => {
            const rowClass = `doc-row ${row.pageBreakBefore ? "page-break-before" : ""}`;
            return (
              <div key={row.id} className={rowClass} data-row-id={row.id}>
                {row.columns.map((col) => {
                  const isSelected = selectedBlockId === col.block.id;
                  return (
                    <div
                      key={col.id}
                      className="doc-col"
                      data-col-id={col.id}
                      style={{ width: `${col.widthPct}%` }}
                    >
                      <div
                        role="button"
                        tabIndex={0}
                        className={`doc-block-wrapper ${isSelected ? "is-selected" : ""}`}
                        onClick={() => onSelectBlock?.(col.block.id)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            onSelectBlock?.(col.block.id);
                          }
                        }}
                        data-block-id={col.block.id}
                        data-block-type={col.block.type}
                      >
                        <AtomicBlockRenderer
                          block={col.block}
                          context={blockContext}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })}
      </div>
    </div>
  );
};
