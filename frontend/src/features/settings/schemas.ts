import { z } from "zod";
import type { Organization } from "../../api/contracts";
import type { OrganizationPayload } from "../../api/generated";
export const requiredText = z.string().trim().min(1, "Required");
export const decimal = z
  .string()
  .trim()
  .refine(
    (v) => v !== "" && Number.isFinite(Number(v)),
    "Enter a finite number",
  );
export const integer = (min: number, max = Number.MAX_SAFE_INTEGER) =>
  decimal.refine(
    (v) =>
      Number.isSafeInteger(Number(v)) && Number(v) >= min && Number(v) <= max,
    `Enter a whole number from ${min} to ${max}`,
  );
export const profileSchema = z.object({
  name: requiredText.max(255),
  tagline: z.string(),
  industry: z.string(),
  address: z.string(),
  phone: z.string(),
  email: z.string(),
  website: z.string(),
  tax_id: z.string(),
  registration_number: z.string(),
  founded_year: z.string(),
  company_size: z.string(),
});
export const preferencesSchema = z.object({
  currency: requiredText,
  bank_details: z.string(),
  quote_number_prefix: z.string(),
  invoice_number_prefix: z.string(),
  next_quote_number: integer(1),
  next_invoice_number: integer(1),
  default_payment_terms: z.string(),
  default_due_days: integer(0),
  fiscal_year_start_month: integer(1, 12),
  standard_hours_per_day: decimal,
  standard_hours_per_week: decimal,
});
export const brandingSchema = z.object({
  name_arabic: z.string(),
  brand_color: z
    .string()
    .trim()
    .refine((v) => /^#?[0-9a-f]{6}$/i.test(v), "Enter a six-digit hex color"),
  default_pdf_template: z.enum(["letterhead", "modern"]),
});
export const taxFormSchema = z.object({
  name: requiredText.max(100),
  percent: decimal.refine(
    (v) => Number(v) >= 0 && Number(v) <= 100,
    "Must be from 0 to 100",
  ),
  is_default: z.boolean(),
});
export const apiKeyFormSchema = z.object({
  name: requiredText.max(100),
  scopes: z.array(z.string()).min(1, "Choose at least one permission"),
  expires: z.enum(["30", "90", "365", "never"]),
});
export type ProfileForm = z.infer<typeof profileSchema>;
export type PreferencesForm = z.infer<typeof preferencesSchema>;
export type BrandingForm = z.infer<typeof brandingSchema>;
export type TaxForm = z.infer<typeof taxFormSchema>;
export type ApiKeyForm = z.infer<typeof apiKeyFormSchema>;
const strings = {
  name: "",
  tagline: "",
  industry: "",
  address: "",
  phone: "",
  email: "",
  website: "",
  tax_id: "",
  registration_number: "",
  founded_year: "",
  company_size: "",
  logo_url: "",
  stamp_url: "",
  signature_url: "",
  bank_details: "",
  currency: "₹",
  letterhead_url: "",
  name_arabic: "",
  brand_color: "0F3284",
  quote_number_prefix: "Q-",
  invoice_number_prefix: "INV-",
  default_payment_terms: "",
};
const numbers = {
  next_quote_number: 1,
  next_invoice_number: 1,
  default_due_days: 15,
  fiscal_year_start_month: 1,
};
/** PUT is a replacement contract: copy schema fields only, then merge unknown metadata. */
export function organizationPayload(
  org: Organization,
  patch: Partial<OrganizationPayload> = {},
): OrganizationPayload {
  const body: Record<string, unknown> = {};
  for (const [key, fallback] of Object.entries(strings))
    body[key] = typeof org[key] === "string" ? org[key] : fallback;
  for (const [key, fallback] of Object.entries(numbers))
    body[key] = typeof org[key] === "number" ? org[key] : fallback;
  body.business_type = [
    "subcontractor",
    "agency",
    "professional",
    "retail",
    "custom",
  ].includes(org.business_type)
    ? org.business_type
    : "custom";
  body.default_pdf_template =
    org.default_pdf_template === "modern" ? "modern" : "letterhead";
  return {
    ...body,
    ...patch,
    meta_json: { ...org.meta_json, ...patch.meta_json },
  } as OrganizationPayload;
}
export function profileDefaults(org: Organization): ProfileForm {
  return profileSchema.parse(organizationPayload(org));
}
export function preferencesDefaults(org: Organization): PreferencesForm {
  const body = organizationPayload(org);
  // Persisted values are editable inputs. RHF/Zod validates submission, never render initialization.
  return {
    currency: body.currency || "₹",
    bank_details: body.bank_details ?? "",
    quote_number_prefix: body.quote_number_prefix ?? "",
    invoice_number_prefix: body.invoice_number_prefix ?? "",
    default_payment_terms: body.default_payment_terms ?? "",
    next_quote_number: String(body.next_quote_number),
    next_invoice_number: String(body.next_invoice_number),
    default_due_days: String(body.default_due_days),
    fiscal_year_start_month: String(body.fiscal_year_start_month),
    standard_hours_per_day: String(org.meta_json.standard_hours_per_day ?? 8),
    standard_hours_per_week: String(
      org.meta_json.standard_hours_per_week ?? 40,
    ),
  };
}
export function preferencesPatch(
  v: PreferencesForm,
): Partial<OrganizationPayload> {
  return {
    currency: v.currency,
    bank_details: v.bank_details,
    quote_number_prefix: v.quote_number_prefix,
    invoice_number_prefix: v.invoice_number_prefix,
    next_quote_number: Number(v.next_quote_number),
    next_invoice_number: Number(v.next_invoice_number),
    default_payment_terms: v.default_payment_terms,
    default_due_days: Number(v.default_due_days),
    fiscal_year_start_month: Number(v.fiscal_year_start_month),
    meta_json: {
      standard_hours_per_day: Number(v.standard_hours_per_day),
      standard_hours_per_week: Number(v.standard_hours_per_week),
    },
  };
}
