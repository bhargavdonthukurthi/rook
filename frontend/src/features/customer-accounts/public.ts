/**
 * The public entry point of Customer accounts: the ONLY file other features import from this folder (AGENTS.md rule
 * 13, no cross-feature screen-internal imports). Features such as Sales reuse these routes, dialogs and helpers instead
 * of copying them; everything else here (the statement page, entry table, forms, schemas) stays private.
 *
 * - `saleNewPath`: constructs `/org/:orgId/sales/new` URLs with optional `clientId` or `mode=walkin`.
 * - `PaymentDialog`: records money received from one customer (`clientId`, `clientName`); the server settles the
 *   oldest bills first.
 * - `VoidDialog`: voids one entry; managers only (the caller decides who sees the action). Takes the whole entry
 *   because it reads the reference and the linked payment.
 * - `usePdfPreview` + `PdfPreviewDialog` + `cashSaleReceiptPdfSpec`: render and show / download / share a receipt.
 * - Pure helpers: `addDays`, `methodLabel`, `quantityLabel`, `customerName`, `coverageText`, `useDebounced`.
 * - Sales tax (optional, per organization): `useSalesTax` is null while the organization does not charge it;
 *   `entryTaxView` reads the tax of an entry or sale row; `pdfTaxOf` names the tax and the shop's registration number
 *   for a receipt header.
 *
 * Every dialog refreshes the shared `accountResources` or `ledgerResources` (both include "sales") after it saves.
 */
export function saleNewPath(
  orgId: number,
  options?: { clientId?: number; mode?: "walkin" },
): string {
  const params = new URLSearchParams();
  if (options?.clientId !== undefined)
    params.set("clientId", String(options.clientId));
  if (options?.mode === "walkin") params.set("mode", "walkin");
  const qs = params.toString();
  return `/org/${orgId}/sales/new${qs ? `?${qs}` : ""}`;
}
export { PaymentDialog } from "./payment-dialog";
export { VoidDialog } from "./void-dialog";
export { PdfPreviewDialog, usePdfPreview } from "./pdf-preview";
export {
  cashSaleReceiptPdfSpec,
  deliveryChallanPdfSpec,
  paymentReceiptPdfSpec,
  requiresRevenueStamp,
  type DeliveryChallanOptions,
  type ReceiptSize,
} from "./receipt-pdf";
export { activeReceiptTemplateSchema } from "./receipt-template";
export {
  amountToIndianWords,
  buildUpiQrDataUrl,
  formatGstState,
  pdfOrgFromOrganization,
  resolveSaleDocumentTitle,
  type PdfCustomer,
  type PdfOrg,
  type PdfTax,
} from "./pdf-common";
export {
  accountStatementPdfSpec,
  computeStatementAgingBuckets,
} from "./statement-pdf";
export { pdfTaxOf, useSalesTax } from "./sales-tax";
export { useReceiptOffer } from "./receipt-flow";
export { downloadBlob, sharePdf, type ShareOutcome } from "./share";
export {
  addDays,
  coverageText,
  customerName,
  entryTaxView,
  isWalkIn,
  methodLabel,
  quantityLabel,
  whatsappLink,
  type EntryTaxView,
} from "./model";
export { useDebounced } from "./use-debounced";
