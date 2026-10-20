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
import { LetterheadTemplateCard } from "./letterhead-template-card";
import { Hash, CreditCard } from "lucide-react";

export function InvoiceSummaryPanel({
  form,
  locked,
  taxes,
  organization,
  kind,
  breakdown: _breakdown,
}: {
  form: UseFormReturn<DocumentForm>;
  locked: boolean;
  taxes: TaxRate[];
  organization: Organization;
  kind: "quote" | "invoice";
  isNew?: boolean;
  breakdown?: MoneyBreakdown;
}) {
  const values = form.watch();

  return (
    <div className="space-y-5">
      {/* 1. Document Identity / Numbering */}
      <section className="bg-surface rounded-2xl border border-border p-5 shadow-xs space-y-3">
        <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">
          <Hash className="h-3.5 w-3.5 text-brand" />
          <span>{kind === "invoice" ? "Invoice Numbering" : "Quote Reference"}</span>
        </div>
        <RHFField
          control={form.control}
          name="reference"
          label="Document Reference #"
          inputProps={{ placeholder: "e.g. INV-0001 (auto if blank)" }}
        />
      </section>

      {/* 2. Dates, Presets, Taxes & Withholding */}
      <section className="bg-surface rounded-2xl border border-border p-5 shadow-xs">
        <InvoiceExtras
          form={form}
          locked={locked}
          taxes={taxes}
          currencyCode={values.currencyCode || organization.currency || "USD"}
          kind={kind}
        />
      </section>

      {/* 3. PDF Template & Branding */}
      <section className="bg-surface rounded-2xl border border-border p-5 shadow-xs">
        <LetterheadTemplateCard form={form} organization={organization} />
      </section>

      {/* 4. Payment Terms & Bank Wire Instructions */}
      <section className="bg-surface rounded-2xl border border-border p-5 shadow-xs space-y-4">
        <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">
          <CreditCard className="h-3.5 w-3.5 text-brand" />
          <span>Settlement & Payment</span>
        </div>

        <RHFTextarea
          control={form.control}
          name="paymentTerms"
          label="Payment Terms Memo"
          inputProps={{
            rows: 2,
            placeholder:
              "e.g. 50% advance upon PO, 50% upon final delivery. Retention released after 365 days.",
          }}
        />

        {kind === "invoice" && (
          <div className="pt-2 border-t border-border/60">
            <RHFBankDetails
              control={form.control}
              name="bankDetails"
              disabled={locked}
            />
          </div>
        )}
      </section>
    </div>
  );
}
