import { useEffect, useMemo, useRef, useState } from "react";
import type { Organization } from "../../../../api/contracts";
import type { RequestContext } from "../../../../api/client";
import { isAbort } from "../../../../api/errors";
import { PipelineTrace, bindTrace, holdTrace } from "../../../../api/pipeline-trace";
import { useAuth } from "../../../../auth/provider";
import { useWorkspace } from "../../../../app/workspace-context";
import {
  DocumentEngineError,
} from "../../../../document-engine/types";
import type { PdfLayoutReport } from "../../../../document-engine/layout-report";
import { previewDraft } from "../sample";
import type { TemplateKind } from "../template-model";
import type { TemplateValue } from "../template-value";
import type { TemplateLayoutSchema } from "../types/template-schema";
import { classifyEdit, type EditUrgency } from "./edit-class";

/**
 * How long the design must stay still before the page view draws it again while someone types, until a drawing has been
 * timed (the classic preview waits 400). After that the wait follows the machine: see `adaptiveTypingDebounce`.
 */
export const PAGE_RENDER_DEBOUNCE_MS = 250;
/** The adaptive typing wait never goes below / above these (a fast machine reacts sooner, a slow one is not hammered). */
export const PAGE_RENDER_DEBOUNCE_MIN_MS = 150;
export const PAGE_RENDER_DEBOUNCE_MAX_MS = 300;

/**
 * The wait after typing, from how long the last drawing took: half of it, between 150 and 300 ms. A machine that draws in
 * 100 ms waits 150 ms for a pause in the typing (a keystroke every 150 ms still starts a drawing), a slow one that needs a
 * second waits 300 ms and is not started on every keystroke. With no drawing timed yet it is the fixed default.
 */
export function adaptiveTypingDebounce(lastRenderMs: number | null): number {
  if (lastRenderMs === null || !Number.isFinite(lastRenderMs) || lastRenderMs < 0) return PAGE_RENDER_DEBOUNCE_MS;
  return Math.round(
    Math.min(PAGE_RENDER_DEBOUNCE_MAX_MS, Math.max(PAGE_RENDER_DEBOUNCE_MIN_MS, lastRenderMs * 0.5)),
  );
}
/** The wait after an edit that is not typing (a switch, a select, a block deleted, moved or dropped, an undo): nothing more is coming. */
export const PAGE_RENDER_DISCRETE_DEBOUNCE_MS = 80;

/** One drawn PDF with the layout the engine put on its pages. `id` is new for every drawing (it keys the page cache). */
export interface PageRenderResult {
  id: string;
  blob: Blob;
  layout: PdfLayoutReport;
  /** The design key this drawing was made from (the page view compares it with the current one to know it is stale). */
  key?: string;
  /** The design this drawing was made from (what `pendingIds` is computed against). */
  schema?: TemplateLayoutSchema;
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
  /** The key of the newest design (changes with every edit, before it is drawn): compare with `result.key`. */
  key: string;
  retry: () => void;
}

export interface UsePageRenderOptions {
  org: Organization;
  kind: TemplateKind;
  value: TemplateValue;
  /** Draw only while the page view is shown (a hidden one does no work). */
  active?: boolean;
  /**
   * The wait after typing; any other edit waits at most `PAGE_RENDER_DISCRETE_DEBOUNCE_MS` (and never more than this).
   * Absent: it follows the last drawing's time (`adaptiveTypingDebounce`); a number fixes it (tests, fixtures).
   */
  debounceMs?: number;
  /** Replaces the real drawing (tests and fixtures). */
  render?: PageRenderFn;
  /** Extra document values that affect a custom renderer without changing its template. */
  renderKey?: string;
}

type Outcome = { token: string; error: string };
let sequence = 0;

/**
 * Draws the template with the real PDF engine for the page view, with the layout report. Changes are debounced by how
 * the design changed: typing waits for a pause (`PAGE_RENDER_DEBOUNCE_MS`), every other edit starts after
 * `PAGE_RENDER_DISCRETE_DEBOUNCE_MS`; the first drawing and a retry are immediate. A drawing that is overtaken is aborted and
 * never shown; a failure keeps the last good drawing and carries a message the engine worded for people, or a generic one.
 * Mirrors `useTemplatePreview` (the classic live preview), whose pipeline it shares.
 */
export function usePageRender({
  org,
  kind,
  value,
  active = true,
  debounceMs,
  render = renderTemplateWithLayout,
  renderKey,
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
  /** How long the last successful drawing took (ms), for the adaptive typing wait. */
  const lastRenderMs = useRef<number | null>(null);
  /** The value the last scheduled drawing was made for, and how urgently the change to the current one is wanted. */
  const seen = useRef<{ token: string; value: TemplateValue | null; urgency: EditUrgency }>({
    token: "",
    value: null,
    urgency: "now",
  });
  useEffect(() => {
    latest.current = { org, kind, value, render };
  });
  // The organization is identified by id only: saving a template refreshes the organization object, which must not redraw.
  const key = useMemo(
    () => JSON.stringify([org.id, kind, value.pdfLayout, value.layoutSchemaV2, renderKey]),
    [org.id, kind, value, renderKey],
  );
  const token = `${key}#${attempt}`;

  useEffect(() => {
    if (!active || finished.current === token) return;
    if (seen.current.token !== token) {
      const before = seen.current.value;
      seen.current = {
        token,
        value: latest.current.value,
        urgency:
          before === null
            ? "now"
            : classifyEdit(
                [before.pdfLayout, before.layoutSchemaV2],
                [latest.current.value.pdfLayout, latest.current.value.layoutSchemaV2],
              ),
      };
    }
    const urgency = seen.current.urgency;
    const owner = new AbortController();
    const trace = new PipelineTrace(retried.current ? "retry" : "edit", urgency);
    bindTrace(owner.signal, trace);
    trace.begin("pv:debounce");
    const typingWait = debounceMs ?? adaptiveTypingDebounce(lastRenderMs.current);
    const wait = !drawn.current || retried.current
      ? 0
      : urgency === "typing"
        ? typingWait
        : Math.min(typingWait, PAGE_RENDER_DISCRETE_DEBOUNCE_MS);
    const timer = window.setTimeout(
      () => {
        void (async () => {
          try {
            trace.end("pv:debounce");
            retried.current = false;
            const { org, kind, value, render } = latest.current;
            trace.begin("pv:assets");
            const started = performance.now();
            const drawing = await render({
              org,
              kind,
              value,
              context,
              isCurrent: (current) => store.isCurrent(current),
              signal: owner.signal,
            });
            if (owner.signal.aborted) return;
            lastRenderMs.current = performance.now() - started;
            finished.current = token;
            drawn.current = true;
            sequence += 1;
            const id = `page-render-${sequence}`;
            holdTrace(id, trace);
            setResult({ id, ...drawing, key, ...(value.layoutSchemaV2 ? { schema: value.layoutSchemaV2 } : {}) });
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
      wait,
    );
    return () => {
      window.clearTimeout(timer);
      owner.abort();
    };
  }, [active, token, key, debounceMs, store, context]);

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
    key,
    retry: () => {
      // "Try again" is a request, not an edit: it draws at once.
      retried.current = true;
      setAttempt((count) => count + 1);
    },
  };
}
