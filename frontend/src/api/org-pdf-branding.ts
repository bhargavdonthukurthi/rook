import type { PdfDocumentSpec, PdfHeaderStyle } from "../document-engine/types";
import type { RequestContext } from "./client";
import { readBrandingAsset } from "./branding-assets";
import { readOrgLetterhead, reserveLetterheadSpace } from "./letterhead-asset";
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
 * What the organization's default invoice template says about the look of its documents (see
 * `features/documents/document-style.ts`, which builds it). Every field is "nothing" when the organization has no such
 * template, and applying that changes nothing.
 */
export interface DocumentStyle {
  /** The template's accent colour as `#RRGGBB`; used only by an organization with no brand colour of its own. */
  accentColor: string | null;
  /** The company header look of the template; `null` when it chooses none (the engine's original header). */
  headerStyle: PdfHeaderStyle | null;
  /** The template's footer line with company variables filled in; `null` when it has none. */
  footerText: string | null;
  /** The template asks for the letterhead page (its layout is Letterhead, or its design is flagged pre-printed). */
  useLetterhead: boolean;
  /** The design is flagged as pre-printed stationery: nothing is drawn in the header area unless `print`. */
  preprinted: boolean;
  /** Whether the company header prints on top of the letterhead page. */
  headerOnLetterhead: "print" | "hide";
  /** The template's label language. Recorded only: statements and receipts are not translated. */
  labelLanguage: "en" | "ar" | "both";
}

/** The A4 default page of the engine, with a little room for the rounding of a stored size. */
const A4_WIDTH = { min: 590, max: 600 };

/**
 * Whether a spec prints on a portrait A4 page, the only page the organization's style applies to. Thermal rolls and A5
 * receipts, and landscape tables, keep their own page.
 */
function isA4Page(spec: PdfDocumentSpec): boolean {
  const width = spec.page?.width;
  if (width !== undefined && (width < A4_WIDTH.min || width > A4_WIDTH.max))
    return false;
  const table = spec.blocks.find((block) => block.type === "table");
  return (
    (spec.page?.orientation ??
      (table?.type === "table" ? table.table.orientation : null)) !== "landscape"
  );
}

/**
 * Header look and footer line of the style, for a spec that has none of its own. A4 documents only, and the very same
 * spec comes back when there is nothing to add. Synchronous: it reads no file, so HR letters (which load their own
 * letterhead through their PDF layout) use it directly.
 */
export function withStyleText(
  spec: PdfDocumentSpec,
  style: DocumentStyle | null | undefined,
): PdfDocumentSpec {
  if (!style || !isA4Page(spec)) return spec;
  const header = !spec.branding.header ? style.headerStyle : null;
  const footer = !spec.footerNote?.trim() ? style.footerText : null;
  if (!header && !footer) return spec;
  return {
    ...spec,
    ...(footer ? { footerNote: footer } : {}),
    ...(header ? { branding: { ...spec.branding, header } } : {}),
  };
}

type StyleOrg = { id: number; letterhead_url?: unknown };

/**
 * Gives a spec the organization's style: header look, footer line and, when the style asks for it, the letterhead page
 * (loaded through the authenticated current-org capability, with the same reserved space and header rules as
 * `createDocumentPdf`). Anything the builder already chose is kept. A4 documents only; a style of nothing, another
 * organization's spec or a letterhead that cannot be read leaves the spec as it was. `suppressLogo` says the header
 * area is the stationery's, so the logo must not be added to it.
 */
async function applyStyle(
  spec: PdfDocumentSpec,
  org: StyleOrg,
  context: RequestContext,
  current: (context: RequestContext) => boolean,
  signal: AbortSignal | undefined,
  style: DocumentStyle | null | undefined,
): Promise<{ spec: PdfDocumentSpec; suppressLogo: boolean }> {
  let next = withStyleText(spec, style);
  if (!style || !style.useLetterhead || !isA4Page(spec) || spec.branding.letterhead)
    return { spec: next, suppressLogo: false };
  const print = style.headerOnLetterhead === "print";
  const letterhead = await readOrgLetterhead({
    url: org.letterhead_url,
    context,
    current,
    signal,
  });
  let suppressLogo = false;
  if (letterhead) {
    next = {
      ...next,
      branding: { ...next.branding, letterhead },
      page: {
        ...reserveLetterheadSpace(next.page),
        ...(print ? { headerOverBackground: true } : {}),
      },
    };
    suppressLogo = !print;
  }
  // A design flagged as pre-printed stationery keeps the header area clear even when the file cannot be read.
  if (style.preprinted && !print && !next.page?.preprinted) {
    next = { ...next, page: { ...next.page, preprinted: true } };
    suppressLogo = true;
  }
  return { spec: next, suppressLogo };
}

/**
 * Applies the organization's document style (header look, footer line, letterhead page) to a PDF whose builder does not
 * know about it and prints no logo or brand colour of its own to add (payment applications, payslips). Same rules as
 * `withOrgBranding` for the style part; nothing else is added.
 */
export async function withDocumentStyle(
  spec: PdfDocumentSpec,
  org: StyleOrg,
  context: RequestContext,
  current: (context: RequestContext) => boolean,
  signal?: AbortSignal,
  style?: DocumentStyle | null,
): Promise<PdfDocumentSpec> {
  if (org.id !== spec.orgId || context.orgId !== spec.orgId) return spec;
  return (await applyStyle(spec, org, context, current, signal, style)).spec;
}

/**
 * Applies the organization's brand colour and logo to a PDF whose builder does not know about them (customer account
 * statements and receipts, the client invoice statement). A spec that already carries a colour, logo or letterhead is
 * left alone, and an organization with neither gets back exactly the spec it passed in. Assets are read through the
 * authenticated current-org capability; a logo that cannot be read is skipped rather than failing the document.
 *
 * With a `style` (the organization's default invoice template, see `features/documents/document-style.ts`) a statement
 * or A4 receipt also takes that template's header look, footer line and letterhead page, and its accent colour when
 * the organization has no brand colour. Without one, or on a thermal or A5 receipt, the output is exactly as before.
 */
export async function withOrgBranding(
  spec: PdfDocumentSpec,
  org: {
    id: number;
    brand_color?: unknown;
    logo_url?: unknown;
    letterhead_url?: unknown;
  },
  context: RequestContext,
  current: (context: RequestContext) => boolean,
  signal?: AbortSignal,
  style?: DocumentStyle | null,
): Promise<PdfDocumentSpec> {
  if (org.id !== spec.orgId || context.orgId !== spec.orgId) return spec;
  const styled = await applyStyle(spec, org, context, current, signal, style);
  const base = styled.spec;
  const color =
    base.branding.color ??
    orgBrandHex(org) ??
    (style && isA4Page(spec) ? (style.accentColor ?? undefined) : undefined);
  let logo = base.branding.logo;
  if (
    !logo &&
    !spec.branding.letterhead &&
    !styled.suppressLogo &&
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
  if (
    color === base.branding.color &&
    logo === base.branding.logo
  )
    return base;
  return {
    ...base,
    branding: {
      ...base.branding,
      ...(color ? { color } : {}),
      ...(logo ? { logo } : {}),
    },
  };
}
