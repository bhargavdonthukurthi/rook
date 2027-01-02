import { useEffect, useState } from "react";
import type { UseFormReturn } from "react-hook-form";
import {
  Button,
  Checkbox,
  RHFField,
  RHFTextarea,
  RHFBankDetails,
  RHFSelect,
  InlineAlert,
} from "../../design-system";
import { parseBankDetails } from "./bank-details";
import type { TaxRate } from "../../api/resource-schemas";
import type { MoneyBreakdown } from "../../domain/document";
import { hasDocumentLineTaxOverrides } from "../../domain/document";
import { useOptionalWorkspaceCapabilities } from "../../app/capabilities";
import { currencyExponents, currencyScaleMismatch } from "../../domain/money";
import type { DocumentForm } from "./schemas";
import { DocumentDateFields, InvoiceExtras } from "./invoice-extras";
import { InvoiceTotalsBox } from "./invoice-totals-box";
import {
  Calendar,
  SlidersHorizontal,
  Calculator,
  CreditCard,
} from "lucide-react";

const SUPPORTED_CURRENCIES = Array.from(
  new Set([
    ...Object.keys(currencyExponents),
    ...(typeof Intl.supportedValuesOf === "function"
      ? Intl.supportedValuesOf("currency")
      : []),
  ]),
).sort();

export function DocumentMetadata({
  form,
  locked,
  kind,
}: {
  form: UseFormReturn<DocumentForm>;
  locked: boolean;
  kind: "quote" | "invoice";
}) {
  const capabilities = useOptionalWorkspaceCapabilities();
  const currentCurrency = form.watch("currencyCode") || "";
  const currencyMismatch = currencyScaleMismatch(currentCurrency);
  const currentReference = form.watch("reference") || "";
  const documentTitle = form.watch("documentTitle") || "";
  const [headerFieldOpen, setHeaderFieldOpen] = useState(
    () => documentTitle.trim() !== "",
  );
  const hasDocumentTitle = documentTitle.trim() !== "";
  const [headingOpen, setHeadingOpen] = useState(hasDocumentTitle);
  useEffect(() => { if (hasDocumentTitle) setHeadingOpen(true); }, [hasDocumentTitle]);
  const isPaymentApplication =
    /payment\s+application/i.test(documentTitle) ||
    (headerFieldOpen && documentTitle.trim() === "");
  const currencies = Array.from(
    new Set([
      ...SUPPORTED_CURRENCIES,
      ...(currentCurrency ? [currentCurrency] : []),
    ]),
  ).sort();

  return (
    <section
      id="document-details"
      tabIndex={-1}
      className="document-editor-section document-editor-metadata document-editor-jump-target"
      aria-label="Document details"
    >
      <div className="flex items-center gap-2">
        <Calendar className="h-4 w-4 text-brand" aria-hidden="true" />
        <h3 className="document-editor-section-title">Document details</h3>
      </div>

      <div className="document-editor-metadata-fields" data-kind={kind}>
        {kind === "quote" && (
          <RHFSelect
            control={form.control}
            name="quotePricingMode"
            label="Quote pricing"
            disabled={locked}
            options={[
              { value: "priced", label: "Priced quote" },
              { value: "rates_only", label: "Rates only" },
            ]}
          />
        )}
        <div className="document-editor-reference-grid">
          <RHFField
            control={form.control}
            name="reference"
            label={kind === "invoice" ? "Invoice number" : "Quote reference"}
            hint={
              currentReference.trim()
                ? undefined
                : kind === "quote"
                  ? "Leave blank to assign a reference when issued, sent, or shared."
                  : "Leave blank to assign an invoice number when issued or sent."
            }
            inputProps={{
              disabled: locked,
              "aria-label": "Reference",
              placeholder: kind === "invoice" ? "e.g. INV-0006" : "e.g. Q-0006",
            }}
          />
          <div className="document-editor-currency-field">
            <RHFSelect
              control={form.control}
              name="currencyCode"
              label="Currency"
              disabled={locked}
              options={[
                ...(!currentCurrency
                  ? [{ value: "", label: "Select currency" }]
                  : []),
                ...currencies.map((code) => ({ value: code, label: code })),
              ]}
            />
          </div>
        </div>
        {currencyMismatch && <InlineAlert tone="warning">Rook currently stores {currentCurrency.toUpperCase()} with {currencyMismatch.ledger} decimal places; its standard uses {currencyMismatch.standard}. Amounts may not match other systems. Review the currency before using this document.</InlineAlert>}
        <DocumentDateFields form={form} locked={locked} kind={kind} />
        {kind === "invoice" && (capabilities?.progressiveBilling || documentTitle.trim() !== "") && (
          <details
            className="pt-2 border-t border-border space-y-2"
            open={headingOpen}
            onToggle={(event) => setHeadingOpen(event.currentTarget.open)}
          >
            <summary className="text-xs font-medium text-secondary cursor-pointer">
              Document heading
              {documentTitle.trim() ? ` · ${documentTitle.trim()}` : ""}
            </summary>
            <div className="space-y-2 pt-1">
              <Checkbox
                checked={isPaymentApplication}
                disabled={locked}
                label="Use Payment Application heading"
                onCheckedChange={(checked) => {
                  const isChecked = checked === true;
                  setHeaderFieldOpen(isChecked);
                  form.setValue(
                    "documentTitle",
                    isChecked
                      ? /payment\s+application/i.test(documentTitle)
                        ? documentTitle
                        : "PAYMENT APPLICATION"
                      : "",
                    { shouldDirty: true, shouldValidate: true },
                  );
                }}
              />
              <p className="text-xs text-secondary">
                Changes the printed PDF title only; it does not change the billing workflow.
              </p>
              {(headerFieldOpen || documentTitle.trim() !== "") && (
                <RHFField
                  control={form.control}
                  name="documentTitle"
                  label="Printed heading text"
                  hint="Overrides the template heading on the PDF (for example PAYMENT APPLICATION #1)."
                  inputProps={{
                    disabled: locked,
                    placeholder: "PAYMENT APPLICATION",
                    maxLength: 80,
                  }}
                />
              )}
            </div>
          </details>
        )}
      </div>
    </section>
  );
}

export function DocumentFinancials({
  form,
  locked,
  taxes,
  currencyCode,
  kind,
  breakdown,
}: {
  form: UseFormReturn<DocumentForm>;
  locked: boolean;
  taxes: TaxRate[];
  currencyCode: string;
  kind: "quote" | "invoice";
  breakdown?: MoneyBreakdown;
}) {
  const values = form.watch();
  if (kind === "quote" && values.quotePricingMode === "rates_only")
    return (
      <section
        id="document-financials"
        tabIndex={-1}
        className="document-editor-section document-editor-jump-target"
        aria-label="Rates-only pricing"
      >
        <InlineAlert tone="warning">
          Rates-only quote: there is no fixed quotation total. Quantities are
          indicative and unit rates remain visible. When creating a project
          after approval, select a billing type and provide at least one trade
          rate; review the resulting budget before relying on it.
        </InlineAlert>
        {values.postTaxAdjustments.length > 0 && <InlineAlert tone="warning" action={<Button type="button" variant="secondary" size="sm" onClick={() => form.setValue("quotePricingMode", "priced", { shouldDirty: true, shouldValidate: true })}>Review adjustments</Button>}>Post-tax adjustments cannot be used on a rates-only quotation. Switch to priced to review or remove them; the entries will remain available.</InlineAlert>}
        <RHFField
          control={form.control}
          name="taxPercent"
          label="Tax rate (%) — excluded from unit rates"
          inputProps={{ disabled: locked, inputMode: "decimal" }}
        />
      </section>
    );

  return (
    <div id="document-financials" tabIndex={-1} className="document-editor-financial-grid document-editor-jump-target">
      {/* Tax & Financial Adjustments */}
      <section
        className="document-editor-section"
        aria-label="Financial adjustments"
      >
        <div className="flex items-center gap-2">
          <SlidersHorizontal className="h-4 w-4 text-brand" />
          <h3 className="document-editor-section-title">Tax & adjustments</h3>
        </div>
        <InvoiceExtras
          form={form}
          locked={locked}
          taxes={taxes}
          currencyCode={currencyCode}
          kind={kind}
          includeDates={false}
        />
      </section>

      {/* Summary / Totals Breakdown Box */}
      <section
        className="document-editor-section document-editor-totals"
        aria-label="Document totals"
      >
        <div className="flex items-center gap-2">
          <Calculator className="h-4 w-4 text-brand" />
          <h3 className="document-editor-section-title">Summary</h3>
        </div>
        <div className="pt-1">
          {breakdown ? <InvoiceTotalsBox
            kind={kind}
            breakdown={breakdown}
            currency={currencyCode}
            discountValue={Number(values.discountValue) || 0}
            discountIsPercent={values.discountIsPercent}
            taxPercent={hasDocumentLineTaxOverrides(values) ? 0 : Number(values.taxPercent) || 0}
            shippingCharges={Number(values.shippingCharges) || 0}
            adjustment={Number(values.adjustment) || 0}
            roundOff={Number(values.roundOff) || 0}
            retentionPercent={Number(values.retentionPercent) || 0}
          /> : <p className="field-hint">Complete the amounts above to see the total.</p>}
        </div>
      </section>
    </div>
  );
}

export function DocumentTermsAndNotes({
  form,
  locked,
  kind,
  sharedBankDetails = "",
}: {
  form: UseFormReturn<DocumentForm>;
  locked: boolean;
  kind: "quote" | "invoice";
  sharedBankDetails?: string;
}) {
  const bankDetails = form.watch("bankDetails") || "";
  const hasShared = Boolean(sharedBankDetails.trim());
  const isOverridden = Boolean(bankDetails.trim());
  const [editingOverride, setEditingOverride] = useState(isOverridden);
  const [bankOpen, setBankOpen] = useState(isOverridden);
  useEffect(() => { if (isOverridden) setBankOpen(true); }, [isOverridden]);
  const sharedFields = hasShared ? parseBankDetails(sharedBankDetails) : [];

  return (
    <div id="document-terms" tabIndex={-1} className="space-y-4 document-editor-jump-target">
      {/* Customer Notes */}
      <section
        className="document-editor-section document-editor-notes"
        aria-label="Customer notes"
      >
        <RHFTextarea
          control={form.control}
          name="notes"
          label="Notes"
          hint="Customer notes, instructions, and wire reference details"
          inputProps={{
            rows: 3,
            placeholder:
              "Thank you for your business. Please include the invoice number in your payment reference.",
          }}
        />
      </section>

      {/* Commercial & Payment Terms */}
      <section
        className="document-editor-section document-editor-delivery"
        aria-label="Payment and delivery"
      >
        <div className="flex items-center gap-2">
          <CreditCard className="h-4 w-4 text-brand" />
          <h3 className="document-editor-section-title">
            {kind === "quote" ? "Commercial & payment terms" : "Payment terms"}
          </h3>
        </div>
        <div className="pt-1">
          <RHFTextarea
            control={form.control}
            name="paymentTerms"
            label="Payment terms"
            inputProps={{
              rows: 2,
              placeholder:
                kind === "quote"
                  ? "e.g. 50% advance upon PO, 50% upon delivery"
                  : "e.g. Due within 15 days of invoice date",
            }}
          />
        </div>

        {kind === "invoice" && (
          <details
            className="document-editor-options mt-3 pt-3 border-t border-border/60"
            open={bankOpen}
            onToggle={(event) => setBankOpen(event.currentTarget.open)}
          >
            <summary className="text-xs font-semibold text-muted-foreground hover:text-foreground cursor-pointer">
              Bank details{" "}
              {!isOverridden && hasShared ? "(Inherited from Organization Settings)" : ""}
            </summary>
            <div className="document-editor-options-body space-y-3 pt-3">
              {!isOverridden && !editingOverride && hasShared ? (
                <div className="space-y-2">
                  <p className="text-xs text-muted-foreground">
                    Using shared Organization Settings bank details automatically.
                  </p>
                  <div className="border border-border bg-surface-subtle p-3 space-y-1 text-xs">
                    {sharedFields.map((f, idx) => (
                      <div key={idx} className="flex justify-between gap-3">
                        <span className="text-muted-foreground">{f.label}</span>
                        <span className="font-mono text-foreground">{f.value}</span>
                      </div>
                    ))}
                  </div>
                  {!locked && (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        form.setValue("bankDetails", sharedBankDetails, {
                          shouldDirty: true,
                        });
                        setEditingOverride(true);
                      }}
                    >
                      Override for this invoice
                    </Button>
                  )}
                </div>
              ) : (
                <div className="space-y-2">
                  {hasShared && !locked && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs text-muted-foreground">
                        Custom bank details for this invoice
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          form.setValue("bankDetails", "", {
                            shouldDirty: true,
                          });
                          setEditingOverride(false);
                        }}
                      >
                        Reset to shared bank details
                      </Button>
                    </div>
                  )}
                  <RHFBankDetails
                    key={isOverridden ? "override" : "empty"}
                    control={form.control}
                    name="bankDetails"
                    disabled={locked}
                  />
                </div>
              )}
            </div>
          </details>
        )}
      </section>
    </div>
  );
}
