import { useCallback, useMemo } from "react";
import { useDocumentTemplates } from "../../api/document-templates";
import {
  orgBrandHex,
  withDocumentStyle,
  withOrgBranding,
  type DocumentStyle,
} from "../../api/org-pdf-branding";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import type { PdfDocumentSpec } from "../../document-engine/types";
import { hasHeaderStyle, resolveHeaderStyle } from "./templates/header-model";
import { wantsLetterhead } from "./templates/letterhead-rules";
import {
  emptyLibrary,
  orgDefaultLayout,
  type TemplateLibrary,
} from "./templates/template-model";
import type {
  CompanyHeaderBlock,
  TemplateLayoutSchema,
} from "./templates/types/template-schema";
import {
  TEMPLATE_VARIABLES,
  resolveDroppingEmptyLines,
  type VariableContext,
} from "./templates/variables";

/**
 * The organization's document style: what its default INVOICE template says about the look every document of the
 * organization should share (header, footer line, letterhead). Documents that build their own spec (statements,
 * receipts, payment applications, HR letters, payslips) read it so they look like the invoices do. The type lives with
 * the code that applies it (`api/org-pdf-branding.ts`).
 *
 * Pure and additive. An organization with no default invoice template gets `NO_DOCUMENT_STYLE`, which changes nothing:
 * every consumer returns the spec it was given. (The organization's default page layout alone is not a style: new
 * organizations default to `letterhead`, and printing every statement on a letterhead because of a column default
 * would change documents of organizations that never chose a look.)
 */
export type { DocumentStyle };

/** The style of an organization that has none: applying it changes nothing. */
export const NO_DOCUMENT_STYLE: DocumentStyle = Object.freeze({
  accentColor: null,
  headerStyle: null,
  footerText: null,
  useLetterhead: false,
  preprinted: false,
  headerOnLetterhead: "hide",
  labelLanguage: "en",
});

/** Whether the style asks for anything at all. */
export function hasDocumentStyle(style: DocumentStyle | null | undefined): boolean {
  return (
    !!style &&
    (style.accentColor !== null ||
      style.headerStyle !== null ||
      style.footerText !== null ||
      style.useLetterhead)
  );
}

type StyleOrg = {
  default_pdf_template?: unknown;
  letterhead_url?: unknown;
  name?: unknown;
  address?: unknown;
  email?: unknown;
  phone?: unknown;
  tax_id?: unknown;
};

const str = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

/**
 * What a footer line can say on a document that is not a canvas document: the company's own fields. Every other
 * template variable resolves to empty (so a line that holds only document or client values is dropped, never printed
 * as a raw `{{...}}`).
 */
function companyOnlyContext(org: StyleOrg): VariableContext {
  const ctx: VariableContext = { "custom.*": "1" };
  for (const variable of TEMPLATE_VARIABLES)
    if (!variable.generic) ctx[variable.key] = "";
  ctx["company.name"] = str(org.name);
  ctx["company.address"] = str(org.address);
  ctx["company.email"] = str(org.email);
  ctx["company.phone"] = str(org.phone);
  ctx["company.tax_id"] = str(org.tax_id);
  return ctx;
}

/** The company header block of a design: a shown one first, any one otherwise (as `deriveLegacyConfig` picks it). */
function headerBlockOf(schema: TemplateLayoutSchema): CompanyHeaderBlock | null {
  let hidden: CompanyHeaderBlock | null = null;
  for (const row of schema.rows)
    for (const column of row.columns)
      if (column.block.type === "company_header") {
        if (row.visible) return column.block;
        hidden ??= column.block;
      }
  return hidden;
}

/**
 * The document style of an organization from its template library: the default template of kind `invoice`. No default
 * invoice template (or a library that has not loaded) is `NO_DOCUMENT_STYLE`.
 */
export function resolveDocumentStyle(
  org: StyleOrg | null | undefined,
  library: TemplateLibrary = emptyLibrary(),
): DocumentStyle {
  const id = library.defaultByKind.invoice;
  const item = id
    ? library.items.find((i) => i.id === id && i.kind === "invoice")
    : undefined;
  if (!org || !item) return NO_DOCUMENT_STYLE;
  const schema = item.layoutSchemaV2;
  const page = schema.pageConfig;
  const settings = headerBlockOf(schema)?.settings;
  const footer = page.footerText
    ? resolveDroppingEmptyLines(page.footerText, companyOnlyContext(org)).trim()
    : "";
  return {
    accentColor: orgBrandHex({ brand_color: schema.brandConfig.accentColor }) ?? null,
    headerStyle: hasHeaderStyle(settings) ? resolveHeaderStyle(settings) : null,
    footerText: footer || null,
    useLetterhead: wantsLetterhead({
      pageConfig: page,
      pdfLayout: item.pdfLayout,
      orgDefaultLayout: orgDefaultLayout(org),
    }),
    preprinted: page.isPreprintedLetterhead === true,
    headerOnLetterhead: page.headerOnLetterhead === "print" ? "print" : "hide",
    labelLanguage: page.labelLanguage ?? "en",
  };
}

/**
 * The organization's document style for the preview and download flows. Reads the template library the app already
 * loads (`useDocumentTemplates`), no request of its own. While the library loads, or when the user cannot read it, the
 * style is empty and documents print as they always did.
 */
export function useDocumentStyle(): DocumentStyle {
  const { organization } = useWorkspace();
  const { library } = useDocumentTemplates();
  return useMemo(
    () => resolveDocumentStyle(organization, library),
    [organization, library],
  );
}

/**
 * A function that gives a spec the organization's style (header look, footer line, letterhead page) for flows that do
 * not already pass through `withOrgBranding`: payment applications and payslips. A4 documents only; returns the same
 * spec when the organization has no style.
 */
export function useStyledSpec(): (
  spec: PdfDocumentSpec,
  signal?: AbortSignal,
) => Promise<PdfDocumentSpec> {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const style = useDocumentStyle();
  return useCallback(
    (spec, signal) =>
      withDocumentStyle(
        spec,
        organization,
        context,
        () => store.isCurrent(context),
        signal,
        style,
      ),
    [organization, context, store, style],
  );
}

/**
 * Resolves document style for classic-aligned workflows (such as Payment Applications) that fall back to the
 * organization's uploaded letterhead when the org default PDF template is `letterhead` and no custom default invoice
 * template overrides it.
 */
export function resolveBrandedDocumentStyle(
  org: StyleOrg | null | undefined,
  library: TemplateLibrary = emptyLibrary(),
): DocumentStyle {
  const base = resolveDocumentStyle(org, library);
  if (
    !hasDocumentStyle(base) &&
    org?.default_pdf_template === "letterhead" &&
    typeof org.letterhead_url === "string" &&
    Boolean(org.letterhead_url.trim())
  ) {
    return { ...NO_DOCUMENT_STYLE, useLetterhead: true };
  }
  return base;
}

/**
 * Applies full organization branding (`logo_url`, `brand_color`) alongside document style (header look, footer line,
 * letterhead page + margins). Used by Payment Applications so their PDFs match Classic Invoice + letterhead output.
 */
export function useBrandedStyledSpec(): (
  spec: PdfDocumentSpec,
  signal?: AbortSignal,
) => Promise<PdfDocumentSpec> {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const { library } = useDocumentTemplates();
  const style = useMemo(
    () => resolveBrandedDocumentStyle(organization, library),
    [organization, library],
  );
  return useCallback(
    (spec, signal) =>
      withOrgBranding(
        spec,
        organization,
        context,
        () => store.isCurrent(context),
        signal,
        style,
      ),
    [organization, context, store, style],
  );
}
