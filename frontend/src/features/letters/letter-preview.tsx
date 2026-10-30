import type { ColumnDef } from "@tanstack/react-table";
import type { PdfDocumentSpec } from "../../document-engine";
import { Button, DataTable, Dialog, InlineAlert } from "../../design-system";
import "./letters.css";

type Row = Record<string, string>;
/** Text-only rendering of the same document spec the PDF is built from. Nothing is rendered to PDF or uploaded. */
function PreviewBody({ spec }: { spec: PdfDocumentSpec }) {
  return (
    <div className="letter-preview" aria-label="Letter preview" role="group">
      <h3 className="letter-preview-title">{spec.title}</h3>
      {spec.blocks.map((block, index) => {
        if (block.type === "page-break")
          return (
            <div
              key={index}
              className="letter-preview-page-break"
              aria-label="Page break"
            >
              <span className="letter-preview-page-break-tag">
                Page Break (Page 2)
              </span>
            </div>
          );
        if (block.type === "text")
          return block.bold ? (
            <p
              key={index}
              style={block.align ? { textAlign: block.align } : undefined}
            >
              <strong>{block.text}</strong>
            </p>
          ) : (
            <p
              key={index}
              style={block.align ? { textAlign: block.align } : undefined}
            >
              {block.text}
            </p>
          );
        if (block.type === "table") {
          const { headers, rows } = block.table;
          const columns: ColumnDef<Row>[] = headers.map((header, i) => ({
            id: `c${i}`,
            header: header || `Column ${i + 1}`,
            enableSorting: false,
            accessorFn: (row) => row[`c${i}`] ?? "",
          }));
          const data = rows.map((cells, r) => ({
            id: String(r),
            ...Object.fromEntries(cells.map((cell, i) => [`c${i}`, cell])),
          }));
          return (
            <DataTable
              key={index}
              mode="client"
              variant="embedded"
              label={block.table.label ?? "Letter table"}
              data={data}
              columns={columns}
              getRowId={(row) => row.id ?? ""}
            />
          );
        }
        return null;
      })}
    </div>
  );
}

export function LetterPreviewDialog({
  spec,
  undertaking,
  busy,
  onBack,
  onGenerate,
}: {
  spec: PdfDocumentSpec;
  undertaking: boolean;
  busy: boolean;
  onBack: () => void;
  onGenerate: () => void;
}) {
  return (
    <Dialog
      open
      size="lg"
      title="Preview letter"
      description="Text preview only. Fonts, letterhead and page layout are applied when the PDF is generated, and nothing is saved until you generate."
      onOpenChange={(open) => {
        if (!open) onBack();
      }}
      footer={
        <>
          <Button variant="secondary" onClick={onBack}>
            Back to editing
          </Button>
          <Button pending={busy} onClick={onGenerate}>
            Generate and archive PDF
          </Button>
        </>
      }
    >
      {undertaking && (
        <InlineAlert>
          ID and passport numbers are read from secure worker records when you
          generate, so they may not appear in this preview.
        </InlineAlert>
      )}
      <PreviewBody spec={spec} />
    </Dialog>
  );
}
