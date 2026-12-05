import { useEffect, useRef, useState } from "react";
import { Download } from "lucide-react";
import {
  Button,
  Dialog,
  InlineAlert,
  LoadingState,
  buttonVariants,
} from "../../design-system";
import type { PdfDocumentSpec } from "../../document-engine";
import { renderDocumentPdf } from "../../api/render-document-pdf";
import { safeMessage } from "../../api/errors";
import { useBrandedStyledSpec } from "../documents/document-style";
import "./payment-applications.css";

interface PreviewState {
  key: PdfDocumentSpec | null;
  url: string | null;
  blob: Blob | null;
  error: string;
}

const EMPTY_PREVIEW: PreviewState = {
  key: null,
  url: null,
  blob: null,
  error: "",
};

export function PaymentApplicationPreviewDialog({
  open,
  spec,
  onClose,
}: {
  open: boolean;
  spec: PdfDocumentSpec | null;
  onClose: () => void;
}) {
  const brandedSpec = useBrandedStyledSpec();
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState("");
  const [retryCount, setRetryCount] = useState(0);
  const [state, setState] = useState<PreviewState>(EMPTY_PREVIEW);
  const urlRef = useRef<string | null>(null);

  useEffect(() => {
    const revokeCurrent = () => {
      if (urlRef.current) {
        URL.revokeObjectURL(urlRef.current);
        urlRef.current = null;
      }
    };

    if (!open || !spec) {
      revokeCurrent();
      return revokeCurrent;
    }

    const controller = new AbortController();
    let active = true;

    void (async () => {
      try {
        const styled = await brandedSpec(spec, controller.signal);
        const blob = await renderDocumentPdf(
          styled,
          () => active && !controller.signal.aborted,
          controller.signal,
        );
        if (!active || controller.signal.aborted) return;
        revokeCurrent();
        const url = URL.createObjectURL(blob);
        urlRef.current = url;
        setState({ key: spec, url, blob, error: "" });
      } catch (err) {
        if (!active || controller.signal.aborted) return;
        setState({ key: spec, url: null, blob: null, error: safeMessage(err) });
      }
    })();

    return () => {
      active = false;
      controller.abort();
      revokeCurrent();
    };
  }, [open, spec, brandedSpec, retryCount]);

  if (!open || !spec) return null;

  const isCurrent = state.key === spec;
  const activeUrl = isCurrent ? state.url : null;
  const activeError = downloadError || (isCurrent ? state.error : "");
  const loading = !activeUrl && !activeError;
  const filename = `${spec.reference.replace(/[/\\?%*:|"<>]/g, "-") || "payment-application"}.pdf`;

  const handleDownload = async () => {
    try {
      setDownloading(true);
      setDownloadError("");
      const blob =
        isCurrent && state.blob
          ? state.blob
          : await renderDocumentPdf(await brandedSpec(spec), () => true);
      const { saveLocalPdf } = await import("../../api/render-branded");
      await saveLocalPdf(blob, filename);
    } catch (err) {
      setDownloadError(safeMessage(err));
    } finally {
      setDownloading(false);
    }
  };

  return (
    <Dialog
      open={open}
      size="lg"
      title={spec.title || "Payment Application Preview"}
      description="Classic invoice layout with organization branding and letterhead."
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          setDownloadError("");
          onClose();
        }
      }}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          <Button pending={downloading} onClick={() => void handleDownload()}>
            <Download aria-hidden="true" />
            Download PDF
          </Button>
        </>
      }
    >
      <div className="payment-apps-preview-stage">
        {activeError && (
          <InlineAlert
            tone="error"
            action={
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setDownloadError("");
                  setState(EMPTY_PREVIEW);
                  setRetryCount((n) => n + 1);
                }}
              >
                Retry
              </Button>
            }
          >
            {activeError}
          </InlineAlert>
        )}

        {loading && <LoadingState label="Rendering PDF preview" />}

        {activeUrl && (
          <>
            <div className="payment-apps-preview-bar">
              <span className="payment-apps-text-muted">{filename}</span>
              <a
                href={activeUrl}
                download={filename}
                className={buttonVariants({ variant: "secondary", size: "sm" })}
              >
                Open / Save file
              </a>
            </div>
            <object
              data={activeUrl}
              type="application/pdf"
              className="document-preview"
            >
              <iframe
                title={spec.title || "Payment Application PDF"}
                className="document-preview"
                src={activeUrl}
              />
            </object>
          </>
        )}
      </div>
    </Dialog>
  );
}
