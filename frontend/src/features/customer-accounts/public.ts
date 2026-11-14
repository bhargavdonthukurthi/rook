/**
 * The public entry point of Customer accounts: the ONLY file other features import from this folder (AGENTS.md rule
 * 13, no cross-feature screen-internal imports). Features such as Sales reuse these dialogs and helpers instead of
 * copying them; everything else here (the statement page, entry table, forms, schemas) stays private.
 *
 * - `SaleDialog`: records a sale. Without `clientId` it asks for the customer (with the walk-in shortcut); with it the
 *   customer is fixed. `onRecorded` receives the new sale and its linked payment (cash sale), `close` ends the dialog.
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
export { SaleDialog } from "./sale-dialog";
export { PaymentDialog } from "./payment-dialog";
export { VoidDialog } from "./void-dialog";
export { PdfPreviewDialog, usePdfPreview } from "./pdf-preview";
export {
  cashSaleReceiptPdfSpec,
  deliveryChallanPdfSpec,
  type DeliveryChallanOptions,
  type ReceiptSize,
} from "./receipt-pdf";
export type { PdfOrg, PdfTax } from "./statement-pdf";
export { pdfTaxOf, useSalesTax } from "./sales-tax";
export { useReceiptOffer } from "./receipt-flow";
export {
  addDays,
  coverageText,
  customerName,
  entryTaxView,
  methodLabel,
  quantityLabel,
  type EntryTaxView,
} from "./model";
export { useDebounced } from "./use-debounced";
