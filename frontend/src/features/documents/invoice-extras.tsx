import { useState } from "react";
import type { UseFormReturn } from "react-hook-form";
import { RHFField, cn } from "../../design-system";
import type { TaxRate } from "../../api/resource-schemas";
import { addDays, suggestedTerms } from "./model";
import type { DocumentForm } from "./schemas";
import { X, Plus } from "lucide-react";

export const INVOICE_PAYMENT_PRESETS = [
  { label: "Due on receipt", days: 0 },
  { label: "Net 7", days: 7 },
  { label: "Net 15", days: 15 },
  { label: "Net 30", days: 30 },
] as const;

export const QUOTE_VALIDITY_PRESETS = [
  { label: "7 days", days: 7 },
  { label: "15 days", days: 15 },
  { label: "30 days", days: 30 },
  { label: "60 days", days: 60 },
] as const;

type ExtraKey =
  "retention" | "discount" | "shipping" | "adjustment" | "roundOff";

export function InvoiceExtras({
  form,
  locked,
  taxes,
  kind,
  includeDates = true,
}: {
  form: UseFormReturn<DocumentForm>;
  locked: boolean;
  taxes: TaxRate[];
  currencyCode: string;
  kind: "quote" | "invoice";
  includeDates?: boolean;
}) {
  const issueDate = form.watch("issueDate");
  const dueDate = form.watch("dueDate");
  const currentTaxStr = form.watch("taxPercent");
  const discountIsPercent = form.watch("discountIsPercent");

  const diffDays =
    dueDate &&
    issueDate &&
    Number.isFinite(Date.parse(dueDate)) &&
    Number.isFinite(Date.parse(issueDate))
      ? Math.round((Date.parse(dueDate) - Date.parse(issueDate)) / 86400000)
      : null;

  const matchedTax = taxes.find(
    (t) => Math.abs(t.percent - Number(currentTaxStr)) < 0.001,
  );
  const isNoTax = Number(currentTaxStr) === 0;

  const [extras, setExtras] = useState<Set<ExtraKey>>(() => {
    const s = new Set<ExtraKey>();
    if (
      kind === "quote" ||
      Number(form.getValues("retentionPercent") || 0) !== 0 ||
      form.getValues("retentionReleaseDate")
    )
      s.add("retention");
    if (Number(form.getValues("discountValue")) > 0) s.add("discount");
    if (Number(form.getValues("shippingCharges")) > 0) s.add("shipping");
    if (Number(form.getValues("adjustment")) !== 0) s.add("adjustment");
    if (Number(form.getValues("roundOff")) !== 0) s.add("roundOff");
    return s;
  });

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
      const next = current > 0 ? current : 10;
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
    <div className="space-y-4 text-xs">
      {includeDates && (
        <DocumentDateFields form={form} locked={locked} kind={kind} />
      )}

      {/* Tax Select Dropdown */}
      <fieldset disabled={locked} className="space-y-1.5">
        <div className="flex items-center justify-between">
          <label
            htmlFor="tax-select-field"
            className="text-xs font-semibold text-muted-foreground block"
          >
            Tax
          </label>
          {!isNoTax && (
            <span className="text-xs font-mono text-muted-foreground">
              Rate: {currentTaxStr}%
            </span>
          )}
        </div>
        <select
          id="tax-select-field"
          aria-label="Tax rate preset"
          value={
            isNoTax ? "0" : matchedTax ? String(matchedTax.percent) : "custom"
          }
          onChange={(e) => handleTaxSelect(e.target.value)}
          disabled={locked}
          className="w-full text-xs h-9 px-3 rounded-lg border border-border bg-surface text-foreground focus:ring-1 focus:ring-brand cursor-pointer"
        >
          <option value="0">No tax</option>
          {taxes.map((t) => (
            <option key={t.id} value={String(t.percent)}>
              {t.name} ({t.percent}%)
            </option>
          ))}
          {!isNoTax && !matchedTax && (
            <option value="custom">Custom tax ({currentTaxStr}%)</option>
          )}
        </select>
      </fieldset>

      {/* Quick Action Chips in 2-Column Grid (Exactly as Image 2) */}
      <fieldset disabled={locked} className="space-y-3 pt-1">
        <div className="grid grid-cols-2 gap-2">
          {!extras.has("retention") ? (
            <button
              type="button"
              className="text-xs h-8 rounded-lg px-3 font-medium border border-border/80 bg-surface hover:bg-surface-subtle text-secondary hover:text-foreground transition-all cursor-pointer flex items-center justify-center gap-1.5"
              onClick={() => addExtra("retention")}
            >
              <Plus className="h-3.5 w-3.5 text-muted-foreground" />
              <span>Add retention</span>
            </button>
          ) : (
            <div className="col-span-2 bg-surface-subtle/50 rounded-xl p-3 border border-border/80 space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-foreground text-xs">
                  Retention Withholding
                </span>
                <button
                  type="button"
                  aria-label="Remove retention"
                  onClick={() => removeExtra("retention")}
                  className="text-muted-foreground hover:text-destructive text-xs"
                >
                  Remove
                </button>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <RHFField
                  control={form.control}
                  name="retentionPercent"
                  label="Withheld %"
                  inputProps={{
                    type: "number",
                    step: "any",
                    "aria-label": "Retention percent",
                  }}
                  onValueChange={(value) => {
                    const percent = Number(value);
                    if (!Number.isFinite(percent) || value.trim() === "")
                      return;
                    if (
                      percent > 0 &&
                      !form.getValues("retentionReleaseDate")
                    ) {
                      const baseDate =
                        issueDate || new Date().toISOString().slice(0, 10);
                      form.setValue(
                        "retentionReleaseDate",
                        addDays(baseDate, 365),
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
                  label="Release date"
                  inputProps={{
                    type: "date",
                    "aria-label": "Retention release date",
                  }}
                />
              </div>
            </div>
          )}

          {!extras.has("discount") ? (
            <button
              type="button"
              className="text-xs h-8 rounded-lg px-3 font-medium border border-border/80 bg-surface hover:bg-surface-subtle text-secondary hover:text-foreground transition-all cursor-pointer flex items-center justify-center gap-1.5"
              onClick={() => addExtra("discount")}
            >
              <Plus className="h-3.5 w-3.5 text-muted-foreground" />
              <span>Add discount</span>
            </button>
          ) : (
            <div className="col-span-2 bg-surface-subtle/50 rounded-xl p-3 border border-border/80 space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-foreground text-xs">
                  Discount
                </span>
                <button
                  type="button"
                  aria-label="Remove discount"
                  onClick={() => removeExtra("discount")}
                  className="text-muted-foreground hover:text-destructive text-xs"
                >
                  Remove
                </button>
              </div>
              <div className="flex items-end gap-2">
                <div className="flex-1">
                  <RHFField
                    control={form.control}
                    name="discountValue"
                    label="Value"
                    inputProps={{ type: "number", step: "any" }}
                  />
                </div>
                <div className="inline-flex rounded-lg border border-border bg-surface p-0.5 text-xs mb-0.5">
                  <button
                    type="button"
                    onClick={() =>
                      form.setValue("discountIsPercent", true, {
                        shouldDirty: true,
                      })
                    }
                    className={cn(
                      "px-2 py-1 rounded text-xs font-semibold cursor-pointer",
                      discountIsPercent
                        ? "bg-brand text-on-brand"
                        : "text-muted-foreground",
                    )}
                  >
                    %
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      form.setValue("discountIsPercent", false, {
                        shouldDirty: true,
                      })
                    }
                    className={cn(
                      "px-2 py-1 rounded text-xs font-semibold cursor-pointer",
                      !discountIsPercent
                        ? "bg-brand text-on-brand"
                        : "text-muted-foreground",
                    )}
                  >
                    Flat
                  </button>
                </div>
              </div>
            </div>
          )}

          {!extras.has("shipping") && (
            <button
              type="button"
              className="text-xs h-8 rounded-lg px-3 font-medium border border-border/80 bg-surface hover:bg-surface-subtle text-secondary hover:text-foreground transition-all cursor-pointer flex items-center justify-center gap-1.5"
              onClick={() => addExtra("shipping")}
            >
              <Plus className="h-3.5 w-3.5 text-muted-foreground" />
              <span>Add shipping</span>
            </button>
          )}

          {!extras.has("adjustment") && (
            <button
              type="button"
              className="text-xs h-8 rounded-lg px-3 font-medium border border-border/80 bg-surface hover:bg-surface-subtle text-secondary hover:text-foreground transition-all cursor-pointer flex items-center justify-center gap-1.5"
              onClick={() => addExtra("adjustment")}
            >
              <Plus className="h-3.5 w-3.5 text-muted-foreground" />
              <span>Add adjustment</span>
            </button>
          )}

          {!extras.has("roundOff") && (
            <button
              type="button"
              className="text-xs h-8 rounded-lg px-3 font-medium border border-border/80 bg-surface hover:bg-surface-subtle text-secondary hover:text-foreground transition-all cursor-pointer flex items-center justify-center gap-1.5"
              onClick={() => addExtra("roundOff")}
            >
              <Plus className="h-3.5 w-3.5 text-muted-foreground" />
              <span>Add round off</span>
            </button>
          )}
        </div>

        {/* Revealed Shipping Row */}
        {extras.has("shipping") && (
          <div className="flex items-end gap-2 bg-surface-subtle/50 p-2.5 rounded-xl border border-border/80">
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

        {/* Revealed Adjustment Row */}
        {extras.has("adjustment") && (
          <div className="flex items-end gap-2 bg-surface-subtle/50 p-2.5 rounded-xl border border-border/80">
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

        {/* Revealed Round Off Row */}
        {extras.has("roundOff") && (
          <div className="flex items-end gap-2 bg-surface-subtle/50 p-2.5 rounded-xl border border-border/80">
            <div className="flex-1">
              <RHFField
                control={form.control}
                name="roundOff"
                label="Round off"
                inputProps={{ type: "number", step: "any" }}
              />
            </div>
            <button
              type="button"
              aria-label="Remove round off"
              className="h-8 w-8 flex items-center justify-center rounded text-muted-foreground hover:text-destructive"
              onClick={() => removeExtra("roundOff")}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
      </fieldset>
    </div>
  );
}

/** Dates and term presets share the same form as the financial adjustments below the grid. */
export function DocumentDateFields({
  form,
  locked,
  kind,
}: {
  form: UseFormReturn<DocumentForm>;
  locked: boolean;
  kind: "quote" | "invoice";
}) {
  const issueDate = form.watch("issueDate");
  const dueDate = form.watch("dueDate");
  const retentionPercentStr = form.watch("retentionPercent");
  const diffDays =
    dueDate &&
    issueDate &&
    Number.isFinite(Date.parse(dueDate)) &&
    Number.isFinite(Date.parse(issueDate))
      ? Math.round((Date.parse(dueDate) - Date.parse(issueDate)) / 86400000)
      : null;
  function applyPreset(days: number) {
    if (!Number.isFinite(Date.parse(issueDate))) return;
    const nextDue = addDays(issueDate, days);
    form.setValue("dueDate", nextDue, { shouldDirty: true });
    if (kind === "invoice") {
      const terms = suggestedTerms(days, Number(retentionPercentStr) || 0);
      form.setValue("paymentTerms", terms, { shouldDirty: true });
    }
  }

  const presets =
    kind === "quote" ? QUOTE_VALIDITY_PRESETS : INVOICE_PAYMENT_PRESETS;

  return (
    <div className="document-editor-dates">
      {/* Issue Date & Due Date */}
      <div className="grid grid-cols-2 gap-3">
        <RHFField
          control={form.control}
          name="issueDate"
          label="Issue date"
          inputProps={{ type: "date", disabled: locked }}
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

      <div className="document-editor-term-presets form-field space-y-1.5">
        <label className="field-label text-[11px] font-semibold text-muted-foreground block">
          {kind === "quote" ? "Validity period" : "Payment terms preset"}
        </label>
        <div className="flex flex-wrap gap-1.5">
          {presets.map((p) => {
            const isSelected = diffDays === p.days;
            return (
              <button
                key={p.days}
                type="button"
                disabled={locked}
                className={cn(
                  "text-xs h-7 rounded-lg px-2.5 transition-all font-medium border cursor-pointer select-none",
                  isSelected
                    ? "bg-slate-800 text-white dark:bg-white dark:text-slate-900 border-slate-800 dark:border-white shadow-xs font-semibold"
                    : "bg-surface text-secondary border-border/80 hover:bg-surface-subtle hover:text-foreground",
                )}
                onClick={() => applyPreset(p.days)}
              >
                {p.label}
              </button>
            );
          })}
          <span
            className={cn(
              "text-xs h-7 rounded-lg px-2.5 inline-flex items-center font-medium border select-none",
              diffDays !== null && !presets.some((p) => p.days === diffDays)
                ? "bg-slate-800 text-white dark:bg-white dark:text-slate-900 border-slate-800 dark:border-white font-semibold"
                : "bg-surface-subtle text-muted-foreground border-border/60",
            )}
          >
            Custom
          </span>
        </div>
      </div>
    </div>
  );
}
