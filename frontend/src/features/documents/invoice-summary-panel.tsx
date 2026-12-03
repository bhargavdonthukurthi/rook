import { useId, useState } from "react";
import type { UseFormReturn } from "react-hook-form";
import {
  Input,
  RHFField,
  RHFTextarea,
  RHFBankDetails,
  RHFSelect,
  InlineAlert,
} from "../../design-system";
import type { Organization } from "../../api/contracts";
import type { TaxRate } from "../../api/resource-schemas";
import type { MoneyBreakdown } from "../../domain/document";
import { currencyExponents } from "../../domain/money";
import type { DocumentForm } from "./schemas";
import { DocumentDateFields, InvoiceExtras } from "./invoice-extras";
import { InvoiceTotalsBox } from "./invoice-totals-box";
import {
  Calendar,
  SlidersHorizontal,
  Calculator,
  CreditCard,
} from "lucide-react";

export function InvoiceSummaryPanel({
  form,
  locked,
  taxes,
  organization,
  kind,
  breakdown,
  includeMetadata = true,
}: {
  form: UseFormReturn<DocumentForm>;
  locked: boolean;
  taxes: TaxRate[];
  organization: Organization;
  kind: "quote" | "invoice";
  breakdown?: MoneyBreakdown;
  includeMetadata?: boolean;
}) {
  const values = form.watch();
  const ratesOnly =
    kind === "quote" && values.quotePricingMode === "rates_only";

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
    <div className="document-editor-sidebar-stack space-y-5">
      {/* 1. Document Details & Dates Block (Reference #, Currency, Issue/Due dates, Term presets) */}
      {includeMetadata && (
        <DocumentMetadata form={form} locked={locked} kind={kind} />
      )}

      {/* 2. Tax & Financial Adjustments */}
      {!ratesOnly && (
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
            currencyCode={values.currencyCode || organization.currency || "USD"}
            kind={kind}
            includeDates={false}
          />
        </section>
      )}

      {/* 3. Summary / Totals Breakdown Box */}
      {ratesOnly ? (
        <InlineAlert tone="info">
          Rates only. Amounts and totals are hidden in the quote and PDF.
          Quantities are for reference; final value depends on measured
          quantities. Financial adjustments are retained but not applied to a
          displayed total.
        </InlineAlert>
      ) : (
        <section
          className="document-editor-section document-editor-totals"
          aria-label="Document totals"
        >
          <div className="flex items-center gap-2">
            <Calculator className="h-4 w-4 text-brand" />
            <h3 className="document-editor-section-title">Summary</h3>
          </div>
          <div className="pt-1">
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
      )}

      {/* 4. Payment Terms & PDF / Bank Options */}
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
        <div className="pt-2">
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
          <details className="document-editor-options mt-4 pt-3 border-t border-border/60">
            <summary className="text-xs font-semibold text-muted-foreground hover:text-foreground cursor-pointer">
              Bank details
            </summary>
            <div className="document-editor-options-body space-y-4 pt-3">
              <RHFBankDetails
                control={form.control}
                name="bankDetails"
                disabled={locked}
              />
            </div>
          </details>
        )}
      </section>
    </div>
  );
}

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
  const paymentAppToggleId = useId();
  const currentCurrency = form.watch("currencyCode") || "";
  const documentTitle = form.watch("documentTitle") || "";
  const [headerFieldOpen, setHeaderFieldOpen] = useState(
    () => documentTitle.trim() !== "",
  );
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
      className="document-editor-section document-editor-metadata"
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
        <DocumentDateFields form={form} locked={locked} kind={kind} />
        {kind === "invoice" && (
          <div className="pt-2 border-t border-border space-y-2">
            <label
              htmlFor={paymentAppToggleId}
              className="flex items-center gap-2 text-sm font-medium cursor-pointer"
            >
              <Input
                id={paymentAppToggleId}
                type="checkbox"
                className="h-4 w-4 shrink-0"
                checked={isPaymentApplication}
                disabled={locked}
                onChange={(e) => {
                  const checked = e.target.checked;
                  setHeaderFieldOpen(checked);
                  form.setValue(
                    "documentTitle",
                    checked
                      ? /payment\s+application/i.test(documentTitle)
                        ? documentTitle
                        : "PAYMENT APPLICATION"
                      : "",
                    { shouldDirty: true, shouldValidate: true },
                  );
                }}
              />
              <span>Mark header as Payment Application</span>
            </label>
            {(headerFieldOpen || documentTitle.trim() !== "") && (
              <RHFField
                control={form.control}
                name="documentTitle"
                label="Invoice header text"
                hint="Overrides the template heading on the PDF (for example PAYMENT APPLICATION #1)."
                inputProps={{
                  disabled: locked,
                  placeholder: "PAYMENT APPLICATION",
                  maxLength: 80,
                }}
              />
            )}
          </div>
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
        className="document-editor-section"
        aria-label="Rates-only pricing"
      >
        <InlineAlert tone="info">
          Rates only. No fixed quote total. Quantities are for reference; final
          value depends on measured quantities. Amounts and totals are hidden in
          the quote and PDF.
        </InlineAlert>
        <RHFField
          control={form.control}
          name="taxPercent"
          label="Tax rate (%) — excluded from unit rates"
          inputProps={{ disabled: locked, inputMode: "decimal" }}
        />
      </section>
    );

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
    <div className="space-y-4">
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
          <InvoiceTotalsBox
            breakdown={activeBreakdown}
            currency={currencyCode}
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
    </div>
  );
}

export function DocumentTermsAndNotes({
  form,
  locked,
  kind,
}: {
  form: UseFormReturn<DocumentForm>;
  locked: boolean;
  kind: "quote" | "invoice";
}) {
  return (
    <div className="space-y-4">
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
          <details className="document-editor-options mt-3 pt-3 border-t border-border/60">
            <summary className="text-xs font-semibold text-muted-foreground hover:text-foreground cursor-pointer">
              Bank details
            </summary>
            <div className="document-editor-options-body space-y-4 pt-3">
              <RHFBankDetails
                control={form.control}
                name="bankDetails"
                disabled={locked}
              />
            </div>
          </details>
        )}
      </section>
    </div>
  );
}
