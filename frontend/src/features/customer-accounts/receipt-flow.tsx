import { useCallback, useMemo, useRef } from "react";
import {
  InlineAlert,
  useOptionalToast,
} from "../../design-system";
import type { AccountEntry, SaleResult } from "../../api/accounts";
import { useWorkspace } from "../../app/workspace-context";
import type { PdfDocumentSpec } from "../../document-engine/types";
import { formatMoney } from "../../domain/money";
import { methodLabel } from "./model";
import { pdfOrgFromOrganization, type PdfOrg, type ReceiptSize } from "./pdf-common";
import {
  PdfPreviewDialog,
  usePdfPreview,
  type PdfPreviewMeta,
} from "./pdf-preview";
import {
  cashSaleReceiptPdfSpec,
  paymentReceiptPdfSpec,
} from "./receipt-pdf";

type Customer = {
  name: string;
  phone?: string;
  gstin?: string;
  tax_id?: string;
};

const SALE_RECEIPT_SIZES: readonly ReceiptSize[] = [
  "thermal_80mm",
  "thermal_58mm",
  "a5",
  "a4",
];

const PAYMENT_RECEIPT_SIZES: readonly ReceiptSize[] = [
  "a5",
  "thermal_80mm",
  "thermal_58mm",
  "a4",
];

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
      phone: customer.phone ?? "",
    },
  };
}

/**
 * After a sale or payment is saved: a success toast whose "Print receipt" action opens the receipt (preview, download,
 * share), or a direct `previewSale` call for the POS workflow. Render `view` once on the page.
 */
export function useReceiptOffer() {
  const { organization } = useWorkspace();
  const toast = useOptionalToast();
  const pdf = usePdfPreview();
  const currency = organization.currency;
  const org = useMemo<PdfOrg>(
    () => pdfOrgFromOrganization(organization, currency),
    [organization, currency],
  );
  const onCloseRef = useRef<(() => void) | undefined>(undefined);

  const open = useCallback(
    (
      entry: AccountEntry,
      linkedPayment: AccountEntry | undefined,
      customer: Customer,
      entries: readonly AccountEntry[],
      initialSize: ReceiptSize = "a5",
    ) => {
      const sizes =
        entry.entry_type === "SALE"
          ? SALE_RECEIPT_SIZES
          : PAYMENT_RECEIPT_SIZES;
      const showSize = (size: ReceiptSize): Promise<boolean> => {
        const { spec, meta } = receiptFor({
          org,
          organizationName: organization.name,
          currency,
          customer,
          entry,
          linkedPayment,
          entries,
          size,
        });
        return pdf.show(spec, {
          ...meta,
          size,
          sizes,
          onSizeChange: (nextSize) => {
            void showSize(nextSize);
          },
        });
      };
      return showSize(initialSize);
    },
    [org, organization.name, currency, pdf],
  );

  const rawDefaultSize = organization.meta_json?.default_receipt_size;
  const defaultSaleReceiptSize: ReceiptSize =
    rawDefaultSize === "thermal_80mm" ||
    rawDefaultSize === "thermal_58mm" ||
    rawDefaultSize === "a5" ||
    rawDefaultSize === "a4"
      ? rawDefaultSize
      : "thermal_80mm";

  const previewSale = useCallback(
    (
      result: SaleResult,
      customer: Customer,
      options?: { size?: ReceiptSize; onClose?: () => void },
    ) => {
      const size = options?.size ?? defaultSaleReceiptSize;
      onCloseRef.current = options?.onClose;
      return open(result.sale, result.payment ?? undefined, customer, [], size);
    },
    [open, defaultSaleReceiptSize],
  );

  const handleClose = useCallback(() => {
    pdf.close();
    const cb = onCloseRef.current;
    onCloseRef.current = undefined;
    cb?.();
  }, [pdf]);

  return {
    isOpen: pdf.preview !== null,
    previewSale,
    announceSale(result: SaleResult, name: string, phone = "") {
      const { sale, payment } = result;
      toast?.notify({
        tone: "success",
        title: payment ? "Cash sale recorded." : "Sale recorded.",
        description: [sale.reference_no, name].filter(Boolean).join(" · "),
        duration: 10_000,
        action: {
          label: payment ? "Print receipt" : "Print invoice",
          onSelect: () => {
            onCloseRef.current = undefined;
            void open(
              sale,
              payment ?? undefined,
              { name, phone },
              [],
              defaultSaleReceiptSize,
            );
          },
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
          onSelect: () => {
            onCloseRef.current = undefined;
            void open(entry, undefined, { name, phone }, entries, "a5");
          },
        },
      });
    },
    view: (
      <>
        {pdf.error && <InlineAlert tone="error">{pdf.error}</InlineAlert>}
        {pdf.preview && (
          <PdfPreviewDialog
            preview={pdf.preview}
            onClose={handleClose}
          />
        )}
      </>
    ),
  };
}
