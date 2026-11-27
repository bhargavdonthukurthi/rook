import { useCallback, useMemo, useRef, useState } from "react";
import {
  Button,
  ButtonGroup,
  InlineAlert,
  useOptionalToast,
} from "../../design-system";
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

type Customer = {
  name: string;
  phone?: string;
  gstin?: string;
  tax_id?: string;
};

const RECEIPT_SIZE_LABELS: readonly { id: ReceiptSize; label: string }[] = [
  { id: "thermal_80mm", label: "80mm Thermal" },
  { id: "a5", label: "A5" },
  { id: "a4", label: "A4" },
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
  const [salePreviewState, setSalePreviewState] = useState<{
    result: SaleResult;
    customer: Customer;
    size: ReceiptSize;
  } | null>(null);
  const onCloseRef = useRef<(() => void) | undefined>(undefined);

  const open = useCallback(
    (
      entry: AccountEntry,
      linkedPayment: AccountEntry | undefined,
      customer: Customer,
      entries: readonly AccountEntry[],
      size: ReceiptSize = "a5",
    ) => {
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
      return pdf.show(spec, meta);
    },
    [org, organization.name, currency, pdf],
  );

  const previewSale = useCallback(
    (
      result: SaleResult,
      customer: Customer,
      options?: { size?: ReceiptSize; onClose?: () => void },
    ) => {
      const size = options?.size ?? "a5";
      onCloseRef.current = options?.onClose;
      setSalePreviewState({ result, customer, size });
      return open(result.sale, result.payment ?? undefined, customer, [], size);
    },
    [open],
  );

  const changeSaleReceiptSize = useCallback(
    (nextSize: ReceiptSize) => {
      if (!salePreviewState) return;
      const next = { ...salePreviewState, size: nextSize };
      setSalePreviewState(next);
      void open(
        next.result.sale,
        next.result.payment ?? undefined,
        next.customer,
        [],
        nextSize,
      );
    },
    [salePreviewState, open],
  );

  const handleClose = useCallback(() => {
    pdf.close();
    setSalePreviewState(null);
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
            setSalePreviewState(null);
            onCloseRef.current = undefined;
            void open(sale, payment ?? undefined, { name, phone }, []);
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
            setSalePreviewState(null);
            onCloseRef.current = undefined;
            void open(entry, undefined, { name, phone }, entries);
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
            toolbar={
              salePreviewState ? (
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2">
                  <span className="text-secondary text-sm">Receipt size</span>
                  <ButtonGroup label="Receipt size">
                    {RECEIPT_SIZE_LABELS.map((item) => (
                      <Button
                        key={item.id}
                        size="xs"
                        variant="secondary"
                        aria-pressed={salePreviewState.size === item.id}
                        onClick={() => changeSaleReceiptSize(item.id)}
                      >
                        {item.label}
                      </Button>
                    ))}
                  </ButtonGroup>
                </div>
              ) : undefined
            }
          />
        )}
      </>
    ),
  };
}
