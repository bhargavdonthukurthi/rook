import { useState } from "react";
import type { UseFormReturn } from "react-hook-form";
import {
  Button,
  RHFField,
  RHFSelect,
} from "../../design-system";
import type { TaxRate } from "../../api/resource-schemas";
import { addDays, suggestedTerms } from "./model";
import type { DocumentForm } from "./schemas";
import { X } from "lucide-react";

export const PAYMENT_PRESETS = [
  { label: "Due on receipt", days: 0 },
  { label: "Net 7", days: 7 },
  { label: "Net 15", days: 15 },
  { label: "Net 30", days: 30 },
  { label: "Net 45", days: 45 },
  { label: "Net 60", days: 60 },
] as const;

type ExtraKey = "retention" | "discount" | "shipping" | "adjustment" | "roundOff";

export function InvoiceExtras({
  form,
  locked,
  taxes,
  currencyCode,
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

  // Track optional extras (retention, discount, shipping, adjustment, roundOff)
  const [extras, setExtras] = useState<Set<ExtraKey>>(() => {
    const s = new Set<ExtraKey>();
    if (Number(form.getValues("retentionPercent")) > 0) s.add("retention");
    if (Number(form.getValues("discountValue")) > 0) s.add("discount");
    if (Number(form.getValues("shippingCharges")) > 0) s.add("shipping");
    if (Number(form.getValues("adjustment")) !== 0) s.add("adjustment");
    if (Number(form.getValues("roundOff")) !== 0) s.add("roundOff");
    return s;
  });

  // Tax selection logic
  const matchedTax = taxes.find(
    (t) => Math.abs(t.percent - Number(currentTaxStr)) < 0.001,
  );
  const isNoTax = Number(currentTaxStr) === 0;
  const [customTaxMode, setCustomTaxMode] = useState(
    !isNoTax && !matchedTax && Number(currentTaxStr) > 0,
  );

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
    if (val === "custom") {
      setCustomTaxMode(true);
    } else if (val === "0") {
      setCustomTaxMode(false);
      form.setValue("taxPercent", "0", { shouldDirty: true });
    } else {
      setCustomTaxMode(false);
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
            Payment Terms Presets
          </label>
          <div className="flex flex-wrap gap-1.5">
            {PAYMENT_PRESETS.map((p) => {
              const isSelected = diffDays === p.days;
              return (
                <Button
                  key={p.days}
                  type="button"
                  variant={isSelected ? "default" : "outline"}
                  size="sm"
                  className={`text-xs h-7 rounded-full px-2.5 ${
                    isSelected ? "bg-primary text-primary-foreground font-semibold" : ""
                  }`}
                  onClick={() => applyPreset(p.days)}
                >
                  {p.label}
                </Button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Tax Section */}
      <fieldset disabled={locked} className="space-y-3 pt-2 border-t border-border/60">
        <label className="text-xs font-semibold text-muted-foreground block">
          Tax
        </label>
        <div className="flex flex-col gap-2">
          <select
            aria-label="Tax"
            value={
              customTaxMode
                ? "custom"
                : isNoTax
                  ? "0"
                  : matchedTax
                    ? String(matchedTax.percent)
                    : "custom"
            }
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

          {customTaxMode && (
            <RHFField
              control={form.control}
              name="taxPercent"
              label="Custom Tax %"
              placeholder="e.g. 15"
            />
          )}
        </div>
      </fieldset>

      {/* Optional Extras (Retention, Discount, Shipping, Adjustment, Round Off) */}
      <fieldset disabled={locked} className="space-y-3 pt-2 border-t border-border/60">
        <div className="space-y-3">
          {/* Active Retention */}
          {extras.has("retention") && (
            <div className="bg-muted/30 rounded-lg border border-border p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                  Retention
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label="Remove retention"
                  className="h-6 w-6 p-0 text-muted-foreground hover:text-foreground"
                  onClick={() => removeExtra("retention")}
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {[5, 10, 15].map((rate) => {
                  const isSelected =
                    Math.abs(Number(retentionPercentStr) - rate) < 0.01;
                  return (
                    <Button
                      key={rate}
                      type="button"
                      variant={isSelected ? "default" : "outline"}
                      size="sm"
                      className="text-xs h-6 rounded-full px-2"
                      onClick={() => {
                        form.setValue("retentionPercent", String(rate), {
                          shouldDirty: true,
                        });
                        if (diffDays !== null) {
                          form.setValue(
                            "paymentTerms",
                            suggestedTerms(diffDays, rate),
                            { shouldDirty: true },
                          );
                        }
                      }}
                    >
                      {rate}%
                    </Button>
                  );
                })}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                <RHFField
                  control={form.control}
                  name="retentionPercent"
                  label="Retention percent"
                  onValueChange={(val) => {
                    const r = Number(val);
                    if (Number.isFinite(r) && diffDays !== null) {
                      form.setValue(
                        "paymentTerms",
                        suggestedTerms(diffDays, r),
                        { shouldDirty: true },
                      );
                    }
                  }}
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

          {/* Active Discount */}
          {extras.has("discount") && (
            <div className="bg-muted/30 rounded-lg border border-border p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                  Discount
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label="Remove discount"
                  className="h-6 w-6 p-0 text-muted-foreground hover:text-foreground"
                  onClick={() => removeExtra("discount")}
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-2">
                  <RHFField
                    control={form.control}
                    name="discountValue"
                    label="Discount"
                  />
                </div>
                <div>
                  <RHFSelect
                    control={form.control}
                    name="discountIsPercent"
                    label="Type"
                    options={[
                      { value: "true", label: "%" },
                      { value: "false", label: currencyCode },
                    ]}
                  />
                </div>
              </div>
            </div>
          )}

          {/* Active Shipping */}
          {extras.has("shipping") && (
            <div className="bg-muted/30 rounded-lg border border-border p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                  Shipping
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label="Remove shipping"
                  className="h-6 w-6 p-0 text-muted-foreground hover:text-foreground"
                  onClick={() => removeExtra("shipping")}
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              </div>
              <RHFField
                control={form.control}
                name="shippingCharges"
                label="Shipping charges"
              />
            </div>
          )}

          {/* Active Adjustment */}
          {extras.has("adjustment") && (
            <div className="bg-muted/30 rounded-lg border border-border p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                  Adjustment (+/-)
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label="Remove adjustment"
                  className="h-6 w-6 p-0 text-muted-foreground hover:text-foreground"
                  onClick={() => removeExtra("adjustment")}
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              </div>
              <RHFField
                control={form.control}
                name="adjustment"
                label="Adjustment"
              />
            </div>
          )}

          {/* Active Round Off */}
          {extras.has("roundOff") && (
            <div className="bg-muted/30 rounded-lg border border-border p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                  Round off (+/-)
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label="Remove round off"
                  className="h-6 w-6 p-0 text-muted-foreground hover:text-foreground"
                  onClick={() => removeExtra("roundOff")}
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              </div>
              <RHFField
                control={form.control}
                name="roundOff"
                label="Round off"
              />
            </div>
          )}

          {/* Inactive Extras Action Chips */}
          <div className="flex flex-wrap gap-1.5 pt-1">
            {!extras.has("retention") && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="text-xs h-7 rounded-full px-2.5"
                onClick={() => addExtra("retention")}
              >
                + Add retention
              </Button>
            )}
            {!extras.has("discount") && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="text-xs h-7 rounded-full px-2.5"
                onClick={() => addExtra("discount")}
              >
                + Add discount
              </Button>
            )}
            {!extras.has("shipping") && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="text-xs h-7 rounded-full px-2.5"
                onClick={() => addExtra("shipping")}
              >
                + Add shipping
              </Button>
            )}
            {!extras.has("adjustment") && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="text-xs h-7 rounded-full px-2.5"
                onClick={() => addExtra("adjustment")}
              >
                + Add adjustment
              </Button>
            )}
            {!extras.has("roundOff") && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="text-xs h-7 rounded-full px-2.5"
                onClick={() => addExtra("roundOff")}
              >
                + Add round off
              </Button>
            )}
          </div>
        </div>
      </fieldset>
    </div>
  );
}
