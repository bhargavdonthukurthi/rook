import { Controller, type Control, type FieldValues, type Path } from "react-hook-form";
import { FormField, QuantityInput } from "../../design-system";
import { formatTaxRate } from "../../domain/sales-tax";
import { quantityText } from "../../domain/quantity";
import { splitGstTax } from "../../domain/discount-math";
import type { EntryTotals, TaxContext } from "./model";
import type { SummaryRow } from "./entry-parts";

/** A tax rate in percent (up to three decimals) for a sale entered as a single total. Blank means the default rate. */
export function TaxRateField<T extends FieldValues>({
  control,
  name,
  tax,
  label = "Tax %",
  disabled,
}: {
  control: Control<T>;
  name: Path<T>;
  tax: TaxContext;
  label?: string;
  disabled?: boolean;
}) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <FormField
          label={label}
          hint={
            tax.defaultRateMilli === null
              ? "Leave empty for no tax."
              : `Leave empty to use the default, ${formatTaxRate(tax.defaultRateMilli / 1000)}.`
          }
          error={fieldState.error?.message}
        >
          <QuantityInput
            name={field.name}
            ref={field.ref}
            onBlur={field.onBlur}
            unit="%"
            placeholder={quantityText(tax.defaultRateMilli ?? 0)}
            disabled={disabled ?? field.disabled}
            invalid={!!fieldState.error}
            value={typeof field.value === "number" ? field.value : null}
            onChange={field.onChange}
          />
        </FormField>
      )}
    />
  );
}

export type TaxSummaryOptions = {
  isIndianGst?: boolean;
  isInterstate?: boolean;
};

/**
 * The summary of a sale or return with tax: Subtotal, one row per rate ("GST 18%", "GST 5%"), then the headline total.
 * For Indian GST, splits into CGST + SGST (intra-state) or IGST (inter-state).
 * `totalLabel` names the total row; the caller adds the rows that follow it (Paid now, Balance due ...).
 */
export function taxSummaryRows(
  totals: EntryTotals,
  tax: TaxContext,
  totalLabel: string,
  options?: TaxSummaryOptions,
): SummaryRow[] {
  const isIndianGst = options?.isIndianGst ?? false;
  const isInterstate = options?.isInterstate ?? false;

  let taxRows: SummaryRow[] = [];
  if (totals.breakdown.length > 0) {
    if (isIndianGst) {
      for (const row of totals.breakdown) {
        const split = splitGstTax(row.tax_minor, isInterstate);
        if (isInterstate) {
          taxRows.push({
            label: `IGST ${formatTaxRate(row.rate)}${tax.inclusive ? " included" : ""}`,
            minor: split.igstMinor,
          });
        } else {
          const halfRate = row.rate / 2;
          taxRows.push(
            {
              label: `CGST ${formatTaxRate(halfRate)}${tax.inclusive ? " included" : ""}`,
              minor: split.cgstMinor,
            },
            {
              label: `SGST ${formatTaxRate(halfRate)}${tax.inclusive ? " included" : ""}`,
              minor: split.sgstMinor,
            },
          );
        }
      }
    } else {
      taxRows = totals.breakdown.map((row) => ({
        label: `${tax.label} ${formatTaxRate(row.rate)}${tax.inclusive ? " included" : ""}`,
        minor: row.tax_minor,
      }));
    }
  } else {
    taxRows = [{ label: tax.label, minor: 0 }];
  }

  return [
    { label: "Subtotal", minor: totals.subtotal_minor },
    ...taxRows,
    { label: totalLabel, minor: totals.total_minor, emphasis: "total" },
  ];
}
