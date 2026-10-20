import { useState } from "react";
import type { UseFormReturn } from "react-hook-form";
import {
  Button,
  RHFField,
  RHFCheckbox,
  cn,
} from "../../design-system";
import type { TaxRate } from "../../api/resource-schemas";
import { addDays, suggestedTerms } from "./model";
import type { DocumentForm } from "./schemas";
import { X, Plus } from "lucide-react";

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
      {/* Dates and Terms */}
      <div className="space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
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
          <label className="text-xs font-semibold text-muted-foreground">
            {kind === "invoice" ? "Terms Presets" : "Validity Presets"}
          </label>
          <div className="flex flex-wrap gap-1.5">
            {(kind === "quote" ? QUOTE_VALIDITY_PRESETS : INVOICE_PAYMENT_PRESETS).map((p) => {
              const isSelected = diffDays === p.days;
              return (
                <button
                  key={p.days}
                  type="button"
                  className={cn(
                    "text-xs h-7 rounded-full px-3 transition-colors font-medium border cursor-pointer",
                    isSelected
                      ? "bg-primary text-primary-foreground border-primary shadow-xs"
                      : "bg-background text-foreground border-border hover:bg-muted",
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

      {/* Tax Section */}
      <fieldset disabled={locked} className="space-y-3 pt-2 border-t border-border/60">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
          <div className="space-y-1.5">
            <label htmlFor="tax-select-field" className="text-xs font-semibold text-muted-foreground block">
              Tax
            </label>
            <select
              id="tax-select-field"
              aria-label="Tax"
              value={isNoTax ? "0" : matchedTax ? String(matchedTax.percent) : "custom"}
              onChange={(e) => handleTaxSelect(e.target.value)}
              disabled={locked}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value="0">No tax</option>
              {taxes.map((t) => (
                <option key={t.id} value={String(t.percent)}>
                  {t.name} ({t.percent}%)
                </option>
              ))}
              <option value="custom">Custom rate…</option>
            </select>
          </div>
          <RHFField
            control={form.control}
            name="taxPercent"
            label="Tax percent"
          />
        </div>
      </fieldset>

      {/* Retention Section (Always rendered, but with quick chips and remove option) */}
      <fieldset disabled={locked} className="space-y-3 pt-2 border-t border-border/60">
        <div className="flex items-center justify-between">
          <label className="text-xs font-semibold text-muted-foreground">
            Retention
          </label>
          <div className="flex items-center gap-1">
            {[5, 10, 15].map((rate) => (
              <button
                key={rate}
                type="button"
                className={cn(
                  "text-xs h-6 rounded-full px-2.5 transition-colors font-medium border cursor-pointer",
                  Math.abs(Number(retentionPercentStr) - rate) < 0.01
                    ? "bg-primary text-primary-foreground border-primary shadow-xs"
                    : "bg-background text-foreground border-border hover:bg-muted",
                )}
                onClick={() => applyRetentionRate(rate)}
              >
                {rate}%
              </button>
            ))}
            {Number(retentionPercentStr) > 0 ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label="Remove retention"
                className="text-xs h-6 px-1.5 text-muted-foreground hover:text-foreground"
                onClick={() => removeExtra("retention")}
              >
                <X className="h-3 w-3" />
              </Button>
            ) : (
              <button
                type="button"
                className="text-xs h-6 rounded-full px-2.5 font-medium border border-border bg-background hover:bg-muted text-foreground transition-colors cursor-pointer"
                onClick={() => addExtra("retention")}
              >
                + Add retention
              </button>
            )}
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <RHFField
            control={form.control}
            name="retentionPercent"
            label="Retention percent"
            onValueChange={(val) => {
              const percent = Number(val);
              if (!Number.isFinite(percent) || val.trim() === "") return;
              if (percent > 0 && !form.getValues("retentionReleaseDate") && issueDate) {
                form.setValue(
                  "retentionReleaseDate",
                  addDays(issueDate, 365),
                  { shouldDirty: true },
                );
              }
              if (kind === "invoice" && diffDays !== null) {
                form.setValue(
                  "paymentTerms",
                  suggestedTerms(diffDays, percent),
                  { shouldDirty: true },
                );
              }
            }}
          />
          <RHFField
            control={form.control}
            name="retentionReleaseDate"
            label="Retention release date"
            inputProps={{ type: "date" }}
          />
        </div>
      </fieldset>

      {/* Discount Section */}
      <fieldset disabled={locked} className="space-y-3 pt-2 border-t border-border/60">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
          <RHFField
            control={form.control}
            name="discountValue"
            label="Discount"
          />
          <div className="pb-2">
            <RHFCheckbox
              control={form.control}
              name="discountIsPercent"
              label="Discount is a percentage"
            />
          </div>
        </div>
      </fieldset>

      {/* Shipping, Adjustment, Round Off Section */}
      <fieldset disabled={locked} className="space-y-3 pt-2 border-t border-border/60">
        <div className="flex items-center justify-between">
          <label className="text-xs font-semibold text-muted-foreground">
            Shipping & Adjustments
          </label>
          <div className="flex gap-1.5 flex-wrap">
            {!extras.has("shipping") && (
              <button
                type="button"
                className="text-xs h-6 rounded-full px-2.5 font-medium border border-border bg-background hover:bg-muted text-foreground transition-colors cursor-pointer"
                onClick={() => addExtra("shipping")}
              >
                + Add shipping
              </button>
            )}
            {!extras.has("adjustment") && (
              <button
                type="button"
                className="text-xs h-6 rounded-full px-2.5 font-medium border border-border bg-background hover:bg-muted text-foreground transition-colors cursor-pointer"
                onClick={() => addExtra("adjustment")}
              >
                + Add adjustment
              </button>
            )}
            {!extras.has("roundOff") && (
              <button
                type="button"
                className="text-xs h-6 rounded-full px-2.5 font-medium border border-border bg-background hover:bg-muted text-foreground transition-colors cursor-pointer"
                onClick={() => addExtra("roundOff")}
              >
                + Add round off
              </button>
            )}
          </div>
        </div>

        <div className="space-y-3">
          {extras.has("shipping") && (
            <div className="flex items-end gap-2">
              <div className="flex-1">
                <RHFField
                  control={form.control}
                  name="shippingCharges"
                  label="Shipping charges"
                />
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label="Remove shipping"
                className="h-9 w-9 p-0 text-muted-foreground hover:text-foreground"
                onClick={() => removeExtra("shipping")}
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
          )}

          {(extras.has("adjustment") || extras.has("roundOff")) && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {extras.has("adjustment") && (
                <div className="flex items-end gap-2">
                  <div className="flex-1">
                    <RHFField
                      control={form.control}
                      name="adjustment"
                      label="Adjustment"
                    />
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label="Remove adjustment"
                    className="h-9 w-9 p-0 text-muted-foreground hover:text-foreground"
                    onClick={() => removeExtra("adjustment")}
                  >
                    <X className="h-4 w-4" />
                  </Button>
                </div>
              )}

              {extras.has("roundOff") && (
                <div className="flex items-end gap-2">
                  <div className="flex-1">
                    <RHFField
                      control={form.control}
                      name="roundOff"
                      label="Round off"
                    />
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label="Remove round off"
                    className="h-9 w-9 p-0 text-muted-foreground hover:text-foreground"
                    onClick={() => removeExtra("roundOff")}
                  >
                    <X className="h-4 w-4" />
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>
      </fieldset>
    </div>
  );
}
