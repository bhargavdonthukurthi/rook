import { useEffect, useRef, useState, type ReactNode } from "react";
import { Download, MessageCircle, Share2 } from "lucide-react";
import {
  Button,
  ButtonGroup,
  buttonVariants,
  Dialog,
  InlineAlert,
} from "../../design-system";
import { renderDocumentPdf } from "../../api/render-document-pdf";
import { withOrgBranding } from "../../api/org-pdf-branding";
import { useResourceAction } from "../../api/resource-hooks";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { useDocumentStyle } from "../documents/document-style";
import type { PdfDocumentSpec } from "../../document-engine/types";
import { buildWhatsAppUrl } from "../../domain/whatsapp";
import { whatsappLink } from "./model";
import type { ReceiptSize } from "./pdf-common";
import { downloadBlob, sharePdf, type ShareOutcome } from "./share";

export const RECEIPT_SIZE_OPTIONS: readonly { id: ReceiptSize; label: string }[] = [
  { id: "thermal_80mm", label: "80mm Thermal" },
  { id: "thermal_58mm", label: "58mm Thermal" },
  { id: "a5", label: "A5" },
  { id: "a4", label: "A4" },
];

export type PdfPreview = {
  url: string;
  blob: Blob;
  filename: string;
  title: string;
  description: string;
  /** Short text sent with the shared file and in the WhatsApp message. */
  shareText: string;
  /** Customer phone; used only to address the WhatsApp link when it carries an international prefix. */
  phone: string;
  size?: ReceiptSize;
  sizes?: readonly ReceiptSize[];
  onSizeChange?: (size: ReceiptSize) => void;
};
export type PdfPreviewMeta = Omit<PdfPreview, "url" | "blob">;

/**
 * Renders a PDF spec with the document engine and keeps one preview object URL, revoked on close, on replacement and
 * when the page unmounts. A render that finishes after the organization or session changed is dropped.
 */
export function usePdfPreview() {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const action = useResourceAction();
  const style = useDocumentStyle();
  const [preview, setPreview] = useState<PdfPreview | null>(null);
  const abort = useRef(new AbortController());
  const urlRef = useRef<string | null>(null);

  useEffect(() => {
    const owner = new AbortController();
    abort.current = owner;
    return () => {
      owner.abort();
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    };
  }, []);

  function close() {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = null;
    setPreview(null);
  }

  async function render(spec: PdfDocumentSpec, meta: PdfPreviewMeta) {
    const owner = abort.current;
    const current = () => store.isCurrent(context) && !owner.signal.aborted;
    // Statements and receipts carry the organization's brand colour and logo like its invoices do, and (A4 only) the
    // header look, footer line and letterhead of its default invoice template.
    const branded = await withOrgBranding(
      spec,
      organization,
      context,
      () => current(),
      owner.signal,
      style,
    );
    const blob = await renderDocumentPdf(branded, current, owner.signal);
    if (!current()) return;
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    const url = URL.createObjectURL(blob);
    urlRef.current = url;
    setPreview({ ...meta, url, blob });
  }

  return {
    preview,
    close,
    pending: action.pending,
    error: action.error,
    show: (spec: PdfDocumentSpec, meta: PdfPreviewMeta) =>
      action.run(() => render(spec, meta), [], ""),
  };
}

/** The PDF in a dialog with Download and Share. When the browser cannot share files, Share downloads and offers WhatsApp. */
export function PdfPreviewDialog({
  preview,
  onClose,
  toolbar,
}: {
  preview: PdfPreview;
  onClose: () => void;
  /** Optional controls above the PDF frame (e.g. receipt size selector). */
  toolbar?: ReactNode;
}) {
  const [outcome, setOutcome] = useState<ShareOutcome | null>(null);
  const [sharing, setSharing] = useState(false);
  const [shareError, setShareError] = useState("");
  async function share() {
    setSharing(true);
    setShareError("");
    try {
      setOutcome(
        await sharePdf({
          blob: preview.blob,
          filename: preview.filename,
          title: preview.title,
          text: preview.shareText,
          download: downloadBlob,
        }),
      );
    } catch {
      setShareError("The PDF could not be shared. Download it instead.");
    } finally {
      setSharing(false);
    }
  }
  return (
    <Dialog
      open
      title={preview.title}
      description={preview.description}
      size="lg"
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      footer={
        <>
          <a
            href={preview.url}
            download={preview.filename}
            className={buttonVariants({ variant: "secondary" })}
          >
            <Download aria-hidden="true" />
            Download PDF
          </a>
          <a
            href={buildWhatsAppUrl(preview.phone, preview.shareText)}
            target="_blank"
            rel="noreferrer"
            className={buttonVariants({ variant: "secondary" })}
            title="Share summary on WhatsApp"
          >
            <MessageCircle aria-hidden="true" />
            WhatsApp
          </a>
          <Button pending={sharing} onClick={() => void share()}>
            <Share2 aria-hidden="true" />
            Share
          </Button>
        </>
      }
    >
      {shareError && <InlineAlert tone="error">{shareError}</InlineAlert>}
      {toolbar ??
        (preview.sizes && preview.onSizeChange ? (
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2">
            <span className="text-secondary text-sm">Receipt size</span>
            <ButtonGroup label="Receipt size">
              {RECEIPT_SIZE_OPTIONS.filter((opt) =>
                preview.sizes!.includes(opt.id),
              ).map((item) => (
                <Button
                  key={item.id}
                  size="xs"
                  variant="secondary"
                  aria-pressed={preview.size === item.id}
                  onClick={() => preview.onSizeChange!(item.id)}
                >
                  {item.label}
                </Button>
              ))}
            </ButtonGroup>
          </div>
        ) : null)}
      {outcome === "downloaded" && (
        <InlineAlert
          tone="info"
          title="PDF downloaded"
          action={
            <a
              href={whatsappLink(preview.phone, preview.shareText)}
              target="_blank"
              rel="noreferrer"
              className={buttonVariants({ variant: "secondary" })}
            >
              <MessageCircle aria-hidden="true" />
              Open WhatsApp
            </a>
          }
        >
          This browser cannot share files directly. Attach the downloaded PDF in
          WhatsApp or any other app.
        </InlineAlert>
      )}
      <object
        data={preview.url}
        type="application/pdf"
        className="document-preview"
      >
        <iframe
          title={`${preview.title} PDF`}
          src={preview.url}
          className="document-preview"
        />
      </object>
    </Dialog>
  );
}
