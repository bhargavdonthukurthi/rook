import { useState } from "react";
import type { UseFormReturn } from "react-hook-form";
import {
  RHFField,
  cn,
} from "../../design-system";
import type { TaxRate } from "../../api/resource-schemas";
import { addDays, suggestedTerms } from "./model";
import type { DocumentForm } from "./schemas";
import { X, Calendar, Percent, Shield, DollarSign } from "lucide-react";

export const INVOICE_PAYMENT_PRESETS = [
  { label: "Due on receipt", days: 0 },
  { label: "Net 7", days: 7 },
  { label: "Net 15", days: 15 },
  { label: "Net 30", days: 30 },
  { label: "Net 45", days: 45 },
  { label: "Net 60", days: 60 },
] as const;

export const QUOTE_VALIDITY_PRESETS = [
  { label: "7 days", days: 7 },
  { label: "15 days", days: 15 },
  { label: "30 days", days: 30 },
  { label: "60 days", days: 60 },
] as const;

type ExtraKey = "retention" | "discount" | "shipping" | "adjustment" | "roundOff";

export function InvoiceExtras({
  form,
  locked,
  taxes,
  currencyCode: _currencyCode,
  kind,
}: {
  form: UseFormReturn<DocumentForm>;
  locked: boolean;
  taxes: TaxRate[];
  currencyCode: string;
  kind: "quote" | "invoice";
}) {
  const issueDate = form.watch("issueDate");
  const dueDate = form.watch("dueDate");
  const retentionPercentStr = form.watch("retentionPercent");
  const currentTaxStr = form.watch("taxPercent");
  const discountIsPercent = form.watch("discountIsPercent");

  const diffDays =
    dueDate && issueDate && Number.isFinite(Date.parse(dueDate)) && Number.isFinite(Date.parse(issueDate))
      ? Math.round((Date.parse(dueDate) - Date.parse(issueDate)) / 86400000)
      : null;

  const matchedTax = taxes.find(
    (t) => Math.abs(t.percent - Number(currentTaxStr)) < 0.001,
  );
  const isNoTax = Number(currentTaxStr) === 0;

  const [extras, setExtras] = useState<Set<ExtraKey>>(() => {
    const s = new Set<ExtraKey>();
    if (Number(form.getValues("retentionPercent")) > 0) s.add("retention");
    if (Number(form.getValues("discountValue")) > 0) s.add("discount");
    if (Number(form.getValues("shippingCharges")) > 0) s.add("shipping");
    if (Number(form.getValues("adjustment")) !== 0) s.add("adjustment");
    if (Number(form.getValues("roundOff")) !== 0) s.add("roundOff");
    return s;
  });

  function applyPreset(days: number) {
    if (!Number.isFinite(Date.parse(issueDate))) return;
    const nextDue = addDays(issueDate, days);
    form.setValue("dueDate", nextDue, { shouldDirty: true });
    if (kind === "invoice") {
      const terms = suggestedTerms(days, Number(retentionPercentStr) || 0);
      form.setValue("paymentTerms", terms, { shouldDirty: true });
    }
  }

  function handleTaxSelect(val: string) {
    if (val === "0") {
      form.setValue("taxPercent", "0", { shouldDirty: true });
    } else if (val !== "custom") {
      form.setValue("taxPercent", val, { shouldDirty: true });
    }
  }

  function addExtra(key: ExtraKey) {
    setExtras((prev) => new Set(prev).add(key));
    if (key === "retention") {
      const current = Number(form.getValues("retentionPercent"));
      const next = current > 0 ? current : 5;
      form.setValue("retentionPercent", String(next), { shouldDirty: true });
      if (!form.getValues("retentionReleaseDate") && issueDate) {
        form.setValue("retentionReleaseDate", addDays(issueDate, 365), {
          shouldDirty: true,
        });
      }
      if (diffDays !== null) {
        form.setValue("paymentTerms", suggestedTerms(diffDays, next), {
          shouldDirty: true,
        });
      }
    }
  }

  function removeExtra(key: ExtraKey) {
    setExtras((prev) => {
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
    switch (key) {
      case "retention":
        form.setValue("retentionPercent", "0", { shouldDirty: true });
        form.setValue("retentionReleaseDate", "", { shouldDirty: true });
        if (diffDays !== null) {
          form.setValue("paymentTerms", suggestedTerms(diffDays, 0), {
            shouldDirty: true,
          });
        }
        break;
      case "discount":
        form.setValue("discountValue", "0", { shouldDirty: true });
        break;
      case "shipping":
        form.setValue("shippingCharges", "0", { shouldDirty: true });
        break;
      case "adjustment":
        form.setValue("adjustment", "0", { shouldDirty: true });
        break;
      case "roundOff":
        form.setValue("roundOff", "0", { shouldDirty: true });
        break;
    }
  }

  function applyRetentionRate(rate: number) {
    setExtras((prev) => new Set(prev).add("retention"));
    form.setValue("retentionPercent", String(rate), { shouldDirty: true });
    if (!form.getValues("retentionReleaseDate") && issueDate) {
      form.setValue("retentionReleaseDate", addDays(issueDate, 365), {
        shouldDirty: true,
      });
    }
    if (diffDays !== null) {
      form.setValue("paymentTerms", suggestedTerms(diffDays, rate), {
        shouldDirty: true,
      });
    }
  }

  return (
    <div className="space-y-4">
      {/* 1. Dates & Payment Term Presets */}
      <div className="space-y-3">
        <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">
          <Calendar className="h-3.5 w-3.5 text-brand" />
          <span>Dates & Validity</span>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <RHFField
            control={form.control}
            name="issueDate"
            label="Issue date"
            inputProps={{ type: "date" }}
            onValueChange={(val) => {
              if (diffDays !== null && Number.isFinite(Date.parse(val))) {
                form.setValue("dueDate", addDays(val, diffDays), {
                  shouldDirty: true,
                });
              }
            }}
          />
          <RHFField
            control={form.control}
            name="dueDate"
            label={kind === "invoice" ? "Due date" : "Valid until"}
            inputProps={{ type: "date" }}
          />
        </div>

        {/* Payment Presets Chips */}
        <div className="space-y-1.5">
          <span className="text-[11px] font-medium text-muted-foreground">
            {kind === "invoice" ? "Quick Term Presets" : "Validity Presets"}
          </span>
          <div className="flex flex-wrap gap-1">
            {(kind === "quote" ? QUOTE_VALIDITY_PRESETS : INVOICE_PAYMENT_PRESETS).map((p) => {
              const isSelected = diffDays === p.days;
              return (
                <button
                  key={p.days}
                  type="button"
                  className={cn(
                    "text-[11px] h-6 rounded-md px-2 transition-all font-medium border cursor-pointer select-none",
                    isSelected
                      ? "bg-brand text-on-brand border-brand shadow-xs"
                      : "bg-surface text-secondary border-border/80 hover:bg-surface-subtle hover:text-foreground",
                  )}
                  onClick={() => applyPreset(p.days)}
                >
                  {p.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* 2. Tax Settings */}
      <fieldset disabled={locked} className="space-y-2.5 pt-3 border-t border-border/60">
        <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">
          <Percent className="h-3.5 w-3.5 text-brand" />
          <span>Tax & VAT</span>
        </div>

        <div className="grid grid-cols-2 gap-2.5 items-end">
          <div className="space-y-1">
            <label htmlFor="tax-select-field" className="text-xs font-medium text-foreground block">
              Tax rate
            </label>
            <select
              id="tax-select-field"
              aria-label="Tax rate preset"
              value={isNoTax ? "0" : matchedTax ? String(matchedTax.percent) : "custom"}
              onChange={(e) => handleTaxSelect(e.target.value)}
              disabled={locked}
              className="w-full text-xs h-9 px-2.5 rounded-lg border border-border bg-surface text-foreground focus:ring-1 focus:ring-brand"
            >
              <option value="0">No tax (0%)</option>
              {taxes.map((t) => (
                <option key={t.id} value={String(t.percent)}>
                  {t.name} ({t.percent}%)
                </option>
              ))}
              {!isNoTax && !matchedTax && <option value="custom">Custom rate</option>}
            </select>
          </div>

          <RHFField
            control={form.control}
            name="taxPercent"
            label="Percent %"
            inputProps={{ type: "number", step: "any" }}
          />
        </div>
      </fieldset>

      {/* 3. Subcontracting Retention */}
      <fieldset disabled={locked} className="space-y-2.5 pt-3 border-t border-border/60">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">
            <Shield className="h-3.5 w-3.5 text-brand" />
            <span>Retention Withholding</span>
          </div>
          {!extras.has("retention") && (
            <button
              type="button"
              className="text-[11px] h-6 rounded-md px-2 font-medium border border-border bg-surface hover:bg-surface-subtle text-secondary transition-colors cursor-pointer"
              onClick={() => addExtra("retention")}
            >
              + Enable retention
            </button>
          )}
          {extras.has("retention") && (
            <button
              type="button"
              aria-label="Remove retention"
              className="text-muted-foreground hover:text-destructive text-xs"
              onClick={() => removeExtra("retention")}
            >
              Remove
            </button>
          )}
        </div>

        {extras.has("retention") && (
          <div className="space-y-2 bg-surface-subtle/50 rounded-xl p-3 border border-border/70">
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] text-muted-foreground">Presets:</span>
              {[5, 10, 15].map((rate) => (
                <button
                  key={rate}
                  type="button"
                  className={cn(
                    "text-[11px] h-6 px-2 rounded font-medium border cursor-pointer",
                    Number(retentionPercentStr) === rate
                      ? "bg-amber-600 text-white border-amber-600"
                      : "bg-surface border-border text-foreground hover:bg-surface-subtle",
                  )}
                  onClick={() => applyRetentionRate(rate)}
                >
                  {rate}%
                </button>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <RHFField
                control={form.control}
                name="retentionPercent"
                label="Withheld %"
                inputProps={{ type: "number", step: "any" }}
              />
              <RHFField
                control={form.control}
                name="retentionReleaseDate"
                label="Release date"
                inputProps={{ type: "date" }}
              />
            </div>
          </div>
        )}
      </fieldset>

      {/* 4. Discount & Adjustments */}
      <fieldset disabled={locked} className="space-y-2.5 pt-3 border-t border-border/60">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">
            <DollarSign className="h-3.5 w-3.5 text-brand" />
            <span>Discount & Extras</span>
          </div>

          <div className="flex items-center gap-1">
            {!extras.has("discount") && (
              <button
                type="button"
                className="text-[11px] h-5 rounded px-1.5 font-medium border border-border bg-surface hover:bg-surface-subtle text-secondary"
                onClick={() => addExtra("discount")}
              >
                + Discount
              </button>
            )}
            {!extras.has("shipping") && (
              <button
                type="button"
                className="text-[11px] h-5 rounded px-1.5 font-medium border border-border bg-surface hover:bg-surface-subtle text-secondary"
                onClick={() => addExtra("shipping")}
              >
                + Shipping
              </button>
            )}
            {!extras.has("adjustment") && (
              <button
                type="button"
                className="text-[11px] h-5 rounded px-1.5 font-medium border border-border bg-surface hover:bg-surface-subtle text-secondary"
                onClick={() => addExtra("adjustment")}
              >
                + Adjust
              </button>
            )}
          </div>
        </div>

        {/* Discount Row */}
        {extras.has("discount") && (
          <div className="flex items-end gap-2 bg-surface-subtle/50 p-2.5 rounded-xl border border-border/60">
            <div className="flex-1">
              <RHFField
                control={form.control}
                name="discountValue"
                label="Discount amount / rate"
                inputProps={{ type: "number", step: "any" }}
              />
            </div>
            {/* Segmented % vs Flat Pill */}
            <div className="pb-0.5">
              <div className="inline-flex rounded-lg border border-border bg-surface p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => form.setValue("discountIsPercent", true, { shouldDirty: true })}
                  className={cn(
                    "px-2 py-1 rounded text-xs font-semibold cursor-pointer",
                    discountIsPercent ? "bg-brand text-on-brand" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  %
                </button>
                <button
                  type="button"
                  onClick={() => form.setValue("discountIsPercent", false, { shouldDirty: true })}
                  className={cn(
                    "px-2 py-1 rounded text-xs font-semibold cursor-pointer",
                    !discountIsPercent ? "bg-brand text-on-brand" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  Flat
                </button>
              </div>
            </div>
            <button
              type="button"
              aria-label="Remove discount"
              className="h-8 w-8 flex items-center justify-center rounded text-muted-foreground hover:text-destructive"
              onClick={() => removeExtra("discount")}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* Shipping Row */}
        {extras.has("shipping") && (
          <div className="flex items-end gap-2 bg-surface-subtle/50 p-2.5 rounded-xl border border-border/60">
            <div className="flex-1">
              <RHFField
                control={form.control}
                name="shippingCharges"
                label="Shipping charges"
                inputProps={{ type: "number", step: "any" }}
              />
            </div>
            <button
              type="button"
              aria-label="Remove shipping"
              className="h-8 w-8 flex items-center justify-center rounded text-muted-foreground hover:text-destructive"
              onClick={() => removeExtra("shipping")}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* Adjustment Row */}
        {extras.has("adjustment") && (
          <div className="flex items-end gap-2 bg-surface-subtle/50 p-2.5 rounded-xl border border-border/60">
            <div className="flex-1">
              <RHFField
                control={form.control}
                name="adjustment"
                label="Adjustment (+ / -)"
                inputProps={{ type: "number", step: "any" }}
              />
            </div>
            <button
              type="button"
              aria-label="Remove adjustment"
              className="h-8 w-8 flex items-center justify-center rounded text-muted-foreground hover:text-destructive"
              onClick={() => removeExtra("adjustment")}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
      </fieldset>
    </div>
  );
}
