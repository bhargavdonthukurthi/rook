import { useEffect, useId, useState } from "react";
import { useFieldArray, type UseFormReturn } from "react-hook-form";
import {
  Button,
  ButtonGroup,
  Checkbox,
  ConfirmDialog,
  FormField,
  IconButton,
  RHFField,
  RHFSelect,
  Select,
} from "../../design-system";
import type { TaxRate } from "../../api/resource-schemas";
import { dateOnlySchema } from "../../domain/dates";
import { useOptionalWorkspaceCapabilities } from "../../app/capabilities";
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

const EXTRA_NAMES = {
  shipping: "shipping",
  adjustment: "adjustment",
  roundOff: "round off",
} as const;

/** Keep deliberately written terms; only refresh text that still matches the generated suggestion. */
function updateSuggestedTerms(form: UseFormReturn<DocumentForm>, oldDays: number | null, oldRetention: number, nextDays: number, nextRetention: number) {
  const current = form.getValues("paymentTerms").trim();
  if (!current || (oldDays !== null && current === suggestedTerms(oldDays, oldRetention)))
    form.setValue("paymentTerms", suggestedTerms(nextDays, nextRetention), { shouldDirty: true });
}

export function InvoiceExtras({
  form,
  locked,
  taxes,
  kind,
  includeDates = true,
  allowRetention: allowRetentionProp,
}: {
  form: UseFormReturn<DocumentForm>;
  locked: boolean;
  taxes: TaxRate[];
  currencyCode: string;
  kind: "quote" | "invoice";
  includeDates?: boolean;
  allowRetention?: boolean;
}) {
  const capabilities = useOptionalWorkspaceCapabilities();
  const allowRetention =
    allowRetentionProp ?? (capabilities ? capabilities.progressiveBilling : true);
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
  const [customTax, setCustomTax] = useState(() =>
    Number(form.getValues("taxPercent")) !== 0 &&
    !taxes.some((tax) => Math.abs(tax.percent - Number(form.getValues("taxPercent"))) < 0.001),
  );

  const [removingExtra, setRemovingExtra] = useState<ExtraKey | null>(null);
  const [removingPostTax, setRemovingPostTax] = useState<number | null>(null);
  const postTaxRows = useFieldArray({ control: form.control, name: "postTaxAdjustments" });
  const postTaxValues = form.watch("postTaxAdjustments");
  const [extras, setExtras] = useState<Set<ExtraKey>>(() => {
    const s = new Set<ExtraKey>();
    const hasSavedRetention =
      Number(form.getValues("retentionPercent") || 0) !== 0 ||
      Boolean(form.getValues("retentionReleaseDate"));
    if (
      (kind === "quote" && allowRetention) ||
      hasSavedRetention
    )
      s.add("retention");
    if (Number(form.getValues("discountValue")) > 0) s.add("discount");
    if (Number(form.getValues("shippingCharges")) > 0) s.add("shipping");
    if (Number(form.getValues("adjustment")) !== 0) s.add("adjustment");
    if (Number(form.getValues("roundOff")) !== 0) s.add("roundOff");
    return s;
  });
  const [extrasOpen, setExtrasOpen] = useState(() =>
    Number(form.getValues("retentionPercent")) !== 0 ||
    Boolean(form.getValues("retentionReleaseDate")) ||
    Number(form.getValues("discountValue")) !== 0 ||
    Number(form.getValues("shippingCharges")) !== 0 ||
    Number(form.getValues("adjustment")) !== 0 ||
    Number(form.getValues("roundOff")) !== 0 ||
    form.getValues("postTaxAdjustments").length > 0,
  );
  const retentionValue = form.watch("retentionPercent");
  const retentionDate = form.watch("retentionReleaseDate");
  const discountValue = form.watch("discountValue");
  const shippingValue = form.watch("shippingCharges");
  const adjustmentValue = form.watch("adjustment");
  const roundOffValue = form.watch("roundOff");
  const activeAdjustments = [
    Number(retentionValue) !== 0 || Boolean(retentionDate),
    Number(discountValue) !== 0,
    Number(shippingValue) !== 0,
    Number(adjustmentValue) !== 0,
    Number(roundOffValue) !== 0,
    postTaxValues.length > 0,
  ].filter(Boolean).length;
  useEffect(() => {
    const present: ExtraKey[] = [];
    if (Number(retentionValue) !== 0 || retentionDate) present.push("retention");
    if (Number(discountValue) !== 0) present.push("discount");
    if (Number(shippingValue) !== 0) present.push("shipping");
    if (Number(adjustmentValue) !== 0) present.push("adjustment");
    if (Number(roundOffValue) !== 0) present.push("roundOff");
    if (!present.length) return;
    setExtras((previous) => {
      if (present.every((key) => previous.has(key))) return previous;
      return new Set([...previous, ...present]);
    });
    setExtrasOpen(true);
  }, [retentionValue, retentionDate, discountValue, shippingValue, adjustmentValue, roundOffValue]);

  useEffect(() => {
    if (postTaxValues.length > 0) setExtrasOpen(true);
  }, [postTaxValues.length]);

  function handleTaxSelect(val: string) {
    setCustomTax(val === "custom");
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
      if (!form.getValues("retentionReleaseDate") && dateOnlySchema.safeParse(issueDate).success) {
        form.setValue("retentionReleaseDate", addDays(issueDate, 365), {
          shouldDirty: true,
        });
      }
      if (diffDays !== null) {
        updateSuggestedTerms(form, diffDays, current || 0, diffDays, next);
      }
    }
  }

  function requestRemoveExtra(key: ExtraKey) {
    const value = key === "retention" ? form.getValues("retentionPercent")
      : key === "discount" ? form.getValues("discountValue")
        : key === "shipping" ? form.getValues("shippingCharges")
          : key === "adjustment" ? form.getValues("adjustment") : form.getValues("roundOff");
    const hasValue = value.trim() !== "" && Number(value) !== 0;
    const hasReleaseDate = key === "retention" && Boolean(form.getValues("retentionReleaseDate"));
    if (hasValue || hasReleaseDate) setRemovingExtra(key);
    else removeExtra(key);
  }

  function removeExtra(key: ExtraKey) {
    setExtras((prev) => {
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
    switch (key) {
      case "retention":
        if (diffDays !== null)
          updateSuggestedTerms(form, diffDays, Number(form.getValues("retentionPercent")) || 0, diffDays, 0);
        form.setValue("retentionPercent", "0", { shouldDirty: true });
        form.setValue("retentionReleaseDate", "", { shouldDirty: true });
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

  const chip = (key: ExtraKey, label: string) => (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      className="document-editor-extra-chip"
      onClick={() => addExtra(key)}
    >
      <Plus aria-hidden="true" />
      <span>{label}</span>
    </Button>
  );

  return (
    <div className="space-y-4 text-xs">
      {includeDates && (
        <DocumentDateFields form={form} locked={locked} kind={kind} />
      )}

      {/* Tax Select Dropdown */}
      <fieldset disabled={locked} className="document-editor-tax-controls">
        <FormField
          id="tax-select-field"
          label="Tax"
          hint={isNoTax ? undefined : `Rate: ${currentTaxStr}%`}
        >
          <Select
            aria-label="Tax rate preset"
            value={
              customTax || (!isNoTax && !matchedTax) ? "custom" : isNoTax ? "0" : String(matchedTax!.percent)
            }
            onChange={(e) => handleTaxSelect(e.target.value)}
            disabled={locked}
          >
            <option value="0">No tax</option>
            {taxes.map((t) => (
              <option key={t.id} value={String(t.percent)}>
                {t.name} ({t.percent}%)
              </option>
            ))}
            <option value="custom">Custom tax</option>
          </Select>
        </FormField>
        {(customTax || (!isNoTax && !matchedTax)) && <RHFField control={form.control} name="taxPercent" label="Custom tax rate (%)" inputProps={{ inputMode: "decimal", disabled: locked }} />}
        {!isNoTax && (
          <Checkbox
            checked={Boolean(form.watch("pricesIncludeTax"))}
            onCheckedChange={(v) =>
              form.setValue("pricesIncludeTax", v === true, { shouldDirty: true })
            }
            disabled={locked}
            label="Prices include tax"
          />
        )}
      </fieldset>

      <details
        className="document-editor-adjustments"
        open={extrasOpen}
        onToggle={(event) => setExtrasOpen(event.currentTarget.open)}
      >
        <summary>
          More adjustments{activeAdjustments > 0 ? ` (${activeAdjustments} in use)` : ""}
        </summary>
        {/* Quick action chips; each one reveals an optional adjustment row. */}
        <fieldset disabled={locked} className="space-y-3 pt-1">
        <div className="grid grid-cols-2 gap-2">
          {!extras.has("retention") ? (
            allowRetention ? chip("retention", "Add retention") : null
          ) : (
            <div className="document-editor-extra-panel col-span-2 space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-foreground text-xs">
                  Retention Withholding
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label="Remove retention"
                  onClick={() => requestRemoveExtra("retention")}
                >
                  Remove
                </Button>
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
                      if (dateOnlySchema.safeParse(issueDate).success) {
                        form.setValue(
                          "retentionReleaseDate",
                          addDays(issueDate, 365),
                          { shouldDirty: true },
                        );
                      }
                    }
                    if (kind === "invoice" && diffDays !== null) {
                      updateSuggestedTerms(form, diffDays, Number(retentionValue) || 0, diffDays, percent);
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
            chip("discount", "Add discount")
          ) : (
            <div className="document-editor-extra-panel col-span-2 space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-foreground text-xs">
                  Discount
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label="Remove discount"
                  onClick={() => requestRemoveExtra("discount")}
                >
                  Remove
                </Button>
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
                <ButtonGroup label="Discount type">
                  <Button
                    type="button"
                    variant="secondary"
                    aria-pressed={discountIsPercent}
                    onClick={() =>
                      form.setValue("discountIsPercent", true, {
                        shouldDirty: true,
                      })
                    }
                  >
                    %
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    aria-pressed={!discountIsPercent}
                    onClick={() =>
                      form.setValue("discountIsPercent", false, {
                        shouldDirty: true,
                      })
                    }
                  >
                    Flat
                  </Button>
                </ButtonGroup>
              </div>
            </div>
          )}

          {!extras.has("shipping") && chip("shipping", "Add shipping")}
          {!extras.has("adjustment") && chip("adjustment", "Add adjustment")}
          {!extras.has("roundOff") && chip("roundOff", "Add round off")}
        </div>

        {(
          [
            ["shipping", "shippingCharges", "Shipping charges"],
            ["adjustment", "adjustment", "Adjustment (+ / -)"],
            ["roundOff", "roundOff", "Round off"],
          ] as const
        ).map(
          ([key, name, label]) =>
            extras.has(key) && (
              <div
                key={key}
                className="document-editor-extra-panel flex items-end gap-2"
              >
                <div className="flex-1">
                  <RHFField
                    control={form.control}
                    name={name}
                    label={label}
                    inputProps={{ type: "number", step: "any" }}
                  />
                </div>
                <IconButton
                  type="button"
                  variant="ghost"
                  label={`Remove ${EXTRA_NAMES[key]}`}
                  onClick={() => requestRemoveExtra(key)}
                >
                  <X aria-hidden="true" />
                </IconButton>
              </div>
            ),
        )}
        <div className="space-y-3 border-t border-border pt-3">
          <div>
            <p className="font-semibold text-foreground">Post-tax additions and deductions</p>
            <p className="text-muted-foreground">Each percentage uses the amount after discount and tax. Adjustments do not compound.</p>
          </div>
          {postTaxRows.fields.map((row, index) => (
            <div key={row.id} className="document-editor-extra-panel space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold">Adjustment {index + 1}</span>
                <IconButton type="button" variant="ghost" label={`Remove post-tax adjustment ${index + 1}`} onClick={() => setRemovingPostTax(index)}><X aria-hidden="true" /></IconButton>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <RHFField control={form.control} name={`postTaxAdjustments.${index}.label`} label="Label" inputProps={{ maxLength: 200, placeholder: "e.g. Service charge" }} />
                <RHFSelect control={form.control} name={`postTaxAdjustments.${index}.type`} label="Calculation" options={[{ value: "fixed", label: "Fixed amount" }, { value: "percent", label: "Percent after tax" }]} />
                <RHFField control={form.control} name={`postTaxAdjustments.${index}.value`} label="Value (+ / −)" inputProps={{ inputMode: "decimal" }} />
              </div>
            </div>
          ))}
          <Button type="button" variant="secondary" size="sm" disabled={postTaxRows.fields.length >= 20} onClick={() => { postTaxRows.append({ label: "", type: "fixed", value: "0" }); }}><Plus aria-hidden="true" /> Add post-tax adjustment</Button>
        </div>
        </fieldset>
      </details>
      {removingPostTax !== null && <ConfirmDialog open title="Remove this post-tax adjustment?" description="This clears its label and value from the document." confirmLabel="Remove adjustment" onOpenChange={(open) => { if (!open) setRemovingPostTax(null); }} onConfirm={() => { postTaxRows.remove(removingPostTax); setRemovingPostTax(null); }} />}
      {removingExtra && (
        <ConfirmDialog
          open
          title="Remove this adjustment?"
          description={removingExtra === "retention"
            ? "This clears the retention percentage and release date from the document."
            : "This clears the entered value from the document."}
          confirmLabel="Remove adjustment"
          onOpenChange={(open) => { if (!open) setRemovingExtra(null); }}
          onConfirm={() => { removeExtra(removingExtra); setRemovingExtra(null); }}
        />
      )}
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
  const presetId = useId();
  const [customPreset, setCustomPreset] = useState(false);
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
      const retention = Number(retentionPercentStr) || 0;
      updateSuggestedTerms(form, diffDays, retention, days, retention);
    }
  }

  const presets =
    kind === "quote" ? QUOTE_VALIDITY_PRESETS : INVOICE_PAYMENT_PRESETS;
  const selectedPreset =
    !customPreset && presets.some((p) => p.days === diffDays)
      ? String(diffDays)
      : "custom";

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
          onValueChange={() => setCustomPreset(false)}
        />
      </div>

      <div className="document-editor-term-presets">
        <FormField
          id={presetId}
          label={kind === "quote" ? "Validity period" : "Payment terms preset"}
        >
          {/* Not disabled by `locked`: an issued invoice keeps its due date and terms editable. */}
          <Select
            value={selectedPreset}
            onChange={(event) => {
              const custom = event.target.value === "custom";
              setCustomPreset(custom);
              if (custom) {
                form.setFocus("dueDate");
              } else {
                applyPreset(Number(event.target.value));
              }
            }}
          >
            {presets.map((preset) => (
              <option key={preset.days} value={String(preset.days)}>
                {preset.label}
              </option>
            ))}
            <option value="custom">Custom date</option>
          </Select>
        </FormField>
      </div>
    </div>
  );
}
