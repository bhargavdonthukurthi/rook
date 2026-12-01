import { CLASSIC_PAGE } from "../document-engine/classic-chrome";
import type { PdfBranding, PdfDocumentSpec } from "../document-engine/types";
import type { RequestContext } from "./client";
import { readBrandingAsset } from "./branding-assets";
import { pdfImageBytes } from "./pdf-image";

/** The letterhead page of a PDF: an image, or page one of a PDF file. */
export type PdfLetterhead = NonNullable<PdfBranding["letterhead"]>;

/** A downloaded letterhead file as the engine takes it (page one of a PDF, or a PNG/JPEG picture). */
export async function letterheadFromBlob(blob: Blob): Promise<PdfLetterhead> {
  return blob.type === "application/pdf"
    ? {
        format: "pdf",
        bytes: new Uint8Array(await blob.arrayBuffer()),
        pageIndex: 0,
      }
    : await pdfImageBytes(blob);
}

/**
 * A letterhead reserves its own space; page margins can only widen it. The classic chrome's own top (120) is the one
 * exception: over a letterhead it is the Flutter 105, which a margin the design chose still widens.
 */
export function reserveLetterheadSpace(
  page: PdfDocumentSpec["page"],
): NonNullable<PdfDocumentSpec["page"]> {
  const classicTop =
    page?.chrome === "classic" && page.top === CLASSIC_PAGE.top;
  return {
    ...page,
    top: Math.max(105, classicTop ? CLASSIC_PAGE.topLetterhead : (page?.top ?? 0)),
    bottom: Math.max(60, page?.bottom ?? 0),
    margin: Math.max(30, page?.margin ?? 0),
    ...(page?.marginRight !== undefined
      ? { marginRight: Math.max(30, page.marginRight) }
      : {}),
  };
}

/**
 * Reads the organization's letterhead through the authenticated current-org capability. A letterhead that cannot be
 * read (none uploaded, unreadable, a stale context) gives `null`: the document prints without it instead of failing.
 */
export async function readOrgLetterhead(input: {
  url: unknown;
  context: RequestContext;
  current: (context: RequestContext) => boolean;
  signal?: AbortSignal;
}): Promise<PdfLetterhead | null> {
  const { url, context, current, signal } = input;
  if (typeof url !== "string" || !url) return null;
  try {
    return await letterheadFromBlob(
      await readBrandingAsset({ url, context, current, signal }),
    );
  } catch {
    return null;
  }
}
const letterheads = new WeakMap<Blob, Promise<PdfLetterhead>>();
/** `letterheadFromBlob`, once per blob (see `pdfImageBytesOnce`: the same read-only use, a failure is not remembered). */
export function letterheadFromBlobOnce(blob: Blob): Promise<PdfLetterhead> {
  let known = letterheads.get(blob);
  if (!known) {
    known = letterheadFromBlob(blob);
    letterheads.set(blob, known);
    known.catch(() => {
      if (letterheads.get(blob) === known) letterheads.delete(blob);
    });
  }
  return known;
}
