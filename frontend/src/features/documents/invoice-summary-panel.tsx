import type { UseFormReturn } from "react-hook-form";
import { RHFField, RHFTextarea, RHFBankDetails } from "../../design-system";
import type { Organization } from "../../api/contracts";
import type { TaxRate } from "../../api/resource-schemas";
import type { MoneyBreakdown } from "../../domain/document";
import type { DocumentForm } from "./schemas";
import { DocumentDateFields, InvoiceExtras } from "./invoice-extras";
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
    <div className="document-editor-bottom">
      <section
        className="document-editor-section"
        aria-label="Financial adjustments"
      >
        <h3 className="document-editor-section-title">Tax & adjustments</h3>
        {/* Financial adjustments use the same form as the metadata above. */}
        <InvoiceExtras
          form={form}
          locked={locked}
          taxes={taxes}
          currencyCode={values.currencyCode || organization.currency || "USD"}
          kind={kind}
          includeDates={false}
        />
      </section>
      <section
        className="document-editor-section document-editor-totals"
        aria-label="Document totals"
      >
        <h3 className="document-editor-section-title">Summary</h3>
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
      </section>
      <section
        className="document-editor-section document-editor-delivery"
        aria-label="Payment and delivery"
      >
        <h3 className="document-editor-section-title">
          Payment & document settings
        </h3>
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

        <details className="document-editor-options">
          <summary>PDF appearance & bank details</summary>
          <div className="document-editor-options-body">
            <LetterheadTemplateCard form={form} organization={organization} />
            {kind === "invoice" && (
              <RHFBankDetails
                control={form.control}
                name="bankDetails"
                disabled={locked}
              />
            )}
          </div>
        </details>
      </section>
    </div>
  );
}

export function DocumentMetadata({
  form,
  locked,
  kind,
}: {
  form: UseFormReturn<DocumentForm>;
  locked: boolean;
  kind: "quote" | "invoice";
}) {
  return (
    <section
      className="document-editor-section document-editor-metadata"
      aria-label="Document details"
    >
      <h3 className="document-editor-section-title">Document details</h3>
      <div className="document-editor-reference-grid">
        <RHFField
          control={form.control}
          name="reference"
          label={kind === "invoice" ? "Invoice number" : "Quote reference"}
          inputProps={{
            disabled: locked,
            "aria-label": "Reference",
            placeholder: kind === "invoice" ? "e.g. INV-0006" : "e.g. Q-0006",
          }}
        />
        <RHFField
          control={form.control}
          name="currencyCode"
          label="Currency"
          inputProps={{
            disabled: locked,
            maxLength: 3,
            placeholder: "AED",
            autoCapitalize: "characters",
            spellCheck: false,
          }}
        />
      </div>
      <DocumentDateFields form={form} locked={locked} kind={kind} />
    </section>
  );
}
