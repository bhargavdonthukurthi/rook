import type { PdfDocumentSpec } from "../document-engine/types";
import type { RequestContext } from "./client";
import { readBrandingAsset } from "./branding-assets";
import { pdfImageBytes } from "./pdf-image";

/** `#rrggbb` for the engine from a stored brand colour with or without the leading hash; undefined when none is set. */
export function orgBrandHex(org: {
  brand_color?: unknown;
}): string | undefined {
  const raw = org.brand_color;
  return typeof raw === "string" && raw.trim()
    ? `#${raw.trim().replace(/^#/, "")}`
    : undefined;
}

/**
 * Applies the organization's brand colour and logo to a PDF whose builder does not know about them (customer account
 * statements and receipts, the client invoice statement). A spec that already carries a colour, logo or letterhead is
 * left alone, and an organization with neither gets back exactly the spec it passed in. Assets are read through the
 * authenticated current-org capability; a logo that cannot be read is skipped rather than failing the document.
 */
export async function withOrgBranding(
  spec: PdfDocumentSpec,
  org: { id: number; brand_color?: unknown; logo_url?: unknown },
  context: RequestContext,
  current: (context: RequestContext) => boolean,
  signal?: AbortSignal,
): Promise<PdfDocumentSpec> {
  if (org.id !== spec.orgId || context.orgId !== spec.orgId) return spec;
  const color = spec.branding.color ?? orgBrandHex(org);
  let logo = spec.branding.logo;
  if (
    !logo &&
    !spec.branding.letterhead &&
    typeof org.logo_url === "string" &&
    org.logo_url
  ) {
    try {
      logo = await pdfImageBytes(
        await readBrandingAsset({
          url: org.logo_url,
          context,
          current,
          signal,
        }),
      );
    } catch {
      // A stale context is caught by the caller's own check after rendering; a missing or unreadable logo is skipped.
      logo = undefined;
    }
  }
  if (color === spec.branding.color && logo === spec.branding.logo) return spec;
  return {
    ...spec,
    branding: {
      ...spec.branding,
      ...(color ? { color } : {}),
      ...(logo ? { logo } : {}),
    },
  };
}
