import { useState } from "react";
import { InlineAlert } from "../../design-system";
import { ApiError, isAbort, safeMessage } from "../../api/errors";
import { useClients } from "../../api/resource-hooks";
import { salesApi, type SaleDetail } from "../../api/sales";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { formatMoney } from "../../domain/money";
import {
  cashSaleReceiptPdfSpec,
  methodLabel,
  pdfTaxOf,
  PdfPreviewDialog,
  usePdfPreview,
  type PdfOrg,
  type ReceiptSize,
} from "../customer-accounts/public";
import { hasReceipt, paymentEntry, saleEntry } from "./model";

/**
 * Receipt of a cash sale, through the existing Customer accounts receipt builder and PDF preview (Download and Share
 * live in that dialog). A register row has no lines, so `show` loads the sale first; the detail page already has it and
 * calls `showSale`. A credit sale has no receipt: there is no money taken to acknowledge, and the customer's statement
 * lists what was paid later. The returned `view` holds the preview dialog and any error; render it once in the page.
 */
export function useSaleReceipt() {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const clients = useClients();
  const pdf = usePdfPreview();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  async function showSale(sale: SaleDetail, size: ReceiptSize) {
    if (!hasReceipt(sale)) {
      setError("This sale is void and has no receipt.");
      return;
    }
    const payment = paymentEntry(sale);
    const hasPayment = payment && payment.status === "active" && payment.amount_minor > 0;
    const client = clients.data?.find((c) => c.id === sale.client_id);
    const name = sale.client_name || client?.name || `Customer ${sale.client_id}`;
    const phone = client?.phone ?? "";
    const currency = sale.currency || organization.currency;
    const org: PdfOrg = {
      id: organization.id,
      name: organization.name,
      currency,
      email: organization.email,
      phone: organization.phone,
      // The sale's own receipt header (name of the tax, registration number) when it has one.
      tax: sale.tax
        ? {
            label: sale.tax.label || pdfTaxOf(organization).label,
            registrationNumber: sale.tax.registration_number,
          }
        : pdfTaxOf(organization),
    };
    const clientMeta =
      client?.meta_json && typeof client.meta_json === "object"
        ? (client.meta_json as Record<string, unknown>)
        : null;
    const clientTaxId =
      typeof clientMeta?.tax_id === "string"
        ? clientMeta.tax_id
        : typeof clientMeta?.gstin === "string"
          ? clientMeta.gstin
          : "";
    const isTax = Boolean(sale.tax);
    await pdf.show(
      cashSaleReceiptPdfSpec(
        org,
        {
          name,
          phone,
          tax_id: clientTaxId,
        },
        saleEntry(sale),
        hasPayment ? payment : null,
        currency,
        size,
      ),
      {
        title: hasPayment ? "Cash sale receipt" : isTax ? "Tax invoice" : "Sale invoice",
        description: `${sale.reference_no} for ${name}.`,
        filename: `${isTax ? "tax-invoice" : "receipt"}-${sale.reference_no || sale.id}.pdf`,
        shareText: hasPayment
          ? `Receipt ${sale.reference_no} from ${organization.name}: ${formatMoney(payment.amount_minor, currency)} received on ${payment.entry_date}${payment.method ? ` (${methodLabel(payment.method)})` : ""}. Thank you, ${name}.`
          : `Invoice ${sale.reference_no} from ${organization.name}: ${formatMoney(sale.amount_minor, currency)} for ${name}. Thank you.`,
        phone,
      },
    );
  }

  async function show(id: number, size: ReceiptSize) {
    setError("");
    setPending(true);
    try {
      const sale = await salesApi.get(store.api, context, id);
      if (!store.isCurrent(context)) return;
      await showSale(sale, size);
    } catch (failure) {
      if (store.isCurrent(context) && !isAbort(failure))
        setError(
          failure instanceof ApiError
            ? safeMessage(failure)
            : "The receipt could not be prepared. Please try again.",
        );
    } finally {
      if (store.isCurrent(context)) setPending(false);
    }
  }

  const message = error || pdf.error;
  return {
    show,
    showSale: async (sale: SaleDetail, size: ReceiptSize) => {
      setError("");
      await showSale(sale, size);
    },
    pending: pending || pdf.pending,
    view: (
      <>
        {message && <InlineAlert tone="error">{message}</InlineAlert>}
        {pdf.preview && (
          <PdfPreviewDialog preview={pdf.preview} onClose={pdf.close} />
        )}
      </>
    ),
  };
}
