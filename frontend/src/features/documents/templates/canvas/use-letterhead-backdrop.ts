import { useContext, useEffect, useRef, useState } from "react";
import { readBrandingAsset } from "../../../../api/branding-assets";
import { isAbort } from "../../../../api/errors";
import { WorkspaceContext } from "../../../../app/workspace-context";
import type { LetterheadOrganization } from "./letterhead-in-effect";

export type LetterheadBackdropStatus =
  | "idle"
  | "loading"
  | "ready"
  | "missing"
  | "error";

export interface LetterheadBackdrop {
  /** An object URL of the letterhead picture (page one when it is a PDF); `null` unless the status is `ready`. */
  url: string | null;
  status: LetterheadBackdropStatus;
}

/** A PDF page is drawn about this many pixels wide (A4 at roughly 1.5 times the screen size) and never beyond the pixel cap. */
const PDF_TARGET_WIDTH_PX = 1200;
const PDF_MAX_PIXELS = 8_000_000;
const CACHE_LIMIT = 4;

/**
 * Pictures already made, by organization and letterhead address: a second visit to the editor (or a second canvas)
 * does not download or draw the letterhead again. Only the bytes are cached; every user of the picture makes and
 * revokes its own object URL.
 */
const cache = new Map<string, Blob>();

function remember(key: string, picture: Blob) {
  cache.delete(key);
  cache.set(key, picture);
  while (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/** Test hook: forget every cached letterhead picture. */
export function clearLetterheadBackdropCache() {
  cache.clear();
}

function check(signal: AbortSignal) {
  if (signal.aborted) throw new DOMException("Aborted", "AbortError");
}

/** Draws page one of a PDF onto an offscreen canvas and returns it as a PNG. pdf.js loads only when this runs. */
async function pdfFirstPage(pdfBlob: Blob, signal: AbortSignal): Promise<Blob> {
  const bytes = new Uint8Array(await pdfBlob.arrayBuffer());
  check(signal);
  const pdfjs = await import("pdfjs-dist");
  const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
  check(signal);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const task = pdfjs.getDocument({
    data: bytes,
    useSystemFonts: false,
    standardFontDataUrl: "/pdfjs/standard_fonts/",
    cMapUrl: "/pdfjs/cmaps/",
    cMapPacked: true,
    wasmUrl: "/pdfjs/wasm/",
    useWorkerFetch: true,
    stopAtErrors: true,
    disableAutoFetch: true,
    disableRange: true,
    enableXfa: false,
  });
  const abort = () => void task.destroy();
  signal.addEventListener("abort", abort, { once: true });
  const canvas = document.createElement("canvas");
  try {
    const pdf = await task.promise;
    check(signal);
    const page = await pdf.getPage(1);
    try {
      const unit = page.getViewport({ scale: 1 });
      let scale = PDF_TARGET_WIDTH_PX / unit.width;
      const pixels = unit.width * unit.height * scale * scale;
      if (pixels > PDF_MAX_PIXELS) scale *= Math.sqrt(PDF_MAX_PIXELS / pixels);
      const viewport = page.getViewport({ scale });
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const render = page.render({ canvas, viewport });
      const stop = () => render.cancel();
      signal.addEventListener("abort", stop, { once: true });
      try {
        await render.promise;
      } finally {
        signal.removeEventListener("abort", stop);
      }
      check(signal);
      return await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob(
          (picture) =>
            picture
              ? resolve(picture)
              : reject(new Error("The letterhead could not be drawn.")),
          "image/png",
        ),
      );
    } finally {
      page.cleanup();
    }
  } finally {
    signal.removeEventListener("abort", abort);
    canvas.width = 0;
    canvas.height = 0;
    void task.destroy();
  }
}

type Outcome = { key: string; status: "ready" | "error"; url: string | null };

/**
 * The organization's letterhead as a picture the editor sheet can show behind the page. It loads the stored asset
 * exactly as the PDF does (`readBrandingAsset`, the same 5 MB cap, same-organization capability), turns page one of a
 * PDF into a picture with pdf.js, keeps the result per organization and letterhead address, and revokes every object
 * URL it made. Nothing is fetched while `enabled` is false; a load that is overtaken is aborted and never shown.
 */
export function useLetterheadBackdrop(
  organization: Pick<LetterheadOrganization, "id" | "letterhead_url"> | undefined,
  enabled: boolean,
): LetterheadBackdrop {
  const workspace = useContext(WorkspaceContext);
  const context = workspace?.context ?? null;
  const letterheadUrl =
    typeof organization?.letterhead_url === "string"
      ? organization.letterhead_url
      : "";
  const key =
    organization && letterheadUrl ? `${organization.id}|${letterheadUrl}` : "";
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  // The newest workspace identity, so a load started for an organization that is no longer shown is dropped.
  const latest = useRef(context);
  useEffect(() => {
    latest.current = context;
  });

  const active = enabled && key !== "" && context !== null;
  // Primitive identity, so a re-rendered provider that hands out an equal context does not restart the load.
  const sessionKey = context?.sessionKey;
  const generation = context?.generation;
  const orgId = context?.orgId;
  useEffect(() => {
    const context = latest.current;
    if (!active || !context) return;
    const owner = new AbortController();
    let made: string | null = null;
    void (async () => {
      try {
        let picture = cache.get(key);
        if (!picture) {
          const asset = await readBrandingAsset({
            url: letterheadUrl,
            context,
            current: (candidate) => {
              const now = latest.current;
              return (
                !!now &&
                now.sessionKey === candidate.sessionKey &&
                now.generation === candidate.generation &&
                now.orgId === candidate.orgId
              );
            },
            signal: owner.signal,
          });
          check(owner.signal);
          picture =
            asset.type === "application/pdf"
              ? await pdfFirstPage(asset, owner.signal)
              : asset;
          check(owner.signal);
          remember(key, picture);
        }
        check(owner.signal);
        made = URL.createObjectURL(picture);
        setOutcome({ key, status: "ready", url: made });
      } catch (error) {
        if (owner.signal.aborted || isAbort(error)) return;
        setOutcome({ key, status: "error", url: null });
      }
    })();
    return () => {
      owner.abort();
      if (made) URL.revokeObjectURL(made);
      // The revoked address must never be handed out again.
      const revoked = made;
      setOutcome((shown) => (revoked && shown?.url === revoked ? null : shown));
    };
  }, [active, key, letterheadUrl, sessionKey, generation, orgId]);

  if (!enabled) return { url: null, status: "idle" };
  if (key === "") return { url: null, status: "missing" };
  if (!context) return { url: null, status: "error" };
  if (outcome?.key !== key) return { url: null, status: "loading" };
  return { url: outcome.url, status: outcome.status };
}
