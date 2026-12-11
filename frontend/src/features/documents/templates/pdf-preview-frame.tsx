import { useEffect, useMemo, useRef, useState } from "react";
import {
  Button,
  Dialog,
  InlineAlert,
  SkeletonCard,
  cn,
} from "../../../design-system";
import { useAuth } from "../../../auth/provider";
import { useWorkspace } from "../../../app/workspace-context";
import type { Organization } from "../../../api/contracts";
import { isAbort } from "../../../api/errors";
import { shutdownRenderWorker } from "../../../document-engine/render-client";
import { DocumentEngineError } from "../../../document-engine/types";
import { previewDraft, type PreviewDataPreset } from "./sample";
import type { TemplateKind } from "./template-model";
import type { TemplateValue } from "./template-value";
import "./templates.css";

/** How long the settings must stay still before the preview is drawn again. */
export const PREVIEW_DEBOUNCE_MS = 400;
export const PREVIEW_FRAME_TITLE = "Template preview (sample data)";
export const PREVIEW_CAPTION =
  "Preview uses sample data. Your company details are real.";

export interface TemplatePreview {
  /** Object URL of the last PDF that was drawn successfully; kept while a newer one is drawn. */
  url: string | null;
  /** A newer design is waiting to be drawn or is being drawn. */
  rendering: boolean;
  /** Why the newest design could not be drawn; empty when it could. */
  error: string;
  /** Non-fatal notice when an unsupported branding asset (such as a PDF logo) was skipped. */
  warning?: string;
  /** True when the error indicates a stale worker or chunk mismatch from a fresh deploy. */
  needsReload?: boolean;
  retry: () => void;
}

export interface UseTemplatePreviewOptions {
  org: Organization;
  kind: TemplateKind;
  value: TemplateValue;
  /** Draw only while the preview can be seen (a hidden preview does no work). */
  active?: boolean;
  debounceMs?: number;
  previewPreset?: PreviewDataPreset;
}

type Outcome = {
  token: string;
  error: string;
  warning?: string;
  needsReload?: boolean;
};

const STALE_WORKER_OR_CHUNK_RE =
  /older than the page|dynamically imported module|importing a module script failed|failed to fetch/i;

function classifyPreviewError(error: unknown): { error: string; needsReload: boolean } {
  console.error("[template-preview]", error);
  if (error instanceof DocumentEngineError) {
    return { error: error.message, needsReload: false };
  }
  if (error instanceof Error) {
    if (STALE_WORKER_OR_CHUNK_RE.test(error.message)) {
      return {
        error: "A newer version of SoloHQ was deployed. Reload the page to draw the preview.",
        needsReload: true,
      };
    }
    const detail = error.message.trim();
    return {
      error: detail
        ? `The sample page could not be drawn (${detail}). Try again.`
        : "The sample page could not be drawn. Try again.",
      needsReload: false,
    };
  }
  return {
    error: "The sample page could not be drawn. Try again.",
    needsReload: false,
  };
}

/**
 * Draws the template on the sample document with the real PDF engine: `createDocumentPdf` over
 * `previewDraft(org, kind, value)`, the same spec builder a real document uses, so the preview is the PDF by
 * construction. Changes are debounced; a draw that is overtaken is aborted and never shown; the previous frame stays
 * until the next one is ready; every object URL is revoked once replaced and on unmount (AGENTS rules 14, 16, 17).
 */
export function useTemplatePreview({
  org,
  kind,
  value,
  active = true,
  debounceMs = PREVIEW_DEBOUNCE_MS,
  previewPreset = "sample",
}: UseTemplatePreviewOptions): TemplatePreview {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const [url, setUrl] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [attempt, setAttempt] = useState(0);
  const latest = useRef({ org, kind, value, previewPreset });
  const finished = useRef<string | null>(null);
  const drawn = useRef(false);
  const retried = useRef(false);
  useEffect(() => {
    latest.current = { org, kind, value, previewPreset };
  });
  // The organization is identified by id only: saving a template refreshes the organization object, which must not redraw.
  const key = useMemo(
    // The canvas is the design; `value.config` is derived from it, so it adds nothing to the key.
    () => JSON.stringify([org.id, kind, value.pdfLayout, value.layoutSchemaV2, previewPreset]),
    [org.id, kind, value, previewPreset],
  );
  const token = `${key}#${attempt}`;

  useEffect(() => {
    if (!active || finished.current === token) return;
    const owner = new AbortController();
    const timer = window.setTimeout(
      () => {
        void (async () => {
          try {
            retried.current = false;
            const { org, kind, value, previewPreset } = latest.current;
            let warning = "";
            // Lazy: the PDF builder and engine load only when a preview is first needed (AGENTS rule 16).
            const { createDocumentPdf } = await import("../pdf");
            const blob = await createDocumentPdf(
              org,
              previewDraft(org, kind, value, undefined, previewPreset),
              context,
              (current) => store.isCurrent(current),
              owner.signal,
              undefined,
              undefined,
              (message) => {
                warning = message;
              },
            );
            if (owner.signal.aborted) return;
            finished.current = token;
            drawn.current = true;
            setUrl(URL.createObjectURL(blob));
            setOutcome({ token, error: "", warning });
          } catch (error) {
            if (owner.signal.aborted || isAbort(error)) return;
            finished.current = token;
            const classified = classifyPreviewError(error);
            setOutcome({
              token,
              error: classified.error,
              needsReload: classified.needsReload,
            });
          }
        })();
      },
      drawn.current && !retried.current ? debounceMs : 0,
    );
    return () => {
      window.clearTimeout(timer);
      owner.abort();
    };
  }, [active, token, debounceMs, store, context]);

  // The URL a newer frame replaced, and the last one when the page goes away.
  useEffect(
    () => () => {
      if (url) URL.revokeObjectURL(url);
    },
    [url],
  );

  return {
    url,
    rendering: active && outcome?.token !== token,
    error: outcome?.token === token ? outcome.error : "",
    warning: outcome?.token === token ? (outcome.warning ?? "") : "",
    needsReload: outcome?.token === token ? outcome.needsReload : false,
    retry: () => {
      // Restart any wedged or stale worker before attempting a fresh draw.
      shutdownRenderWorker();
      // "Try again" is a request, not an edit: it draws at once.
      retried.current = true;
      setAttempt((count) => count + 1);
    },
  };
}

/** The drawn PDF in an iframe with its status line, an error with retry, and the sample-data caption. */
export function PdfPreviewFrame({
  preview,
  className,
}: {
  preview: TemplatePreview;
  className?: string;
}) {
  return (
    <section className={cn("tpl-preview", className)} aria-label="Preview">
      <p className="tpl-preview-status" role="status">
        {preview.rendering && preview.url ? "Updating..." : ""}
      </p>
      {preview.error && (
        <InlineAlert
          tone="error"
          title="The preview could not be drawn"
          action={
            <div className="flex flex-wrap gap-2">
              {preview.needsReload && (
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => window.location.reload()}
                >
                  Reload page
                </Button>
              )}
              <Button variant="secondary" size="sm" onClick={preview.retry}>
                Try again
              </Button>
            </div>
          }
        >
          {preview.error}
        </InlineAlert>
      )}
      {preview.warning && !preview.error && (
        <InlineAlert tone="warning" title="Company logo skipped">
          {preview.warning}
        </InlineAlert>
      )}
      {preview.url ? (
        <object
          data={preview.url}
          type="application/pdf"
          className="tpl-preview-frame"
          data-updating={preview.rendering ? "true" : undefined}
        >
          <iframe
            title={PREVIEW_FRAME_TITLE}
            src={preview.url}
            className="tpl-preview-frame"
            data-updating={preview.rendering ? "true" : undefined}
          />
        </object>
      ) : (
        !preview.error && (
          <SkeletonCard label="Preparing the preview" lines={6} />
        )
      )}
      <p className="text-secondary">{PREVIEW_CAPTION}</p>
    </section>
  );
}

/** The same drawn PDF in the existing dialog pattern, for screens too narrow to show it beside the settings. */
export function PreviewDialog({
  open,
  onOpenChange,
  preview,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  preview: TemplatePreview;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Template preview"
      description="A sample document drawn with your template and your company details."
      size="lg"
    >
      <PdfPreviewFrame preview={preview} />
    </Dialog>
  );
}
