import { z } from "zod";
import type { Organization } from "../../api/contracts";
import type { OrganizationPayload } from "../../api/generated";
import { isValidTimeZone } from "../../domain/timezones";
import {
  indianStateCodeForName,
  normalizeCountryCode,
  orgTaxJurisdiction,
  taxJurisdictionForCountry,
  type TaxJurisdiction,
} from "../../domain/sales-tax";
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
export const PROFILE_PHONE_COUNTRY_CODES = [
  "+971",
  "+91",
  "+1",
  "+44",
  "+966",
  "+974",
  "+968",
  "+973",
  "+965",
  "+61",
  "+65",
  "+49",
  "+33",
  "+27",
  "+92",
  "+880",
  "+94",
  "+977",
] as const;

/** Currency is deliberately not used to infer jurisdiction. Unknown legacy labels remain editable. */
export function normalizeProfileCountry(value: string): string {
  return normalizeCountryCode(value);
}

export {
  orgTaxJurisdiction,
  taxJurisdictionForCountry,
  type TaxJurisdiction,
};
const optionalEmail = z
  .string()
  .trim()
  .refine(
    (value) => !value || z.email().safeParse(value).success,
    "Enter a valid email address",
  );
const profileFields = {
  name: requiredText.max(255),
  display_name: z.string().trim().max(255).optional(),
  tagline: z.string(),
  industry: z.string(),
  address: z.string(),
  address_line1: z.string().trim().optional(),
  address_line2: z.string().trim().optional(),
  city: z.string().trim().optional(),
  emirate: z.string().trim().optional(),
  postal_code: z.string().trim().optional(),
  phone: z.string().trim(),
  phone_country_code: z
    .union([z.literal(""), z.enum(PROFILE_PHONE_COUNTRY_CODES)])
    .optional(),
  email: optionalEmail,
  website: z
    .string()
    .trim()
    .refine((value) => {
      if (!value) return true;
      if (!/^https?:\/\//i.test(value)) return false;
      try {
        const url = new URL(value);
        return ["http:", "https:"].includes(url.protocol) && !!url.hostname;
      } catch {
        return false;
      }
    }, "Enter a website starting with http:// or https://"),
  tax_id: z.string().trim().max(100),
  vat_registered: z.boolean().optional(),
  is_composition: z.boolean().optional(),
  state_code: z.string().trim().optional(),
  registration_number: z.string(),
  founded_year: z
    .string()
    .trim()
    .refine(
      (value) =>
        !value ||
        (/^\d{4}$/.test(value) &&
          Number(value) >= 1800 &&
          Number(value) <= new Date().getFullYear()),
      "Enter a whole year from 1800 to the current year",
    ),
  company_size: z.string(),
  legal_entity_type: z.string().optional(),
  billing_email: optionalEmail.optional(),
  country: z.string().transform(normalizeProfileCountry).optional(),
  date_format: z.string().optional(),
  timezone: z
    .string()
    .optional()
    .refine(
      (value) => !value || isValidTimeZone(value),
      "Choose a timezone from the list, such as Asia/Kolkata",
    ),
};
export function createProfileSchema({
  vatEnabled = false,
}: { vatEnabled?: boolean } = {}) {
  return z.object(profileFields).superRefine((value, context) => {
    if ((value.vat_registered || vatEnabled) && !value.country?.trim()) {
      context.addIssue({
        code: "custom",
        path: ["country"],
        message: "Choose the country for tax registration",
      });
    }
    if (
      !value.address_line1?.trim() &&
      [value.address_line2, value.city, value.emirate, value.postal_code].some(
        (part) => part?.trim(),
      )
    ) {
      context.addIssue({
        code: "custom",
        path: ["address_line1"],
        message:
          "Enter the first address line to complete the structured address, or clear the structured fields to keep the existing printable address",
      });
    }
    if (
      normalizeProfileCountry(value.country ?? "") === "AE" &&
      (value.vat_registered || vatEnabled) &&
      !/^\d{15}$/.test(value.tax_id)
    ) {
      context.addIssue({
        code: "custom",
        path: ["tax_id"],
        message: "Enter the 15-digit UAE TRN for a VAT-registered organization",
      });
    }
    const phone = value.phone.trim();
    if (!phone) return;
    const code = value.phone_country_code ?? "";
    const international = phone.startsWith("+") ? phone : `${code}${phone}`;
    const digits = international.replace(/\D/g, "");
    if (
      !/^\+?[\d\s().-]+$/.test(phone) ||
      !international.startsWith("+") ||
      !/^[1-9]\d{6,14}$/.test(digits)
    ) {
      context.addIssue({
        code: "custom",
        path: ["phone"],
        message:
          "Choose a country code and enter a phone number with 7–15 total digits, or enter an international number starting with +",
      });
    } else if (
      code &&
      phone.startsWith("+") &&
      !phone.replace(/[\s().-]/g, "").startsWith(code)
    ) {
      context.addIssue({
        code: "custom",
        path: ["phone"],
        message:
          "The international phone prefix must match the selected country code",
      });
    }
  });
}
export const profileSchema = createProfileSchema();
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
  work_week_schedule: z.string().optional(),
  overtime_multiplier: z.string().optional(),
  auto_reminders: z.boolean().optional(),
  terms_conditions: z.string().optional(),
  invoice_notes_template: z.string().optional(),
  round_off_policy: z.string().optional(),
  default_receipt_size: z
    .enum(["thermal_80mm", "thermal_58mm", "a5", "a4"])
    .optional(),
});
export const brandingSchema = z.object({
  name_arabic: z.string(),
  brand_color: z
    .string()
    .trim()
    .refine((v) => /^#?[0-9a-f]{6}$/i.test(v), "Enter a six-digit hex color"),
  default_pdf_template: z.enum([
    "letterhead",
    "modern",
    "classic_corporate",
    "construction_subcontractor",
    "creative_studio",
    "compact_clean",
  ]),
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
    typeof org.default_pdf_template === "string" &&
    [
      "letterhead",
      "modern",
      "classic_corporate",
      "construction_subcontractor",
      "creative_studio",
      "compact_clean",
    ].includes(org.default_pdf_template)
      ? org.default_pdf_template
      : "letterhead";
  return {
    ...body,
    ...patch,
    meta_json: { ...org.meta_json, ...patch.meta_json },
  } as OrganizationPayload;
}
function profileMetadataText(
  meta: Record<string, unknown>,
  key: string,
  fallback = "",
): string {
  return typeof meta[key] === "string" ? meta[key] : fallback;
}
function profileAddressComponents(
  meta: Record<string, unknown>,
): Record<string, unknown> {
  const value = meta.address_components;
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
export function profileDefaults(org: Organization): ProfileForm {
  const base = organizationPayload(org);
  const meta = org.meta_json ?? {};
  const address = profileAddressComponents(meta);
  const rawPhone = base.phone ?? "";
  const compactPhone = rawPhone.trim().replace(/[\s().-]/g, "");
  const prefix = /^\+[1-9]\d{6,14}$/.test(compactPhone)
    ? [...PROFILE_PHONE_COUNTRY_CODES]
        .sort((a, b) => b.length - a.length)
        .find((code) => compactPhone.startsWith(code))
    : undefined;
  // Persisted values are editable inputs; validation runs only on submission.
  return {
    name: base.name,
    tagline: base.tagline ?? "",
    industry: base.industry ?? "",
    address: base.address ?? "",
    phone: prefix ? compactPhone.slice(prefix.length) : rawPhone,
    phone_country_code: prefix ?? "",
    email: base.email ?? "",
    website: base.website ?? "",
    tax_id: base.tax_id ?? "",
    registration_number: base.registration_number ?? "",
    founded_year: base.founded_year ?? "",
    company_size: base.company_size ?? "",
    display_name: profileMetadataText(meta, "display_name"),
    address_line1: profileMetadataText(
      address,
      "address_line1",
      profileMetadataText(address, "line1"),
    ),
    address_line2: profileMetadataText(
      address,
      "address_line2",
      profileMetadataText(address, "line2"),
    ),
    city: profileMetadataText(address, "city"),
    emirate: profileMetadataText(address, "emirate"),
    postal_code: profileMetadataText(address, "postal_code"),
    vat_registered: meta.vat_registered === true,
    is_composition: meta.is_composition === true,
    state_code: profileMetadataText(
      meta,
      "state_code",
      profileMetadataText(address, "state_code"),
    ),
    legal_entity_type: profileMetadataText(meta, "legal_entity_type", "LLC"),
    billing_email: profileMetadataText(meta, "billing_email"),
    country: normalizeProfileCountry(
      profileMetadataText(
        meta,
        "country",
        profileMetadataText(address, "country"),
      ),
    ),
    date_format: profileMetadataText(meta, "date_format", "DD/MM/YYYY"),
    timezone: profileTimezone(org),
  };
}
/**
 * The zone the profile form shows. `orgs.timezone` (the top-level field) is the real one. Older screens kept a
 * `meta_json.timezone` text: it is read only as a display fallback while the real zone is still the default UTC and
 * the legacy text is a valid IANA name. Legacy data is never deleted.
 */
export function profileTimezone(org: Organization): string {
  const stored =
    typeof org.timezone === "string" && org.timezone.trim()
      ? org.timezone.trim()
      : "UTC";
  if (stored !== "UTC") return stored;
  const legacy = profileMetadataText(org.meta_json ?? {}, "timezone").trim();
  return legacy && isValidTimeZone(legacy) ? legacy : stored;
}
/**
 * `loadedTimezone` is what the form showed when it opened (`profileTimezone`). The top-level `timezone` is sent only
 * when the person changed it, so saving any other profile field never rewrites it (a legacy display fallback included).
 */
export function profilePatch(
  v: ProfileForm,
  existingMeta: Record<string, unknown> = {},
  loadedTimezone?: string,
): Partial<OrganizationPayload> {
  const {
    legal_entity_type,
    billing_email,
    country,
    date_format,
    timezone,
    display_name,
    vat_registered,
    is_composition,
    state_code,
    address_line1,
    address_line2,
    city,
    emirate,
    postal_code,
    phone_country_code,
    ...rest
  } = v;
  const metadata: Record<string, unknown> = { ...existingMeta };
  for (const [key, value] of Object.entries({
    legal_entity_type,
    billing_email,
    date_format,
    display_name,
    vat_registered,
  })) {
    if (value !== undefined)
      metadata[key] = typeof value === "string" ? value.trim() : value;
  }
  const zone = timezone?.trim();
  const timezoneChanged =
    zone !== undefined && zone !== "" && zone !== (loadedTimezone ?? zone);
  // The legacy copy follows a change so an old reader and the new field never disagree.
  if (timezoneChanged) metadata.timezone = zone;
  const normalizedCountry = normalizeProfileCountry(country ?? "");
  if (country !== undefined) metadata.country = normalizedCountry;
  if (is_composition !== undefined) {
    metadata.is_composition =
      normalizedCountry === "AE" ? false : is_composition;
  }
  const resolvedStateCode =
    normalizedCountry === "IN"
      ? state_code?.trim() || indianStateCodeForName(emirate)
      : normalizedCountry === "AE"
        ? ""
        : (state_code?.trim() ?? "");
  if (state_code !== undefined || normalizedCountry === "IN" || normalizedCountry === "AE") {
    metadata.state_code = resolvedStateCode;
  }
  const components = {
    address_line1,
    address_line2,
    city,
    emirate,
    postal_code,
  };
  const hasStructuredAddress = Object.values(components).some((value) =>
    value?.trim(),
  );
  if (Object.values(components).some((value) => value !== undefined)) {
    const stored = { ...profileAddressComponents(existingMeta) };
    for (const [key, value] of Object.entries(components))
      if (value !== undefined) stored[key] = value.trim();
    if (country !== undefined) stored.country = normalizedCountry;
    metadata.address_components = stored;
  }
  const printableAddress = hasStructuredAddress
    ? [
        address_line1,
        address_line2,
        city,
        emirate,
        postal_code,
        normalizedCountry,
      ]
        .map((value) => value?.trim() ?? "")
        .filter((value, index, all) => value && all.indexOf(value) === index)
        .join(", ")
    : v.address;
  const rawPhone = v.phone.trim();
  const phone =
    rawPhone && phone_country_code
      ? (rawPhone.startsWith("+")
          ? rawPhone
          : `${phone_country_code}${rawPhone}`
        ).replace(/[^\d+]/g, "")
      : rawPhone;
  return {
    ...rest,
    address: printableAddress,
    phone,
    meta_json: metadata,
    ...(timezoneChanged ? { timezone: zone } : {}),
  };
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
    work_week_schedule: String(org.meta_json?.work_week_schedule ?? "mon_fri"),
    overtime_multiplier: String(org.meta_json?.overtime_multiplier ?? "1.5"),
    auto_reminders: Boolean(org.meta_json?.auto_reminders ?? true),
    terms_conditions: String(org.meta_json?.terms_conditions ?? ""),
    invoice_notes_template: String(org.meta_json?.invoice_notes_template ?? ""),
    round_off_policy: String(org.meta_json?.round_off_policy ?? "exact"),
    default_receipt_size: (["thermal_80mm", "thermal_58mm", "a5", "a4"].includes(
      String(org.meta_json?.default_receipt_size ?? ""),
    )
      ? String(org.meta_json?.default_receipt_size)
      : "thermal_80mm") as PreferencesForm["default_receipt_size"],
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
      work_week_schedule: v.work_week_schedule ?? "mon_fri",
      overtime_multiplier: v.overtime_multiplier ?? "1.5",
      auto_reminders: v.auto_reminders ?? true,
      terms_conditions: v.terms_conditions ?? "",
      invoice_notes_template: v.invoice_notes_template ?? "",
      round_off_policy: v.round_off_policy ?? "exact",
      default_receipt_size: v.default_receipt_size ?? "thermal_80mm",
    },
  };
}
