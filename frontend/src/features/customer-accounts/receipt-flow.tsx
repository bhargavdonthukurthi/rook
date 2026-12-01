import { useCallback, useMemo, useRef } from "react";
import { InlineAlert, useOptionalToast } from "../../design-system";
import type { AccountEntry, SaleResult } from "../../api/accounts";
import { useDocumentTemplates } from "../../api/document-templates";
import { useWorkspace } from "../../app/workspace-context";
import type { PdfDocumentSpec } from "../../document-engine/types";
import { formatMoney } from "../../domain/money";
import type { TemplateLayoutSchema } from "../documents/templates/types/template-schema";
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
import { activeReceiptTemplateSchema } from "./receipt-template";

type Customer = {
  name: string;
  phone?: string;
  gstin?: string;
  tax_id?: string;
};

/**
 * The A4 receipt for a payment, or for any non-void sale (cash, partial, or credit), rendered via the
 * organization's active default `"receipt"` template.
 */
export function receiptFor(input: {
  org: PdfOrg;
  organizationName: string;
  currency: string;
  customer: Customer;
  /** The payment or sale entry. */
  entry: AccountEntry;
  /** The payment linked to a counter sale, if any. */
  linkedPayment?: AccountEntry;
  /** The statement entries, to say "part of" for a bill this payment did not clear alone. */
  entries: readonly AccountEntry[];
  size?: ReceiptSize;
  templateSchema?: TemplateLayoutSchema | null;
}): { spec: PdfDocumentSpec; meta: PdfPreviewMeta } {
  const { org, organizationName, currency, customer, entry } = input;
  const size: ReceiptSize = input.size ?? "a4";
  const isSale = entry.entry_type === "SALE";
  const paid = input.linkedPayment ?? null;
  const paidTotalMinor = paid ? paid.amount_minor : (entry.settled_minor ?? 0);
  const spec = isSale
    ? cashSaleReceiptPdfSpec(org, customer, entry, paid, currency, size, {
        templateSchema: input.templateSchema,
      })
    : paymentReceiptPdfSpec(
        org,
        customer,
        entry,
        input.entries,
        currency,
        size,
        { templateSchema: input.templateSchema },
      );
  return {
    spec,
    meta: {
      title: isSale
        ? paidTotalMinor > 0
          ? "Sales receipt"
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
 * After a sale or payment is saved: a success toast whose action opens the standard A4 receipt (preview, download,
 * share), or a direct `previewSale` call for the POS workflow. Render `view` once on the page.
 */
export function useReceiptOffer() {
  const { organization } = useWorkspace();
  const { library } = useDocumentTemplates();
  const toast = useOptionalToast();
  const pdf = usePdfPreview();
  const currency = organization.currency;
  const org = useMemo<PdfOrg>(
    () => pdfOrgFromOrganization(organization, currency),
    [organization, currency],
  );
  const onCloseRef = useRef<(() => void) | undefined>(undefined);

  const open = useCallback(
    function showReceipt(
      entry: AccountEntry,
      linkedPayment: AccountEntry | undefined,
      customer: Customer,
      entries: readonly AccountEntry[],
      size: ReceiptSize = "a4",
    ) {
      const templateSchema = activeReceiptTemplateSchema(
        library,
        entry.entry_type === "SALE" ? "sale" : "payment",
      );
      const { spec, meta } = receiptFor({
        org,
        organizationName: organization.name,
        currency,
        customer,
        entry,
        linkedPayment,
        entries,
        size,
        templateSchema,
      });
      return pdf.show(spec, {
        ...meta,
        size,
        sizes: ["a4", "thermal_80mm", "thermal_58mm"],
        onSizeChange: (nextSize) => {
          void showReceipt(entry, linkedPayment, customer, entries, nextSize);
        },
      });
    },
    [library, org, organization.name, currency, pdf],
  );

  const previewSale = useCallback(
    (
      result: SaleResult,
      customer: Customer,
      options?: { size?: ReceiptSize; onClose?: () => void },
    ) => {
      onCloseRef.current = options?.onClose;
      return open(
        result.sale,
        result.payment ?? undefined,
        customer,
        [],
        options?.size ?? "a4",
      );
    },
    [open],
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
          label: "Print receipt",
          onSelect: () => {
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
          <PdfPreviewDialog preview={pdf.preview} onClose={handleClose} />
        )}
      </>
    ),
  };
}
