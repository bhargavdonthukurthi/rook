import { documentPageMargins } from "../../document-engine/table-layout";
import { splitAddressLines } from "../../domain/address";
import {
  hasDocumentLineTaxOverrides,
  type DocumentDraft,
} from "../../domain/document";
import { isRatesOnly } from "../../domain/quote-pricing";
import type {
  ImageBlockSource,
  TemplateLayoutSchema,
} from "./templates/types/template-schema";
import type { PdfDocumentSpec, PdfBlock } from "../../document-engine/types";
import { extraFields, type DocumentRow } from "./model";
import {
  breakdownWithSaved,
  postTaxAdjustmentsWithSaved,
  documentTables,
  tableBlocks,
  totalsGate,
} from "./pdf-parts";
import { LAYOUT_SNAPSHOT_KEY, readLayoutSnapshot } from "./templates/document-design";
import { CLASSIC_MARGIN_PT, DEFAULT_MARGIN_MM } from "./templates/page-settings";
import { wantsLetterhead } from "./templates/letterhead-rules";
import { schemaToPdfBlocks, type TemplateRuntimeData } from "./templates/schema-to-pdf";
import { buildVariableContext } from "./templates/variables";
import {
  getTemplateConfig,
  type DocumentTemplateConfig,
  type TemplateBlockId,
} from "./template-customization";
import { ApiError, isAbort } from "../../api/errors";
import { requireCompanySnapshot } from "./issue-document-checks";
import { pdfImageBytesOnce } from "../../api/pdf-image";
import {
  letterheadFromBlobOnce,
  reserveLetterheadSpace,
} from "../../api/letterhead-asset";
import type { Organization } from "../../api/contracts";
import type { RequestContext } from "../../api/client";
import { readBrandingAssetOnce } from "../../api/branding-asset-cache";
import {
  renderDocumentPdf,
  renderDocumentPdfWithLayout,
} from "../../api/render-document-pdf";
import type { PdfLayoutReport } from "../../document-engine/layout-report";
import { orgBrandHex } from "../../api/org-pdf-branding";
export function documentPdfSpec(
  org: { id: number; name: string; [key: string]: unknown },
  d: DocumentDraft,
  saved?: Partial<DocumentRow>,
  /** Extra `{{key}}` values merged over the document's own (a composed letter's fields). Absent: nothing changes. */
  extraContext?: Record<string, string>,
  /** Transient runtime data (worker roster rows, per-document custom tables) kept out of saved templates. */
  runtimeData?: TemplateRuntimeData,
): PdfDocumentSpec {
  const ratesOnly = isRatesOnly(d.kind, d.metaJson);
  const b = breakdownWithSaved(d, saved),
    currency = d.currencyCode;
  const tmpl = getTemplateConfig(
    d.metaJson,
    org as unknown as Organization,
    d.kind,
  );
  // A document created from a template with a canvas design prints that design; any other document, or one whose
  // stored design is not valid, prints the fixed sections below exactly as before.
  const schema = readLayoutSnapshot(d.metaJson);
  if (schema && d.metaJson.document_type !== "debit_note") return schemaPdfSpec(org, d, saved, tmpl, schema, extraContext, runtimeData);
  const tables = documentTables(d, ratesOnly);
  const layout = d.pdfLayout || "letterhead";
  const isCorporate = layout === "classic_corporate";
  const isSubcontractor = layout === "construction_subcontractor";

  const { showTotal, showSubtotal } = totalsGate(d, tables, ratesOnly);
  const boxTotal =
    tmpl.totalsStyle === "boxed" ||
    isCorporate ||
    isSubcontractor ||
    !!tables.at(-1)?.boxedTotal;

  const totalsBlocks: PdfBlock[] = [];
  const money = (label: string, minor: number, boxed = false) =>
    totalsBlocks.push({ type: "money", label, minor, currency, boxed });

  if (showSubtotal)
    money("Subtotal", b.subtotal, isCorporate || boxTotal);
  if (showTotal) {
    if (b.discount) money("Discount", -b.discount);
    if (tmpl.showTaxBreakdown && (d.taxPercent || hasDocumentLineTaxOverrides(d)))
      money(
        hasDocumentLineTaxOverrides(d) ? "Tax" : `Tax (${d.taxPercent}%)`,
        b.tax,
      );
    for (const entry of postTaxAdjustmentsWithSaved(d, saved)) money(entry.label, entry.amountMinor);
    if (b.shipping) money("Shipping charges", b.shipping);
    if (b.adjustment) money("Adjustment", b.adjustment);
    if (b.roundOff) money("Round off", b.roundOff);
    if (showTotal) money("Total", b.total, boxTotal);
    if (tmpl.showRetention && d.retentionPercent) {
      money(
        `Retention (${d.retentionPercent}%)`,
        b.retention,
        isSubcontractor || boxTotal,
      );
      if (d.retentionReleaseDate)
        totalsBlocks.push({
          type: "text",
          text: `Retention release: ${d.retentionReleaseDate}`,
        });
    }
    if (d.kind === "invoice" && showTotal)
      money(
        "Balance due",
        b.balance,
        isCorporate || isSubcontractor || boxTotal,
      );
  }

  const signatureBlocks: PdfBlock[] = [];
  if (tmpl.showSignatoryBlock) {
    signatureBlocks.push(
      { type: "text", text: "\n\n" },
      {
        type: "text",
        text: "____________________________________",
        bold: true,
      },
      {
        type: "text",
        text: tmpl.signatoryName,
        bold: true,
      },
      { type: "text", text: tmpl.signatoryTitle },
    );
  }
  if (tmpl.showStampBox) {
    signatureBlocks.push({
      type: "text",
      text: `\n[ ${tmpl.stampBoxLabel} ]`,
      align: "right",
    });
  }

  const hidden = new Set(tmpl.hiddenBlocks ?? []);
  const blockMap: Record<TemplateBlockId, PdfBlock[]> = {
    header: [], // header drawn via spec.branding
    meta: [
      { type: "text", text: `Date: ${d.issueDate}` },
      {
        type: "text",
        text: `${d.kind === "quote" ? "Valid until" : "Due date"}: ${d.dueDate ?? "—"}`,
      },
    ],
    recipient: [
      {
        type: "text",
        // Same line as the studio preview ("To, Client").
        text: `${tmpl.recipientPrefix} ${d.clientName}`,
        bold: true,
      },
      ...[
        ...(tmpl.showClientAddress ? splitAddressLines(d.clientAddress) : []),
        tmpl.showClientEmail && d.clientEmail,
        // The client's tax number, labelled like the organization's own ("TRN: ..."); nothing when the document has none.
        d.clientTaxId.trim() && `TRN: ${d.clientTaxId.trim()}`,
        d.salutation,
      ]
        .filter((v): v is string => typeof v === "string" && Boolean(v))
        .map((text) => ({ type: "text" as const, text })),
    ],
    scope: [
      ...[
        tmpl.showProject && d.project && `Project: ${d.project}`,
        tmpl.showSubject && d.subject && `Subject: ${d.subject}`,
      ]
        .filter((v): v is string => typeof v === "string" && Boolean(v))
        .map((text) => ({ type: "text" as const, text })),
      ...extraFields(d.metaJson).map((v) => ({
        type: "text" as const,
        text: `${v.label}: ${v.value}`,
      })),
    ],
    items: tableBlocks(d, tables),
    totals: totalsBlocks,
    notes: d.notes
      ? [
          {
            type: "text" as const,
            text: tmpl.notesTitle,
            bold: true,
            keepWithNext: true,
          },
          { type: "text" as const, text: d.notes },
        ]
      : [],
    terms: [
      ...(d.paymentTerms
        ? [
            {
              type: "text" as const,
              text: tmpl.termsTitle,
              bold: true,
              keepWithNext: true,
            },
            { type: "text" as const, text: d.paymentTerms },
          ]
        : []),
      ...(d.kind === "invoice" &&
      tmpl.showBankDetails &&
      (d.bankDetails.trim() ||
        (typeof (org as Record<string, unknown> | undefined)?.bank_details ===
        "string"
          ? ((org as Record<string, unknown>).bank_details as string).trim()
          : ""))
        ? [
            {
              type: "text" as const,
              text: "Bank Details",
              bold: true,
              keepWithNext: true,
            },
            {
              type: "text" as const,
              text:
                d.bankDetails.trim() ||
                (
                  (org as Record<string, unknown> | undefined)?.bank_details as
                    | string
                    | undefined
                )?.trim() ||
                "",
            },
          ]
        : []),
    ],
    signatures: signatureBlocks,
  };

  const order =
    tmpl.blockOrder && tmpl.blockOrder.length > 0
      ? tmpl.blockOrder
      : ([
          "header",
          "meta",
          "recipient",
          "scope",
          "items",
          "totals",
          "notes",
          "terms",
          "signatures",
        ] as TemplateBlockId[]);

  const blocks: PdfBlock[] = ratesOnly
    ? [
        { type: "text", text: "Rates only", bold: true },
        { type: "text", text: "Final value depends on measured quantities." },
        {
          type: "text",
          text: `Unit rates in ${currency}. ${d.taxPercent ? `Rates exclude tax (${d.taxPercent}%).` : "No tax applied to rates."}`,
        },
      ]
    : [];
  for (const bId of order) {
    if (!hidden.has(bId) && blockMap[bId]) {
      blocks.push(...blockMap[bId]);
    }
  }

  const pageMargins = documentPageMargins(layout);

  // Per-document heading override (e.g. "PAYMENT APPLICATION") takes precedence over template default.
  const metaTitle =
    typeof d.metaJson.document_title === "string"
      ? d.metaJson.document_title.trim()
      : "";
  const isDebitNote = d.metaJson.document_type === "debit_note";
  const title = isDebitNote ? "DEBIT NOTE" : metaTitle || tmpl.documentTitle.trim();
  const reference = isDebitNote ? `Debit note ${d.reference}` : d.metaJson.document_type === "credit_note" ? `Credit note ${d.reference}` : `${tmpl.referencePrefix.trim()} ${d.reference}`;
  if (isDebitNote && typeof d.metaJson.source_invoice_reference === "string") blocks.unshift({ type: "text", text: `Against invoice ${d.metaJson.source_invoice_reference}`, bold: true });
  const brandColor = orgBrandHex({ brand_color: tmpl.accentColor });
  const brandDetails = [
    tmpl.showArabicName ? org.name_arabic : null,
    ...(tmpl.showContactInfo ? splitAddressLines(org.address) : []),
    tmpl.showContactInfo ? org.email : null,
    tmpl.showContactInfo ? org.phone : null,
    tmpl.showTagline ? org.tagline : null,
    tmpl.showTaxId && typeof org.tax_id === "string" && org.tax_id.trim()
      ? `TRN: ${org.tax_id.trim()}`
      : null,
    tmpl.showRegistration &&
    typeof org.registration_number === "string" &&
    org.registration_number.trim()
      ? `CR: ${org.registration_number.trim()}`
      : null,
  ].filter((v): v is string => typeof v === "string" && !!v);

  return {
    orgId: org.id,
    title,
    reference,
    branding: {
      orgId: org.id,
      name: org.name,
      color: brandColor,
      details: brandDetails,
    },
    blocks,
    ...(tmpl.footerNote?.trim() ? { footerNote: tmpl.footerNote.trim() } : {}),
    tableStyle: {
      header: tmpl.tableHeaderStyle,
      grid: tmpl.tableGridStyle,
      density: tmpl.tableDensity,
    },
    page: {
      ...pageMargins,
      ...templatePageMargins(tmpl.pageMarginsMm),
      orientation:
        d.customTable?.orientation ?? tmpl.pageOrientation ?? "portrait",
      ...(tmpl.watermarkText?.trim()
        ? { watermark: { text: tmpl.watermarkText.trim() } }
        : {}),
    },
  };
}
/** The spec of a document printed from its canvas design (see `schemaToPdfBlocks`). */
function schemaPdfSpec(
  org: { id: number; name: string; [key: string]: unknown },
  d: DocumentDraft,
  saved: Partial<DocumentRow> | undefined,
  tmpl: DocumentTemplateConfig,
  schema: TemplateLayoutSchema,
  extraContext?: Record<string, string>,
  runtimeData?: TemplateRuntimeData,
): PdfDocumentSpec {
  const baseContext = buildVariableContext(org, d, saved);
  const printed = schemaToPdfBlocks({
    schema,
    draft: d,
    org,
    tmpl,
    ctx: extraContext ? { ...baseContext, ...extraContext } : baseContext,
    saved,
    runtimeData,
  });
  return {
    orgId: org.id,
    title: printed.title,
    reference: printed.reference,
    branding: {
      orgId: org.id,
      name: org.name,
      color: printed.brandColor,
      details: printed.brandDetails,
      ...(printed.headerStyle ? { header: printed.headerStyle } : {}),
      ...(printed.arabicName ? { arabicName: printed.arabicName } : {}),
      ...(printed.contactLine ? { contactLine: printed.contactLine } : {}),
    },
    blocks: printed.blocks,
    ...(printed.titleStrip ? { titleStrip: printed.titleStrip } : {}),
    ...(printed.titleFirstPageOnly ? { titleFirstPageOnly: true } : {}),
    // The design's own footer line wins; otherwise the template's footer note, as before.
    ...(printed.footerText
      ? { footerNote: printed.footerText }
      : tmpl.footerNote?.trim()
        ? { footerNote: tmpl.footerNote.trim() }
        : {}),
    tableStyle: printed.tableStyle,
    baseFontSize: printed.baseFontSize,
    ...(printed.fontFamily ? { fontFamily: printed.fontFamily } : {}),
    page: {
      ...documentPageMargins(d.pdfLayout || "letterhead"),
      // Margins the user set win, then margins the design carries that differ from the default; otherwise the
      // "PDF page layout" choice sets them, or the Flutter page (30 / 120 / 60) under the classic chrome.
      ...(printed.chrome === "classic"
        ? classicPageMargins(tmpl.pageMarginsMm ?? printed.marginsMm)
        : templatePageMargins(chosenMargins(tmpl, printed.marginsMm))),
      ...(printed.chrome ? { chrome: printed.chrome } : {}),
      ...(printed.pageSize ?? {}),
      ...(printed.pageNumbers ? { pageNumbers: printed.pageNumbers } : {}),
      ...(printed.pageBackground ? { background: printed.pageBackground } : {}),
      ...(printed.pageBorder ? { border: printed.pageBorder } : {}),
      orientation: d.customTable?.orientation ?? printed.orientation,
      ...(printed.watermark ? { watermark: printed.watermark } : {}),
      preprinted: printed.preprinted,
      ...(printed.headerOverBackground ? { headerOverBackground: true } : {}),
    },
  };
}
/**
 * What the pictures of a document need: whether the logo prints at the header, and which organization pictures image
 * blocks of the canvas design ask for. A document with no canvas design needs only the template's logo switch.
 */
export function documentPictures(
  org: { id: number; name: string; [key: string]: unknown },
  d: DocumentDraft,
): { showLogo: boolean; imageSources: ImageBlockSource[] } {
  const tmpl = getTemplateConfig(d.metaJson, org as unknown as Organization, d.kind);
  const schema = readLayoutSnapshot(d.metaJson);
  if (!schema) return { showLogo: tmpl.showLogo, imageSources: [] };
  const printed = schemaToPdfBlocks({
    schema,
    draft: d,
    org,
    tmpl,
    ctx: {},
  });
  return { showLogo: printed.showLogo, imageSources: printed.imageSources };
}
const MM_TO_PT = 72 / 25.4;
/** The canvas page default (15 mm all round): a design that still has it says nothing about margins. */
function isDefaultMargins(mm: { top: number; right: number; bottom: number; left: number }) {
  return mm.top === 15 && mm.right === 15 && mm.bottom === 15 && mm.left === 15;
}
/**
 * The margins the user or the design chose on the standard page: the template's own, else the design's when they
 * differ from the default. The classic page reads its margins side by side (`classicPageMargins`).
 */
function chosenMargins(
  tmpl: DocumentTemplateConfig,
  design: { top: number; right: number; bottom: number; left: number },
) {
  return tmpl.pageMarginsMm ?? (isDefaultMargins(design) ? undefined : design);
}
/**
 * The margins of a classic page (the Flutter look), each side on its own: a side still at the canvas default (15 mm)
 * was never chosen and keeps the classic page's own margin (30 pt sides, 120 pt top, 60 pt bottom); any other value is
 * the user's and prints exactly. The top margin is a minimum (the engine starts the body below the header when the
 * margin is smaller than the header needs) and so is the bottom (the foot zone). The editor sheet and the Document panel
 * read the same rule (`resolveMarginsMm`). Equal sides give no `marginRight`, as for the standard page.
 */
function classicPageMargins(mm: {
  top: number;
  right: number;
  bottom: number;
  left: number;
}): { margin: number; marginRight?: number; top: number; bottom: number } {
  const pt = (side: "top" | "right" | "bottom" | "left") =>
    mm[side] === DEFAULT_MARGIN_MM ? CLASSIC_MARGIN_PT[side] : mm[side] * MM_TO_PT;
  const left = pt("left"),
    right = pt("right");
  return {
    margin: left,
    ...(right !== left ? { marginRight: right } : {}),
    top: pt("top"),
    bottom: pt("bottom"),
  };
}
/**
 * The engine takes the left margin as `margin` and the right one as `marginRight` only when it differs, so a page with
 * equal sides is described exactly as before and each side is honoured when the user set them apart.
 */
function templatePageMargins(
  mm: DocumentTemplateConfig["pageMarginsMm"],
): { margin: number; marginRight?: number; top: number; bottom: number } | null {
  if (!mm) return null;
  return {
    margin: mm.left * MM_TO_PT,
    ...(mm.right !== mm.left ? { marginRight: mm.right * MM_TO_PT } : {}),
    top: mm.top * MM_TO_PT,
    bottom: mm.bottom * MM_TO_PT,
  };
}
type DocumentPdfArgs = [
  org: Organization,
  draft: DocumentDraft,
  context: RequestContext,
  current: (c: RequestContext) => boolean,
  signal?: AbortSignal,
  saved?: DocumentRow,
  extraContext?: Record<string, string>,
  onBrandingWarning?: (message: string) => void,
  runtimeData?: TemplateRuntimeData,
];
/** Captures the organization capability and immutable request identity; engine gets bytes only. */
export async function createDocumentPdf(...args: DocumentPdfArgs): Promise<Blob> {
  const { spec, isCurrent, signal } = await prepareDocumentPdf(...args);
  return renderDocumentPdf(spec, isCurrent, signal);
}
/** Issue only a complete customer-facing snapshot; previews remain permissive. */
export async function createDocumentIssuePdf(...args: DocumentPdfArgs): Promise<Blob> {
  const [org, draft, context, current, inputSignal, saved, extraContext, onBrandingWarning, runtimeData] = args;
  if (!saved) throw new ApiError(422, "Open and save this draft again to capture company details before issuing.");
  requireCompanySnapshot(saved);
  let warning = "";
  const { spec, isCurrent, signal } = await prepareDocumentPdf(
    org, draft, context, current, inputSignal, saved, extraContext,
    (message) => { warning = message; onBrandingWarning?.(message); },
    runtimeData,
  );
  const company = savedCompanyForPdf(org, saved);
  const letterheadWanted = wantsLetterhead({
    pageConfig: readLayoutSnapshot(draft.metaJson)?.pageConfig,
    pdfLayout: draft.pdfLayout,
  });
  if (letterheadWanted && typeof company.letterhead_url === "string" && company.letterhead_url.trim() && !spec.branding.letterhead) {
    throw new ApiError(422, "The configured letterhead could not be loaded. Check Branding before issuing.");
  }
  const { showLogo, imageSources } = documentPictures(company, draft);
  const logoWanted = (!spec.branding.letterhead || imageSources.includes("logo") || Boolean(spec.page?.headerOverBackground)) && (showLogo || imageSources.includes("logo"));
  if (warning || (logoWanted && typeof company.logo_url === "string" && company.logo_url.trim() && !spec.branding.logo)) {
    throw new ApiError(422, "The configured logo could not be loaded. Check Branding before issuing.");
  }
  return renderDocumentPdf(spec, isCurrent, signal);
}
/** A transient proforma preview from an invoice draft. It is never uploaded or issued. */
export async function createProformaPreviewPdf(...args: DocumentPdfArgs): Promise<Blob> {
  return renderProformaPdf(false, args);
}

/** The generated issue candidate is stored unchanged before a proforma is marked issued. */
export async function createProformaIssuePdf(...args: DocumentPdfArgs): Promise<Blob> {
  return renderProformaPdf(true, args);
}

async function renderProformaPdf(issue: boolean, args: DocumentPdfArgs): Promise<Blob> {
  const [org, draft, context, current, signal, saved, , onBrandingWarning] = args;
  if (draft.kind !== "invoice") throw new Error("A proforma preview requires an invoice draft.");
  // A canvas can contain a hard-coded tax-invoice heading. Use the standard
  // layout so the temporary preview cannot inherit that heading.
  const meta = { ...draft.metaJson };
  delete meta[LAYOUT_SNAPSHOT_KEY];
  delete meta.template_customization;
  delete meta.document_title;
  const preview = { ...draft, metaJson: meta };
  let brandingWarning = "";
  const { spec, isCurrent } = await prepareDocumentPdf(
    org, preview, context, current, signal, saved, undefined,
    (message) => { brandingWarning = message; onBrandingWarning?.(message); },
    undefined, false,
  );
  if (issue) {
    if (brandingWarning) throw new Error(brandingWarning);
    const wantsConfiguredLetterhead = typeof org.letterhead_url === "string" && Boolean(org.letterhead_url.trim()) && wantsLetterhead({ pdfLayout: preview.pdfLayout });
    if (wantsConfiguredLetterhead && !spec.branding.letterhead) throw new Error("The configured letterhead could not be loaded. Check Branding before issuing the proforma.");
    if (!spec.branding.letterhead && typeof org.logo_url === "string" && org.logo_url.trim() && !spec.branding.logo) throw new Error("The configured logo could not be loaded. Check Branding before issuing the proforma.");
  }
  spec.title = issue ? "PROFORMA INVOICE" : "PROFORMA PREVIEW";
  spec.reference = draft.reference ? `${issue ? "Proforma" : "Draft reference:"} ${draft.reference}` : "Unnumbered preview";
  spec.blocks.unshift({ type: "text", text: issue ? "Proforma only — this is not an issued invoice." : "Proforma preview only — not an issued invoice.", bold: true });
  spec.page = { ...spec.page, watermark: { text: "PROFORMA", opacity: 0.08 } };
  return renderDocumentPdf(spec, isCurrent, signal);
}

/**
 * `createDocumentPdf` (same arguments, same PDF) and where the engine put every design block, row, table row, header,
 * title strip and footer on the pages (`document-engine/layout-report.ts`): the "page" editor lays its clickable regions
 * over the PDF from it.
 */
export async function createDocumentPdfWithLayout(
  ...args: DocumentPdfArgs
): Promise<{ blob: Blob; layout: PdfLayoutReport }> {
  const { spec, isCurrent, signal } = await prepareDocumentPdf(...args);
  return renderDocumentPdfWithLayout(spec, isCurrent, signal);
}
/** Use the server-captured company details for this saved document. */
function savedCompanyForPdf(org: Organization, saved?: DocumentRow): Organization {
  const snapshot = saved?.company_snapshot_json;
  if (!snapshot || snapshot.snapshot_version !== 1 || snapshot.id !== org.id) return org;
  const result: Record<string, unknown> = { ...org };
  for (const key of ["name", "name_arabic", "tagline", "address", "email", "phone", "website", "tax_id", "registration_number", "brand_color", "logo_url", "stamp_url", "signature_url", "letterhead_url", "bank_details", "currency", "default_pdf_template"]) {
    result[key] = typeof snapshot[key] === "string" ? snapshot[key] : "";
  }
  result.meta_json = snapshot.meta_json && typeof snapshot.meta_json === "object" && !Array.isArray(snapshot.meta_json)
    ? snapshot.meta_json : {};
  return result as Organization;
}

/** The spec with its organization pictures loaded (all org-scoped, authenticated reads), ready for the engine. */
async function prepareDocumentPdf(
  org: Organization,
  draft: DocumentDraft,
  context: RequestContext,
  current: (c: RequestContext) => boolean,
  signal?: AbortSignal,
  saved?: DocumentRow,
  extraContext?: Record<string, string>,
  onBrandingWarning?: (message: string) => void,
  runtimeData?: TemplateRuntimeData,
  useCompanySnapshot = true,
) {
  const orgSnapshot = structuredClone(useCompanySnapshot ? savedCompanyForPdf(org, saved) : org),
    d = structuredClone(draft);
  if (
    d.orgId !== orgSnapshot.id ||
    context.orgId !== d.orgId ||
    !current(context)
  )
    throw Error("Document workspace changed.");
  const spec = documentPdfSpec(orgSnapshot, d, saved, extraContext, runtimeData);
  const asset = async (url: unknown) => {
    if (typeof url !== "string" || !url) return null;
    try {
      // The same picture is read once per upload, not on every drawing (the page view draws on every edit).
      return await readBrandingAssetOnce({ url, context, current, signal });
    } catch {
      return null;
    }
  };
  // A canvas design can ask for the letterhead page itself (`pageConfig.isPreprintedLetterhead`); a document with no
  // canvas, or one saved with the letterhead page layout, keeps asking through its layout.
  const letterheadWanted = wantsLetterhead({
    pageConfig: readLayoutSnapshot(d.metaJson)?.pageConfig,
    pdfLayout: d.pdfLayout,
  });
  const letterhead = letterheadWanted
    ? await asset(orgSnapshot.letterhead_url)
    : null;
  // The template's "Show Company Logo" switch applies to the logo only; a letterhead replaces the whole header.
  const { showLogo, imageSources } = documentPictures(orgSnapshot, d);
  // A logo picture block prints the logo wherever it sits, so it is loaded whenever a block asks for it.
  const wantsLogoPicture = imageSources.includes("logo");
  // A design that prints its company header on the letterhead needs the logo too.
  const headerOnLetterhead = !!spec.page?.headerOverBackground;
  const logo =
    (letterhead && !wantsLogoPicture && !headerOnLetterhead) ||
    !(showLogo || wantsLogoPicture)
      ? null
      : await asset(orgSnapshot.logo_url);
  for (const source of ["stamp", "signature"] as const) {
    if (!imageSources.includes(source)) continue;
    const rawUrl = orgSnapshot[`${source}_url`];
    if (typeof rawUrl !== "string" || !rawUrl) continue;
    const label =
      source === "stamp" ? "Official Seal / Stamp" : "Authorized Signature";
    const actionVerb = source === "stamp" ? "stamped" : "signed";
    let blob: Blob;
    try {
      blob = await readBrandingAssetOnce({
        url: rawUrl,
        context,
        current,
        signal,
      });
    } catch (error) {
      if (isAbort(error) || signal?.aborted || !current(context)) throw error;
      throw new Error(
        `Your organization's ${label} could not be loaded (documents cannot be ${actionVerb}). Check Branding settings and upload a PNG, JPEG, WebP, or GIF image.`,
        { cause: error },
      );
    }
    if (blob.type === "application/pdf") {
      throw new Error(
        `Your organization's ${label} is a PDF and cannot be ${actionVerb} onto documents. Upload a PNG, JPEG, WebP, or GIF image in Branding settings.`,
      );
    }
    try {
      spec.branding[source] = await pdfImageBytesOnce(blob);
    } catch (error) {
      if (isAbort(error) || signal?.aborted || !current(context)) throw error;
      throw new Error(
        `Your organization's ${label} could not be decoded as an image. Upload a PNG, JPEG, WebP, or GIF image in Branding settings.`,
        { cause: error },
      );
    }
  }

  if (letterhead) {
    spec.branding.letterhead = await letterheadFromBlobOnce(letterhead);
    // A letterhead reserves its own space; page margins can only widen it.
    spec.page = reserveLetterheadSpace(spec.page);
  }
  if (logo) {
    if (logo.type === "application/pdf") {
      const warning =
        "Your organization's company logo is a PDF and was skipped (only PNG, JPEG, WebP, or GIF logos can be drawn in document headers). Upload an image logo in Branding settings.";
      console.warn(`[document-pdf] ${warning}`);
      onBrandingWarning?.(warning);
    } else {
      try {
        spec.branding.logo = await pdfImageBytesOnce(logo);
      } catch (error) {
        if (isAbort(error) || signal?.aborted || !current(context)) throw error;
        const warning =
          "Your organization's company logo could not be decoded and was skipped. Upload a PNG, JPEG, WebP, or GIF image in Branding settings.";
        console.warn(`[document-pdf] ${warning}`, error);
        onBrandingWarning?.(warning);
      }
    }
  }
  if (!current(context) || signal?.aborted)
    throw Error("Document workspace changed.");
  return { spec, isCurrent: () => current(context), signal };
}
