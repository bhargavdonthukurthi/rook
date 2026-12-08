import { useEffect, useMemo, useRef, useState } from "react";
import type { Organization } from "../../../api/contracts";
import type { RequestContext } from "../../../api/client";
import { isAbort } from "../../../api/errors";
import { DocumentEngineError } from "../../../document-engine/types";
import type { DocumentDraft } from "../../../domain/document";
import type { TemplateRuntimeData } from "../../documents/templates/schema-to-pdf";
import { useAuth } from "../../../auth/provider";
import { useWorkspace } from "../../../app/workspace-context";

/** How long the letter must stay still before the preview is drawn again (the floor: see `adaptiveDelay`). */
export const LETTER_PREVIEW_DEBOUNCE_MS = 600;
/** The longest the preview ever waits after a keystroke, however slow the last draw was. */
export const LETTER_PREVIEW_MAX_DELAY_MS = 3000;

/**
 * The wait before a draw: the floor, or twice the last draw's duration when that is longer, never more than the cap. A
 * long letter that takes 3 s to draw is not started again every 600 ms of typing (each draw holds the page); a short
 * one keeps the quick 600 ms.
 */
export function adaptiveDelay(
  lastRenderMs: number,
  floorMs = LETTER_PREVIEW_DEBOUNCE_MS,
  capMs = LETTER_PREVIEW_MAX_DELAY_MS,
): number {
  if (!Number.isFinite(lastRenderMs) || lastRenderMs <= 0) return floorMs;
  return Math.min(Math.max(floorMs, 2 * lastRenderMs), Math.max(floorMs, capMs));
}

/** Lets the browser paint and handle input before the next long synchronous stretch (a macrotask, not a microtask). */
export const yieldToEventLoop = () =>
  new Promise<void>((resolve) => {
    window.setTimeout(resolve, 0);
  });

/** What the hook draws with: replaceable in tests so the clock and the engine stay out of them. */
export interface LetterPreviewDeps {
  render: typeof renderLetterPdf;
  countPages: typeof pdfPageCount;
  now: () => number;
}

export interface LetterPdfInput {
  org: Organization;
  draft: DocumentDraft;
  /** The letter variables (`resolveLetterVariables`), merged over the document's own. */
  extraContext: Record<string, string>;
  /** Transient runtime data (worker rows, per-document custom tables). */
  runtimeData?: TemplateRuntimeData;
}

/** Draws the letter with the real pipeline (`createDocumentPdf`: canvas design, letterhead, logo, branding). */
export async function renderLetterPdf(
  input: LetterPdfInput,
  context: RequestContext,
  current: (c: RequestContext) => boolean,
  signal?: AbortSignal,
): Promise<Blob> {
  // Lazy: the PDF builder and engine load only when a letter is first drawn (AGENTS rule 16).
  const { createDocumentPdf } = await import("../../documents/pdf");
  return createDocumentPdf(
    input.org,
    input.draft,
    context,
    current,
    signal,
    undefined,
    input.extraContext,
    undefined,
    input.runtimeData,
  );
}

/** The number of pages of a PDF, or `null` when it cannot be read. */
export async function pdfPageCount(blob: Blob): Promise<number | null> {
  try {
    const { PDFDocument } = await import("pdf-lib");
    const pdf = await PDFDocument.load(await blob.arrayBuffer(), {
      ignoreEncryption: true,
    });
    return pdf.getPageCount();
  } catch {
    return null;
  }
}

export interface LetterPreview {
  url: string | null;
  pages: number | null;
  rendering: boolean;
  error: string;
  retry: () => void;
}

type Outcome = { token: string; error: string };

/**
 * The live PDF beside the form: changes are debounced (the wait grows with how long the last draw took), a draw that is
 * overtaken is aborted and never shown (a generation counter, so even one that cannot be interrupted mid-layout loses),
 * the previous page stays until the next is ready, the page gets a turn before and after the heavy synchronous layout,
 * and every object URL is revoked once replaced and on unmount. Unchanged inputs (deep-equal by their JSON) draw nothing.
 */
export function useLetterPreview(
  input: LetterPdfInput,
  active = true,
  debounceMs = LETTER_PREVIEW_DEBOUNCE_MS,
  deps: Partial<LetterPreviewDeps> = {},
): LetterPreview {
  // Read through a ref so a caller passing fresh functions each render never restarts a draw that is under way.
  const seam = useRef(deps);
  useEffect(() => {
    seam.current = deps;
  });
  const { store } = useAuth();
  const { context } = useWorkspace();
  const [url, setUrl] = useState<string | null>(null);
  const [pages, setPages] = useState<number | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(input);
  const finished = useRef<string | null>(null);
  const drawn = useRef(false);
  const retried = useRef(false);
  /** How long the last finished draw took: the next wait grows with it. */
  const lastDrawMs = useRef(0);
  /** Counts draws as they start; a draw that is no longer the newest never shows its result. */
  const generation = useRef(0);
  useEffect(() => {
    latest.current = input;
  });
  const key = useMemo(
    () =>
      JSON.stringify([
        input.org.id,
        input.draft,
        input.extraContext,
        input.runtimeData ?? null,
      ]),
    [input.org.id, input.draft, input.extraContext, input.runtimeData],
  );
  const token = `${key}#${attempt}`;

  useEffect(() => {
    if (!active || finished.current === token) return;
    const owner = new AbortController();
    const delay =
      drawn.current && !retried.current
        ? adaptiveDelay(lastDrawMs.current, debounceMs)
        : 0;
    const timer = window.setTimeout(
      () => {
        const mine = ++generation.current;
        const stale = () => owner.signal.aborted || mine !== generation.current;
        void (async () => {
          try {
            retried.current = false;
            const {
              render = renderLetterPdf,
              countPages = pdfPageCount,
              now = () => performance.now(),
            } = seam.current;
            const started = now();
            // Let the page handle the keystroke that scheduled this draw before the engine holds it.
            await yieldToEventLoop();
            if (stale()) return;
            const blob = await render(
              latest.current,
              context,
              (c) => store.isCurrent(c),
              owner.signal,
            );
            // An overtaken draw still teaches the next wait how heavy this letter is.
            lastDrawMs.current = now() - started;
            if (stale()) return;
            await yieldToEventLoop();
            if (stale()) return;
            const count = await countPages(blob);
            if (stale()) return;
            finished.current = token;
            drawn.current = true;
            setUrl(URL.createObjectURL(blob));
            setPages(count);
            setOutcome({ token, error: "" });
          } catch (error) {
            if (stale() || isAbort(error)) return;
            finished.current = token;
            setOutcome({
              token,
              error:
                error instanceof DocumentEngineError
                  ? error.message
                  : "The letter could not be drawn. Try again.",
            });
          }
        })();
      },
      delay,
    );
    return () => {
      window.clearTimeout(timer);
      owner.abort();
    };
  }, [active, token, debounceMs, store, context]);

  useEffect(
    () => () => {
      if (url) URL.revokeObjectURL(url);
    },
    [url],
  );

  return {
    url,
    pages,
    rendering: active && outcome?.token !== token,
    error: outcome?.token === token ? outcome.error : "",
    retry: () => {
      retried.current = true;
      setAttempt((count) => count + 1);
    },
  };
}
