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
    <div className="space-y-4">
      {/* 1. Reference, Dates, Presets & Extras Card */}
      <section className="bg-card rounded-xl border border-border p-4 shadow-xs space-y-4">
        <div>
          <RHFField
            control={form.control}
            name="reference"
            label="Reference"
            hint="Leave blank for server numbering."
          />
        </div>

        <InvoiceExtras
          form={form}
          locked={locked}
          taxes={taxes}
          currencyCode={values.currencyCode || organization.currency || "USD"}
          kind={kind}
        />
      </section>

      {/* 2. Financial Summary Box Card */}
      <section className="bg-card rounded-xl border border-border p-4 shadow-xs space-y-3">
        <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
          Financial Summary
        </h3>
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
      </section>

      {/* 3. Settlement & Bank Details Card */}
      <section className="bg-card rounded-xl border border-border p-4 shadow-xs space-y-3">
        <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
          Terms & Settlement
        </h3>
        <RHFTextarea
          control={form.control}
          name="paymentTerms"
          label="Payment terms"
          hint="Auto-generated based on selected presets, or customized."
        />

        {kind === "invoice" && (
          <RHFBankDetails control={form.control} name="bankDetails" />
        )}
      </section>

      {/* 4. PDF Template & Letterhead Branding Card */}
      <LetterheadTemplateCard form={form} organization={organization} />
    </div>
  );
}
