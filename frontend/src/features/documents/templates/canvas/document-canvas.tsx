import type { FC } from "react";
import type { Organization } from "../../../../api/contracts";
import type { TemplateLayoutSchema } from "../types/template-schema";
import { designRenderContext, type BlockRenderContext } from "./atomic-blocks";
import { CanvasBlock } from "./canvas-block";
import { headerLeftOutOnCanvas } from "./letterhead-in-effect";
import { PageSheet } from "./page-sheet";
import "./templates-v2-print.css";

export interface DocumentCanvasProps {
  schema: TemplateLayoutSchema;
  sampleMode?: boolean;
  selectedBlockId?: string | null;
  onSelectBlock?: (blockId: string) => void;
  scale?: number;
  organization?: Organization;
  /** The document's PDF page layout; with the design's letterhead flag it decides whether the letterhead shows. */
  pdfLayout?: string | null;
}

/** The read-only sheet: the design at its real page size with sample data, hidden rows left out as they are in print. */
export const DocumentCanvas: FC<DocumentCanvasProps> = ({
  schema,
  sampleMode = true,
  selectedBlockId,
  onSelectBlock,
  scale = 1,
  organization,
  pdfLayout,
}) => {
  const blockContext: BlockRenderContext = {
    brand: schema.brandConfig,
    sampleMode,
    organization,
    headerNotPrinted: headerLeftOutOnCanvas(
      schema.pageConfig,
      organization,
      pdfLayout,
    ),
    kind: schema.kind,
    ...designRenderContext(schema),
  };
  return (
    <div
      className="canvas-a4-wrapper"
      title="Template preview (sample data)"
      aria-label="Template preview (sample data)"
    >
      <PageSheet
        schema={schema}
        scale={scale}
        mode="view"
        organization={organization}
        pdfLayout={pdfLayout}
      >
        {schema.rows.map((row, index) => {
          if (row.visible === false) return null;
          return (
            <div
              key={row.id}
              className={`doc-row ${row.pageBreakBefore ? "page-break-before" : ""}`}
              data-row-id={row.id}
            >
              {row.columns.map((col) => (
                <div
                  key={col.id}
                  className="doc-col"
                  data-col-id={col.id}
                  style={{ width: `${col.widthPct}%` }}
                >
                  <CanvasBlock
                    block={col.block}
                    context={blockContext}
                    selected={selectedBlockId === col.block.id}
                    rowNumber={index + 1}
                    onSelect={onSelectBlock}
                  />
                </div>
              ))}
            </div>
          );
        })}
      </PageSheet>
    </div>
  );
};
