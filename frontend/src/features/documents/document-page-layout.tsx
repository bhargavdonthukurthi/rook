import { useCallback, useMemo, useRef, useState } from "react";
import { Button } from "../../design-system";
import type { Organization } from "../../api/contracts";
import type { DocumentDraft } from "../../domain/document";
import type { TemplateRuntimeData } from "./templates/schema-to-pdf";
import type { TemplateLayoutSchema } from "./templates/types/template-schema";
import { sheetSizeMm } from "./templates/canvas/sheet-metrics";
import { useElementSize } from "./templates/canvas/use-element-size";
import { fitPageScale, zoomOf } from "./templates/page-view/geometry";
import { PageView } from "./templates/page-view/page-view";
import { usePageView } from "./templates/page-view/use-page-view";
import type { PageRenderFn } from "./templates/page-view/use-page-render";
import { StudioDndProvider } from "./templates/studio/studio-dnd";
import { NO_SELECTION, type StudioSelection } from "./templates/studio/studio-actions";
import { valueOfSchema } from "./templates/template-value";

/** The actual document pages, with their printed regions selectable for editing. */
export function DocumentPageLayout({ org, draft, schema, extraContext, runtimeData, onEdit }: {
  org: Organization;
  draft: DocumentDraft;
  schema: TemplateLayoutSchema;
  extraContext: Record<string, string>;
  runtimeData?: TemplateRuntimeData;
  onEdit: (blockId: string) => void;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const { width } = useElementSize(stage);
  const [selection, setSelection] = useState<StudioSelection>(NO_SELECTION);
  const value = useMemo(() => valueOfSchema(schema, "letter", draft.pdfLayout), [schema, draft.pdfLayout]);
  const renderKey = useMemo(() => JSON.stringify([draft, extraContext, runtimeData, org]), [draft, extraContext, runtimeData, org]);
  const render = useCallback<PageRenderFn>(async ({ context, isCurrent, signal }) => {
    const { createDocumentPdfWithLayout } = await import("./pdf");
    return createDocumentPdfWithLayout(org, draft, context, isCurrent, signal, undefined, extraContext, undefined, runtimeData);
  }, [org, draft, extraContext, runtimeData]);
  const scale = Math.min(1, fitPageScale(sheetSizeMm(schema.pageConfig).width, width - 32));
  const model = usePageView({ org, kind: "letter", value, scale, render, renderKey });

  return <div ref={stage}>
    <p className="field-hint">Select a section on the page to edit it. Page breaks and final spacing follow the PDF.</p>
    {selection.rowId && !selection.blockId && <div className="flex flex-wrap gap-2">
      {schema.rows.find((row) => row.id === selection.rowId)?.columns.map(({ block }, index) => <Button key={block.id} type="button" variant="secondary" size="sm" onClick={() => onEdit(block.id)}>Edit section {index + 1}</Button>)}
    </div>}
    <StudioDndProvider schema={schema} readOnly onMoveRow={() => undefined} onPaletteDrop={() => undefined}>
      <PageView schema={schema} model={model} selection={selection} zoom={zoomOf(scale)} readOnly onSelect={(next, via) => {
        setSelection(next);
        if (next.blockId && via === "pointer") onEdit(next.blockId);
      }} onOpenInspector={() => { if (selection.blockId) onEdit(selection.blockId); }} />
    </StudioDndProvider>
    {selection.blockId && <Button type="button" variant="secondary" onClick={() => onEdit(selection.blockId!)}>Edit selected section</Button>}
  </div>;
}
