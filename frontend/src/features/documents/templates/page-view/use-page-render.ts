import { useEffect, useMemo, useRef, useState } from "react";
import type { Organization } from "../../../../api/contracts";
import type { RequestContext } from "../../../../api/client";
import { isAbort } from "../../../../api/errors";
import { useAuth } from "../../../../auth/provider";
import { useWorkspace } from "../../../../app/workspace-context";
import {
  DocumentEngineError,
} from "../../../../document-engine/types";
import type { PdfLayoutReport } from "../../../../document-engine/layout-report";
import { previewDraft } from "../sample";
import type { TemplateKind } from "../template-model";
import type { TemplateValue } from "../template-value";

/** How long the design must stay still before the page view draws it again (the classic preview waits 400). */
export const PAGE_RENDER_DEBOUNCE_MS = 250;

/** One drawn PDF with the layout the engine put on its pages. `id` is new for every drawing (it keys the page cache). */
export interface PageRenderResult {
  id: string;
  blob: Blob;
  layout: PdfLayoutReport;
}

export interface PageRenderInput {
  org: Organization;
  kind: TemplateKind;
  value: TemplateValue;
  context: RequestContext;
  isCurrent: (context: RequestContext) => boolean;
  signal: AbortSignal;
}

/** The seam: draws the template on the sample document and returns the PDF with its layout report. */
export type PageRenderFn = (
  input: PageRenderInput,
) => Promise<{ blob: Blob; layout: PdfLayoutReport }>;

/**
 * The real drawing: `createDocumentPdfWithLayout` over `previewDraft(org, kind, value)`, the same spec builder the live
 * preview and a real document use, so the pages are the PDF by construction. The PDF builder and engine load lazily
 * (AGENTS rule 16).
 */
export const renderTemplateWithLayout: PageRenderFn = async ({
  org,
  kind,
  value,
  context,
  isCurrent,
  signal,
}) => {
  const { createDocumentPdfWithLayout } = await import("../../pdf");
  return createDocumentPdfWithLayout(
    org,
    previewDraft(org, kind, value),
    context,
    isCurrent,
    signal,
  );
};

export type PageRenderStatus =
  /** Nothing is drawn because the page view is off. */
  | "idle"
  /** The first drawing is on its way. */
  | "loading"
  /** A newer design is waiting to be drawn or is being drawn; the previous pages are still shown. */
  | "updating"
  | "ready"
  /** The newest design could not be drawn (the last good pages, if any, are kept). */
  | "error";

export interface PageRenderState {
  /** The last PDF that was drawn successfully; kept while a newer one is drawn. */
  result: PageRenderResult | null;
  status: PageRenderStatus;
  /** Why the newest design could not be drawn; empty when it could. */
  error: string;
  retry: () => void;
}

export interface UsePageRenderOptions {
  org: Organization;
  kind: TemplateKind;
  value: TemplateValue;
  /** Draw only while the page view is shown (a hidden one does no work). */
  active?: boolean;
  debounceMs?: number;
  /** Replaces the real drawing (tests and fixtures). */
  render?: PageRenderFn;
}

type Outcome = { token: string; error: string };
let sequence = 0;

/**
 * Draws the template with the real PDF engine for the page view, with the layout report. Changes are debounced
 * (`PAGE_RENDER_DEBOUNCE_MS`, the first drawing and a retry are immediate); a drawing that is overtaken is aborted and
 * never shown; a failure keeps the last good drawing and carries a message the engine worded for people, or a generic one.
 * Mirrors `useTemplatePreview` (the classic live preview), whose pipeline it shares.
 */
export function usePageRender({
  org,
  kind,
  value,
  active = true,
  debounceMs = PAGE_RENDER_DEBOUNCE_MS,
  render = renderTemplateWithLayout,
}: UsePageRenderOptions): PageRenderState {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const [result, setResult] = useState<PageRenderResult | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [attempt, setAttempt] = useState(0);
  const latest = useRef({ org, kind, value, render });
  const finished = useRef<string | null>(null);
  const drawn = useRef(false);
  const retried = useRef(false);
  useEffect(() => {
    latest.current = { org, kind, value, render };
  });
  // The organization is identified by id only: saving a template refreshes the organization object, which must not redraw.
  const key = useMemo(
    () => JSON.stringify([org.id, kind, value.pdfLayout, value.layoutSchemaV2]),
    [org.id, kind, value],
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
            const { org, kind, value, render } = latest.current;
            const drawing = await render({
              org,
              kind,
              value,
              context,
              isCurrent: (current) => store.isCurrent(current),
              signal: owner.signal,
            });
            if (owner.signal.aborted) return;
            finished.current = token;
            drawn.current = true;
            sequence += 1;
            setResult({ id: `page-render-${sequence}`, ...drawing });
            setOutcome({ token, error: "" });
          } catch (error) {
            if (owner.signal.aborted || isAbort(error)) return;
            finished.current = token;
            setOutcome({
              token,
              error:
                error instanceof DocumentEngineError
                  ? error.message
                  : "The page could not be drawn. Try again.",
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

  const error = outcome?.token === token ? outcome.error : "";
  const settled = outcome?.token === token;
  const status: PageRenderStatus = !active
    ? "idle"
    : error
      ? "error"
      : settled
        ? "ready"
        : result
          ? "updating"
          : "loading";
  return {
    result,
    status,
    error,
    retry: () => {
      // "Try again" is a request, not an edit: it draws at once.
      retried.current = true;
      setAttempt((count) => count + 1);
    },
  };
}
