import { useState } from "react";
import { Button, Dialog } from "../../design-system";
import type { PdfDocumentSpec } from "../../document-engine";
import { renderDocumentPdf } from "../../api/render-document-pdf";
import { safeMessage } from "../../api/errors";
import { useStyledSpec } from "../documents/document-style";
import "./payment-applications.css";

export function PaymentApplicationPreviewDialog({
  open,
  spec,
  onClose,
}: {
  open: boolean;
  spec: PdfDocumentSpec | null;
  onClose: () => void;
}) {
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState("");
  const styledSpec = useStyledSpec();

  if (!open || !spec) return null;

  const handleDownload = async () => {
    try {
      setDownloading(true);
      setError("");
      const blob = await renderDocumentPdf(await styledSpec(spec), () => true);
      const { saveLocalPdf } = await import("../../api/render-branded");
      const filename = `${spec.reference.replace(/[/\\?%*:|"<>]/g, "-") || "payment-application"}.pdf`;
      await saveLocalPdf(blob, filename);
    } catch (err) {
      setError(safeMessage(err));
    } finally {
      setDownloading(false);
    }
  };

  const tableBlock = spec.blocks.find((b) => b.type === "table");
  const textBlocks = spec.blocks.filter((b) => b.type === "text");

  return (
    <Dialog
      open={open}
      size="lg"
      title={spec.title || "Payment Application Preview"}
      description="Visual document layout matching NNT subcontractor format."
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          <Button pending={downloading} onClick={() => void handleDownload()}>
            Download PDF
          </Button>
        </>
      }
    >
      {error && (
        <div className="payment-apps-preview-error">
          {error}
        </div>
      )}

      <div className="payment-apps-preview-box">
        <div className="payment-apps-preview-header">
          <div style={{ fontSize: "1.1rem", fontWeight: "bold" }}>
            {spec.branding.name}
          </div>
          {spec.branding.details?.map((d, i) => (
            <div key={i} className="payment-apps-preview-subtitle">
              {d}
            </div>
          ))}
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 4, marginBottom: 16 }}>
          {textBlocks.map((b, i) => (
            <div
              key={i}
              style={{
                fontWeight: b.bold ? "bold" : "normal",
                textAlign: b.align ?? "left",
                fontSize: b.size ? `${b.size}pt` : "9pt",
              }}
            >
              {b.text}
            </div>
          ))}
        </div>

        {tableBlock && tableBlock.type === "table" && (
          <div className="payment-apps-grid-wrapper" style={{ marginBottom: 16 }}>
            <table className="payment-apps-spreadsheet" style={{ fontSize: "0.75rem" }}>
              <thead>
                <tr>
                  {tableBlock.table.headers.map((h, i) => (
                    <th key={i}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {tableBlock.table.rows.map((row, r) => {
                  return (
                    <tr key={r}>
                      {row.map((cell, c) => {
                        if (cell === "<<" || cell === "^^") return null;
                        // Count colSpan
                        let colSpan = 1;
                        while (
                          c + colSpan < row.length &&
                          row[c + colSpan] === "<<"
                        ) {
                          colSpan++;
                        }
                        const isRight =
                          c >= 2 &&
                          cell !== "" &&
                          !cell.startsWith("A") &&
                          !cell.startsWith("B") &&
                          !cell.startsWith("C") &&
                          !cell.startsWith("SUB") &&
                          !cell.startsWith("RET") &&
                          !cell.startsWith("OVE") &&
                          !cell.startsWith("VAT") &&
                          !cell.startsWith("TOT");
                        return (
                          <td
                            key={c}
                            colSpan={colSpan > 1 ? colSpan : undefined}
                            className={isRight ? "text-right" : undefined}
                            style={
                              row[0]?.startsWith("TOTAL") ||
                              row[0] === "A" ||
                              row[0] === "B" ||
                              row[0] === "C"
                                ? { fontWeight: 600 }
                                : undefined
                            }
                          >
                            {cell}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Dialog>
  );
}
