import { useEffect, useMemo, useRef, useState } from "react";
import type { Organization } from "../../../api/contracts";
import type { RequestContext } from "../../../api/client";
import { isAbort } from "../../../api/errors";
import { DocumentEngineError } from "../../../document-engine/types";
import type { DocumentDraft } from "../../../domain/document";
import { useAuth } from "../../../auth/provider";
import { useWorkspace } from "../../../app/workspace-context";

/** How long the letter must stay still before the preview is drawn again. */
export const LETTER_PREVIEW_DEBOUNCE_MS = 600;

export interface LetterPdfInput {
  org: Organization;
  draft: DocumentDraft;
  /** The letter variables (`resolveLetterVariables`), merged over the document's own. */
  extraContext: Record<string, string>;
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
 * The live PDF beside the form: changes are debounced, a draw that is overtaken is aborted and never shown, the previous
 * page stays until the next is ready, and every object URL is revoked once replaced and on unmount.
 */
export function useLetterPreview(
  input: LetterPdfInput,
  active = true,
  debounceMs = LETTER_PREVIEW_DEBOUNCE_MS,
): LetterPreview {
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
  useEffect(() => {
    latest.current = input;
  });
  const key = useMemo(
    () => JSON.stringify([input.org.id, input.draft, input.extraContext]),
    [input.org.id, input.draft, input.extraContext],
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
            const blob = await renderLetterPdf(
              latest.current,
              context,
              (c) => store.isCurrent(c),
              owner.signal,
            );
            if (owner.signal.aborted) return;
            const count = await pdfPageCount(blob);
            if (owner.signal.aborted) return;
            finished.current = token;
            drawn.current = true;
            setUrl(URL.createObjectURL(blob));
            setPages(count);
            setOutcome({ token, error: "" });
          } catch (error) {
            if (owner.signal.aborted || isAbort(error)) return;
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
      drawn.current && !retried.current ? debounceMs : 0,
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
