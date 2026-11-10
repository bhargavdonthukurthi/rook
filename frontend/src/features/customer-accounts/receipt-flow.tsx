import { useMemo } from "react";
import { InlineAlert, useOptionalToast } from "../../design-system";
import type { AccountEntry, SaleResult } from "../../api/accounts";
import { useWorkspace } from "../../app/workspace-context";
import type { PdfDocumentSpec } from "../../document-engine/types";
import { formatMoney } from "../../domain/money";
import { methodLabel } from "./model";
import {
  PdfPreviewDialog,
  usePdfPreview,
  type PdfPreviewMeta,
} from "./pdf-preview";
import {
  cashSaleReceiptPdfSpec,
  paymentReceiptPdfSpec,
  type ReceiptSize,
} from "./receipt-pdf";
import { pdfTaxOf } from "./sales-tax";
import type { PdfOrg } from "./statement-pdf";

type Customer = { name: string; phone: string };

/**
 * The receipt for a payment, or for a cash sale (a sale with its linked payment), with the texts the preview dialog
 * shows and shares. One place for the statement's row action and for the "Print receipt" action after saving.
 */
export function receiptFor(input: {
  org: PdfOrg;
  organizationName: string;
  currency: string;
  customer: Customer;
  /** The payment, or the cash sale. */
  entry: AccountEntry;
  /** The payment linked to a cash sale. */
  linkedPayment?: AccountEntry;
  /** The statement entries, to say "part of" for a bill this payment did not clear alone. */
  entries: readonly AccountEntry[];
  size: ReceiptSize;
}): { spec: PdfDocumentSpec; meta: PdfPreviewMeta } {
  const { org, organizationName, currency, customer, entry, size } = input;
  const isSale = entry.entry_type === "SALE";
  const paid = input.linkedPayment ?? null;
  const spec = isSale
    ? cashSaleReceiptPdfSpec(org, customer, entry, paid, currency, size)
    : paymentReceiptPdfSpec(
        org,
        customer,
        entry,
        input.entries,
        currency,
        size,
      );
  return {
    spec,
    meta: {
      title: isSale
        ? paid
          ? "Cash sale receipt"
          : "Tax invoice / Sale receipt"
        : "Payment receipt",
      description: `${entry.reference_no} for ${customer.name}.`,
      filename: `receipt-${entry.reference_no || entry.id}.pdf`,
      shareText: paid
        ? `Receipt ${entry.reference_no} from ${organizationName}: ${formatMoney(paid.amount_minor, currency)} received on ${paid.entry_date}${paid.method ? ` (${methodLabel(paid.method)})` : ""}. Thank you, ${customer.name}.`
        : `Sale ${entry.reference_no} from ${organizationName}: ${formatMoney(entry.amount_minor, currency)} for ${customer.name}.`,
      phone: customer.phone,
    },
  };
}

/**
 * After a sale or payment is saved: a success toast whose "Print receipt" action opens the receipt (preview, download,
 * share). A credit sale has no receipt, so its toast has no action. Render `view` once on the page.
 */
export function useReceiptOffer() {
  const { organization } = useWorkspace();
  const toast = useOptionalToast();
  const pdf = usePdfPreview();
  const currency = organization.currency;
  const org = useMemo<PdfOrg>(
    () => ({
      id: organization.id,
      name: organization.name,
      currency,
      email: organization.email,
      phone: organization.phone,
      tax: pdfTaxOf(organization),
    }),
    [organization, currency],
  );

  function open(
    entry: AccountEntry,
    linkedPayment: AccountEntry | undefined,
    customer: Customer,
    entries: readonly AccountEntry[],
  ) {
    const { spec, meta } = receiptFor({
      org,
      organizationName: organization.name,
      currency,
      customer,
      entry,
      linkedPayment,
      entries,
      size: "a5",
    });
    return pdf.show(spec, meta);
  }

  return {
    announceSale(result: SaleResult, name: string, phone = "") {
      const { sale, payment } = result;
      toast?.notify({
        tone: "success",
        title: payment ? "Cash sale recorded." : "Sale recorded.",
        description: [sale.reference_no, name].filter(Boolean).join(" · "),
        duration: 10_000,
        action: {
          label: payment ? "Print receipt" : "Print invoice",
          onSelect: () => void open(sale, payment ?? undefined, { name, phone }, []),
        },
      });
    },
    announcePayment(
      entry: AccountEntry,
      name: string,
      phone = "",
      entries: readonly AccountEntry[] = [],
    ) {
      toast?.notify({
        tone: "success",
        title: "Payment recorded.",
        description: [entry.reference_no, name].filter(Boolean).join(" · "),
        duration: 10_000,
        action: {
          label: "Print receipt",
          onSelect: () => void open(entry, undefined, { name, phone }, entries),
        },
      });
    },
    view: (
      <>
        {pdf.error && <InlineAlert tone="error">{pdf.error}</InlineAlert>}
        {pdf.preview && (
          <PdfPreviewDialog preview={pdf.preview} onClose={pdf.close} />
        )}
      </>
    ),
  };
}
