import { z } from "zod";
import type { Organization } from "../../api/contracts";
import type { OrganizationPayload } from "../../api/generated";
import {
  DEFAULT_TAX_LABEL,
  TAX_LABEL_MAX,
  rateMilliOf,
  salesTaxSettings,
} from "../../domain/sales-tax";

/**
 * The "Sales tax" settings of Taxes & VAT (docs/retail-api-contract.md, "Sales tax"): the four additive organization
 * columns. The rate is typed as text so "empty" (use the shop's default tax rate) stays distinct from 0.
 */
export const RATE_MESSAGE =
  "Enter a rate from 0 to 100, with up to three decimals.";
export const LABEL_MESSAGE = `Use at most ${TAX_LABEL_MAX} characters.`;

export const salesTaxFormSchema = z.object({
  enabled: z.boolean(),
  inclusive: z.boolean(),
  rate: z
    .string()
    .trim()
    .refine(
      (value) =>
        value === "" ||
        (/^\d{1,3}(\.\d{1,3})?$/.test(value) && Number(value) <= 100),
      RATE_MESSAGE,
    ),
  label: z.string().trim().max(TAX_LABEL_MAX, LABEL_MESSAGE),
});
export type SalesTaxForm = z.infer<typeof salesTaxFormSchema>;

/** A percent without float noise: 7.5 -> "7.5", 18 -> "18", null -> "" (use the default). */
function rateText(rate: number | null): string {
  if (rate === null) return "";
  const milli = rateMilliOf(rate);
  return milli === null ? "" : String(milli / 1000);
}

export function salesTaxDefaults(org: Organization): SalesTaxForm {
  const settings = salesTaxSettings(org);
  return {
    enabled: settings.enabled,
    inclusive: settings.inclusive,
    rate: rateText(settings.override),
    label: settings.label,
  };
}

/** The label the server stores: trimmed, a blank one is "Tax". */
const labelOf = (label: string) => label.trim() || DEFAULT_TAX_LABEL;

/**
 * Only what changed, in the server's field names. The server keeps every field that is not sent, and an explicit null
 * rate clears the override. An empty result means there is nothing to save.
 */
export function salesTaxPatch(
  before: SalesTaxForm,
  after: SalesTaxForm,
): Partial<OrganizationPayload> {
  const patch: Partial<OrganizationPayload> = {};
  if (after.enabled !== before.enabled)
    patch.account_sales_tax_enabled = after.enabled;
  if (after.inclusive !== before.inclusive)
    patch.account_sales_prices_include_tax = after.inclusive;
  if (after.rate.trim() !== before.rate.trim())
    patch.account_sales_tax_rate =
      after.rate.trim() === "" ? null : Number(after.rate);
  if (labelOf(after.label) !== labelOf(before.label))
    patch.account_sales_tax_label = labelOf(after.label);
  return patch;
}
