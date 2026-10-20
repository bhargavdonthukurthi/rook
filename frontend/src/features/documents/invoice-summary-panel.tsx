import type { UseFormReturn } from "react-hook-form";
import {
  RHFField,
  RHFTextarea,
  RHFBankDetails,
} from "../../design-system";
import type { Organization } from "../../api/contracts";
import type { TaxRate } from "../../api/resource-schemas";
import type { MoneyBreakdown } from "../../domain/document";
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
  breakdown,
}: {
  form: UseFormReturn<DocumentForm>;
  locked: boolean;
  taxes: TaxRate[];
  organization: Organization;
  kind: "quote" | "invoice";
  breakdown?: MoneyBreakdown;
}) {
  const values = form.watch();

  const defaultBreakdown: MoneyBreakdown = {
    subtotal: 0,
    discount: 0,
    net: 0,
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
    <div className="bg-surface rounded-2xl border border-border p-5 shadow-xs space-y-4">
      {/* 1. Invoice / Document Number */}
      <div>
        <RHFField
          control={form.control}
          name="reference"
          label={kind === "invoice" ? "Invoice number" : "Quote reference"}
          inputProps={{ placeholder: "e.g. INV-0006" }}
        />
      </div>

      {/* 2. Dates, Terms Presets, Tax & Quick Extras (Matches Image 2) */}
      <InvoiceExtras
        form={form}
        locked={locked}
        taxes={taxes}
        currencyCode={values.currencyCode || organization.currency || "USD"}
        kind={kind}
      />

      {/* 3. Financial Summary Box (Matches Image 2) */}
      <div className="pt-2 border-t border-border/80">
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

      {/* 4. Payment Terms Memo */}
      <div className="pt-2 border-t border-border/80">
        <RHFTextarea
          control={form.control}
          name="paymentTerms"
          label="Payment terms"
          inputProps={{
            rows: 2,
            placeholder: "e.g. 50% advance upon PO, 50% upon delivery",
          }}
        />
      </div>

      {/* 5. PDF Template & Letterhead Card */}
      <div className="pt-2 border-t border-border/80">
        <LetterheadTemplateCard form={form} organization={organization} />
      </div>

      {/* 6. Bank & Wire Details */}
      {kind === "invoice" && (
        <div className="pt-2 border-t border-border/80">
          <RHFBankDetails
            control={form.control}
            name="bankDetails"
            disabled={locked}
          />
        </div>
      )}
    </div>
  );
}
