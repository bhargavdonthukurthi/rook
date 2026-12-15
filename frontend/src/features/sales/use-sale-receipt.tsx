import { useState } from "react";
import { InlineAlert } from "../../design-system";
import { useDocumentTemplates } from "../../api/document-templates";
import { ApiError, isAbort, safeMessage } from "../../api/errors";
import { clientsApi } from "../../api/clients";
import { salesApi, type SaleDetail } from "../../api/sales";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { formatMoney } from "../../domain/money";
import {
  activeReceiptTemplateSchema,
  cashSaleReceiptPdfSpec,
  deliveryChallanPdfSpec,
  methodLabel,
  paymentReceiptPdfSpec,
  pdfOrgFromOrganization,
  pdfTaxOf,
  PdfPreviewDialog,
  usePdfPreview,
  type PdfOrg,
  type ReceiptSize,
} from "../customer-accounts/public";
import {
  buildSaleWhatsAppMessage,
  buildWhatsAppUrl,
} from "../../domain/whatsapp";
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
  const { library } = useDocumentTemplates();
  const pdf = usePdfPreview();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  async function loadClient(id: number) {
    const result = await clientsApi.search(store.api, context, { id, include_archived: true, limit: 1 });
    if (!store.isCurrent(context)) throw new Error("Workspace changed.");
    const client = result.data[0];
    if (!client) throw new Error("Customer is unavailable.");
    return client;
  }

  async function showSale(sale: SaleDetail, size: ReceiptSize = "a4") {
    if (!hasReceipt(sale)) {
      setError("This sale is void and has no receipt.");
      return;
    }
    const payment = paymentEntry(sale);
    const hasPayment = payment && payment.status === "active" && payment.amount_minor > 0;
    const settledMinor = hasPayment ? payment.amount_minor : (sale.settled_minor ?? 0);
    const client = await loadClient(sale.client_id);
    const name = sale.client_name || client?.name || `Customer ${sale.client_id}`;
    const phone = client?.phone ?? "";
    const currency = sale.currency || organization.currency;
    const org: PdfOrg = pdfOrgFromOrganization(
      organization,
      currency,
      sale.tax
        ? {
            label: sale.tax.label || pdfTaxOf(organization).label,
            registrationNumber: sale.tax.registration_number,
          }
        : undefined,
    );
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
    const templateSchema = activeReceiptTemplateSchema(library, "sale");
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
        { templateSchema },
      ),
      {
        title: settledMinor > 0 ? "Sales receipt" : isTax ? "Tax invoice" : "Sale receipt",
        description: `${sale.reference_no} for ${name}.`,
        filename: `${isTax ? "tax-invoice" : "receipt"}-${sale.reference_no || sale.id}.pdf`,
        shareText: hasPayment
          ? `Receipt ${sale.reference_no} from ${organization.name}: ${formatMoney(payment.amount_minor, currency)} received on ${payment.entry_date}${payment.method ? ` (${methodLabel(payment.method)})` : ""}. Thank you, ${name}.`
          : `Sale ${sale.reference_no} from ${organization.name}: ${formatMoney(sale.amount_minor, currency)} for ${name}. Thank you.`,
        phone,
      },
    );
  }

  async function showPayment(
    sale: SaleDetail,
    settled: SaleDetail["settled_by"][number],
    size: ReceiptSize = "a4",
  ) {
    const client = await loadClient(sale.client_id);
    const name = sale.client_name || client?.name || `Customer ${sale.client_id}`;
    const phone = client?.phone ?? "";
    const currency = sale.currency || organization.currency;
    const org = pdfOrgFromOrganization(organization, currency);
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
    const payment = {
      id: settled.id,
      client_id: sale.client_id,
      entry_type: "PAYMENT",
      direction: "CREDIT" as const,
      amount_minor: settled.payment_amount_minor,
      currency,
      entry_date: settled.entry_date,
      due_date: null,
      reference_no: settled.reference_no,
      method: settled.method,
      note: "",
      lines: [],
      related_entry_id: sale.id,
      status: "active",
      void_reason: "",
      voided_at: null,
      created_at: null,
      created_by_user_id: null,
      running_balance_minor: null,
      settled_minor: settled.amount_minor,
      remaining_minor: 0,
      settlement: null,
      overdue: false,
      settles: [
        {
          entry_id: sale.id,
          reference_no: sale.reference_no,
          entry_date: sale.entry_date,
          amount_minor: settled.amount_minor,
        },
      ],
    };
    const templateSchema = activeReceiptTemplateSchema(library, "payment");
    await pdf.show(
      paymentReceiptPdfSpec(
        org,
        { name, phone, tax_id: clientTaxId },
        payment,
        [saleEntry(sale)],
        currency,
        size,
        { templateSchema },
      ),
      {
        title: "Payment receipt",
        description: `${settled.reference_no || `Payment #${settled.id}`} for ${name}.`,
        filename: `receipt-${settled.reference_no || settled.id}.pdf`,
        shareText: `Payment receipt ${settled.reference_no || `#${settled.id}`} from ${organization.name}: ${formatMoney(settled.payment_amount_minor, currency)} received on ${settled.entry_date}. Thank you, ${name}.`,
        phone,
      },
    );
  }

  async function show(id: number, size: ReceiptSize = "a4") {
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

  async function showChallan(sale: SaleDetail, size: ReceiptSize = "a4") {
    if (!hasReceipt(sale)) {
      setError("This sale is void and has no delivery challan.");
      return;
    }
    const client = await loadClient(sale.client_id);
    const name =
      sale.client_name || client?.name || `Customer ${sale.client_id}`;
    const phone = client?.phone ?? "";
    const currency = sale.currency || organization.currency;
    const org: PdfOrg = {
      id: organization.id,
      name: organization.name,
      currency,
      email: organization.email,
      phone: organization.phone,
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
    const challanNo = sale.reference_no
      ? `DC-${sale.reference_no}`
      : `DC-${sale.id}`;
    await pdf.show(
      deliveryChallanPdfSpec(
        org,
        {
          name,
          phone,
          tax_id: clientTaxId,
        },
        saleEntry(sale),
        currency,
        undefined,
        size,
      ),
      {
        title: "Delivery Challan / Packing Slip",
        description: `${challanNo} for ${name}.`,
        filename: `delivery-challan-${sale.reference_no || sale.id}.pdf`,
        shareText: `Delivery Challan ${challanNo} from ${organization.name} for ${name}. Total items value: ${formatMoney(sale.amount_minor, currency)}.`,
        phone,
      },
    );
  }

  async function showChallanById(id: number, size: ReceiptSize = "a4") {
    setError("");
    setPending(true);
    try {
      const sale = await salesApi.get(store.api, context, id);
      if (!store.isCurrent(context)) return;
      await showChallan(sale, size);
    } catch (failure) {
      if (store.isCurrent(context) && !isAbort(failure))
        setError(
          failure instanceof ApiError
            ? safeMessage(failure)
            : "The delivery challan could not be prepared. Please try again.",
        );
    } finally {
      if (store.isCurrent(context)) setPending(false);
    }
  }

  async function shareWhatsApp(sale: SaleDetail) {
    const client = await loadClient(sale.client_id);
    const name =
      sale.client_name || client?.name || `Customer ${sale.client_id}`;
    const phone = client?.phone ?? "";
    const currency = sale.currency || organization.currency;
    const payment = paymentEntry(sale);
    const paidMinor =
      payment && payment.status === "active"
        ? payment.amount_minor
        : (sale.settled_minor ?? 0);
    const balanceMinor = Math.max(0, sale.amount_minor - paidMinor);

    const message = buildSaleWhatsAppMessage({
      customerName: name,
      customerPhone: phone,
      orgName: organization.name,
      billNumber: sale.reference_no || `Sale #${sale.id}`,
      date: sale.entry_date,
      totalFormatted: formatMoney(sale.amount_minor, currency),
      paidFormatted: formatMoney(paidMinor, currency),
      balanceFormatted: formatMoney(balanceMinor, currency),
    });

    const url = buildWhatsAppUrl(phone, message);
    window.open(url, "_blank", "noopener,noreferrer");
  }

  async function shareWhatsAppById(id: number) {
    setError("");
    setPending(true);
    try {
      const sale = await salesApi.get(store.api, context, id);
      if (!store.isCurrent(context)) return;
      await shareWhatsApp(sale);
    } catch (failure) {
      if (store.isCurrent(context) && !isAbort(failure))
        setError(
          failure instanceof ApiError
            ? safeMessage(failure)
            : "Could not open WhatsApp sharing. Please try again.",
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
      try { await showSale(sale, size); }
      catch (failure) { if (store.isCurrent(context) && !isAbort(failure)) setError("The receipt could not be prepared. Please try again."); }
    },
    showPayment: async (
      sale: SaleDetail,
      settled: SaleDetail["settled_by"][number],
      size: ReceiptSize = "a5",
    ) => {
      setError("");
      try { await showPayment(sale, settled, size); }
      catch (failure) { if (store.isCurrent(context) && !isAbort(failure)) setError("The receipt could not be prepared. Please try again."); }
    },
    showChallan,
    showChallanById,
    shareWhatsApp,
    shareWhatsAppById,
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
