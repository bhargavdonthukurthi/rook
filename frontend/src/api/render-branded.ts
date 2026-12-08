import type { Organization } from "./contracts";
import type { RequestContext } from "./client";
import type { PdfDocumentSpec } from "../document-engine";
import { readBrandingAsset } from "./branding-assets";
import { pdfImageBytes } from "./pdf-image";
import { loadDocumentFonts, loadArabicDocumentFont } from "./document-fonts";
import { specNeedsShaping } from "../document-engine/spec-text";
/** Shared local HR documents use the same captured-org capabilities and byte-only engine boundary. */
export async function renderBrandedPdf(
  org: Organization,
  input: PdfDocumentSpec,
  layout: string,
  context: RequestContext,
  current: (c: RequestContext) => boolean,
  signal?: AbortSignal,
  onBrandingWarning?: (message: string) => void,
) {
  const snapshot = structuredClone(org),
    spec = structuredClone(input);
  const check = () => {
    if (
      signal?.aborted ||
      snapshot.id !== context.orgId ||
      spec.orgId !== snapshot.id ||
      !current(context)
    )
      throw new DOMException("Document owner changed.", "AbortError");
  };
  check();
  spec.fonts = await loadDocumentFonts(signal);
  const url =
    layout === "letterhead" ? snapshot.letterhead_url : snapshot.logo_url;
  const asset =
    typeof url === "string" && url
      ? await readBrandingAsset({ url, context, current, signal })
      : null;
  if (asset) {
    if (layout === "letterhead") {
      spec.branding.letterhead =
        asset.type === "application/pdf"
          ? {
              format: "pdf",
              bytes: new Uint8Array(await asset.arrayBuffer()),
              pageIndex: 0,
            }
          : await pdfImageBytes(asset);
    } else if (asset.type !== "application/pdf") {
      spec.branding.logo = await pdfImageBytes(asset);
    } else {
      const warning =
        "Your organization's company logo is a PDF and was skipped (only PNG, JPEG, WebP, or GIF logos can be drawn in non-letterhead headers). Upload an image logo in Branding settings.";
      console.warn(`[render-branded] ${warning}`);
      onBrandingWarning?.(warning);
    }
  }
  check();
  let shaper:
    | Awaited<
        ReturnType<
          typeof import("../document-engine/browser-text-shaper").createBrowserTextShaper
        >
      >
    | undefined;
  try {
    // Every text surface of the spec (footer note, watermark, nested cells and all), not a hand-picked few.
    if (specNeedsShaping(spec)) {
      const { createBrowserTextShaper } =
        await import("../document-engine/browser-text-shaper");
      shaper = await createBrowserTextShaper(
        await loadArabicDocumentFont(signal),
      );
      spec.shaper = shaper;
    }
    const { renderPdf } = await import("../document-engine");
    const blob = await renderPdf(spec);
    check();
    return blob;
  } finally {
    shaper?.dispose();
  }
}
export async function saveLocalPdf(blob: Blob, filename: string) {
  if (blob.type !== "application/pdf" || !blob.size)
    throw Error("PDF is unavailable.");
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  let clicked = false;
  try {
    link.href = url;
    link.download = filename.replace(/[^a-zA-Z0-9_.-]/g, "_");
    document.body.append(link);
    link.click();
    clicked = true;
  } finally {
    link.remove();
    if (clicked) {
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } else {
      URL.revokeObjectURL(url);
    }
  }
}
