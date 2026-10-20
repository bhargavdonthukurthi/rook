import type { UseFormReturn } from "react-hook-form";
import {
  RHFField,
  RHFTextarea,
  RHFBankDetails,
} from "../../design-system";
import type { Organization } from "../../api/contracts";
import type { TaxRate } from "../../api/resource-schemas";
import type { DocumentBreakdown } from "../../domain/document";
import type { DocumentForm } from "./schemas";
import { InvoiceExtras } from "./invoice-extras";
import { InvoiceTotalsBox } from "./invoice-totals-box";
import { LetterheadTemplateCard } from "./letterhead-template-card";

export function InvoiceSummaryPanel({
  form,
  locked,
  taxes,
  organization,
  kind,
  isNew,
  breakdown,
}: {
  form: UseFormReturn<DocumentForm>;
  locked: boolean;
  taxes: TaxRate[];
  organization: Organization;
  kind: "quote" | "invoice";
  isNew: boolean;
  breakdown?: DocumentBreakdown;
}) {
  const values = form.watch();

  const defaultBreakdown: DocumentBreakdown = {
    subtotal: 0,
    discount: 0,
    tax: 0,
    shipping: 0,
    adjustment: 0,
    roundOff: 0,
    total: 0,
    retention: 0,
    balance: 0,
  };

  const activeBreakdown = breakdown ?? defaultBreakdown;

  return (
    <div className="bg-card rounded-xl border border-border p-5 shadow-sm space-y-5">
      {/* Invoice Reference / Number */}
      <div>
        <RHFField
          control={form.control}
          name="reference"
          label="Reference"
          hint="Leave blank for server numbering."
        />
      </div>

      {/* Dates, Presets, Tax and Extras */}
      <InvoiceExtras
        form={form}
        locked={locked}
        taxes={taxes}
        currencyCode={values.currencyCode || organization.currency || "USD"}
        kind={kind}
      />

      {/* Live Financial Totals Box */}
      <div className="pt-2 border-t border-border/60">
        <label className="text-xs font-semibold text-muted-foreground block mb-2">
          Financial Summary
        </label>
        <InvoiceTotalsBox
          breakdown={activeBreakdown}
          currency={values.currencyCode || organization.currency || "USD"}
          discountValue={Number(values.discountValue) || 0}
          discountIsPercent={values.discountIsPercent}
          taxPercent={Number(values.taxPercent) || 0}
          shippingCharges={Number(values.shippingCharges) || 0}
          adjustment={Number(values.adjustment) || 0}
          roundOff={Number(values.roundOff) || 0}
          retentionPercent={Number(values.retentionPercent) || 0}
        />
      </div>

      {/* Payment Terms and Bank Details */}
      <div className="pt-2 border-t border-border/60 space-y-3">
        <RHFTextarea
          control={form.control}
          name="paymentTerms"
          label="Payment terms"
          hint="Auto-generated based on selected presets, or customized."
        />

        {kind === "invoice" && (
          <RHFBankDetails control={form.control} name="bankDetails" />
        )}
      </div>

      {/* PDF Template & Letterhead Branding */}
      <div className="pt-2 border-t border-border/60">
        <LetterheadTemplateCard form={form} organization={organization} />
      </div>
    </div>
  );
}
