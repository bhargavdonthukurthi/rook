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
import {
  mergeAddressMeta,
  readAddressComponents,
  validateStructuredAddress,
} from "../../domain/address";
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
    validateStructuredAddress(value, context);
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
  auto_reminders: z.boolean().optional(),
  terms_conditions: z.string().optional(),
  invoice_notes_template: z.string().optional(),
  round_off_policy: z.string().optional(),
  default_receipt_size: z
    .enum(["thermal_80mm", "thermal_58mm", "a5", "a4"])
    .optional(),
});

export const WORK_WEEK_PRESETS = {
  mon_fri: {
    label: "Monday – Friday (5 Days)",
    weekStartDay: "0" as const,
    days: [0, 1, 2, 3, 4],
  },
  sun_thu: {
    label: "Sunday – Thursday (Gulf 5 Days)",
    weekStartDay: "6" as const,
    days: [0, 1, 2, 3, 6],
  },
  mon_sat: {
    label: "Monday – Saturday (6 Days)",
    weekStartDay: "0" as const,
    days: [0, 1, 2, 3, 4, 5],
  },
  sun_fri: {
    label: "Sunday – Friday (6 Days)",
    weekStartDay: "6" as const,
    days: [0, 1, 2, 3, 4, 6],
  },
} as const;

export const workforceSchema = z
  .object({
    work_week_schedule: z.enum([
      "mon_fri",
      "sun_thu",
      "mon_sat",
      "sun_fri",
      "custom",
    ]),
    week_start_day: z.enum(["0", "6"]),
    work_days_of_week: z
      .array(z.number().int().min(0).max(6))
      .min(1, "Select at least one working day"),
    allow_rest_day_logging: z.boolean(),
    standard_hours_per_day: decimal.refine(
      (v) => Number(v) > 0 && Number(v) <= 24,
      "Enter standard hours from 0.5 to 24",
    ),
    standard_hours_per_week: decimal.refine(
      (v) => Number(v) > 0 && Number(v) <= 168,
      "Enter standard weekly hours from 1 to 168",
    ),
    half_day_hours_threshold: decimal.refine(
      (v) => Number(v) > 0 && Number(v) <= 24,
      "Enter half-day hours from 0.5 to 24",
    ),
    max_hours_per_day: decimal.refine(
      (v) => Number(v) > 0 && Number(v) <= 24,
      "Enter a daily cap from 1 to 24 hours",
    ),
    max_hours_per_week: decimal.refine(
      (v) => Number(v) >= 0 && Number(v) <= 168,
      "Enter 0 (no weekly cap) or a limit up to 168 hours",
    ),
    max_hours_enforcement: z.enum(["hard_block", "admin_override"]),
    overtime_calculation_mode: z.enum(["daily", "weekly", "both"]),
    overtime_multiplier: decimal.refine(
      (v) => Number(v) >= 1 && Number(v) <= 5,
      "Enter a multiplier from 1.0 to 5.0",
    ),
    weekend_overtime_multiplier: decimal.refine(
      (v) => Number(v) >= 1 && Number(v) <= 5,
      "Enter a multiplier from 1.0 to 5.0",
    ),
    team_lead_approval: z.boolean(),
    require_timesheet_approval_for_payroll: z.boolean(),
    proration_strategy: z.enum([
      "NONE",
      "CALENDAR_DAYS",
      "SCHEDULED_WORKING_DAYS",
      "FIXED_DIVISOR",
      "SCHEDULED_WORKING_HOURS",
    ]),
    enable_advanced_pay_models: z.boolean(),
    enable_statutory_payroll: z.boolean(),
  })
  .superRefine((v, ctx) => {
    const stdDay = Number(v.standard_hours_per_day);
    const stdWeek = Number(v.standard_hours_per_week);
    const halfDay = Number(v.half_day_hours_threshold);
    const maxDay = Number(v.max_hours_per_day);
    const maxWeek = Number(v.max_hours_per_week);
    if (Number.isFinite(halfDay) && Number.isFinite(stdDay) && halfDay > stdDay) {
      ctx.addIssue({
        code: "custom",
        path: ["half_day_hours_threshold"],
        message: "Half-day threshold cannot exceed standard hours per day",
      });
    }
    if (Number.isFinite(maxDay) && Number.isFinite(stdDay) && maxDay < stdDay) {
      ctx.addIssue({
        code: "custom",
        path: ["max_hours_per_day"],
        message: "Maximum hours per day must be at least standard hours per day",
      });
    }
    if (
      Number.isFinite(maxWeek) &&
      maxWeek > 0 &&
      Number.isFinite(stdWeek) &&
      maxWeek < stdWeek
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["max_hours_per_week"],
        message:
          "Maximum weekly hours must be at least standard hours per week (or 0 to disable)",
      });
    }
  });
export type WorkforceForm = z.infer<typeof workforceSchema>;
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
  ).refine(
    (v) => Math.abs(Number(v) * 1000 - Math.round(Number(v) * 1000)) < 1e-7,
    "Use at most 3 decimal places",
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
export function profileDefaults(org: Organization): ProfileForm {
  const base = organizationPayload(org);
  const meta = org.meta_json ?? {};
  const address = readAddressComponents(meta);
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
    address_line1: address.address_line1 ?? "",
    address_line2: address.address_line2 ?? "",
    city: address.city ?? "",
    emirate: address.emirate ?? address.state ?? "",
    postal_code: address.postal_code ?? "",
    vat_registered: meta.vat_registered === true,
    is_composition: meta.is_composition === true,
    state_code: address.state_code ?? "",
    legal_entity_type: profileMetadataText(meta, "legal_entity_type", "LLC"),
    billing_email: profileMetadataText(meta, "billing_email"),
    country: normalizeProfileCountry(
      profileMetadataText(meta, "country", address.country ?? ""),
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
  const addressMerged = mergeAddressMeta(
    metadata,
    {
      address_line1,
      address_line2,
      city,
      emirate,
      state_code: resolvedStateCode,
      postal_code,
      country: normalizedCountry,
    },
    v.address,
    { stateKey: "emirate" },
  );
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
    address: addressMerged.address,
    phone,
    meta_json: addressMerged.meta_json,
    ...(timezoneChanged ? { timezone: zone } : {}),
  };
}
export function preferencesDefaults(org: Organization): PreferencesForm {
  const body = organizationPayload(org);
  const jurisdiction = orgTaxJurisdiction(org);
  const rawMeta = org.meta_json ?? {};
  const fiscalMonth =
    typeof org.fiscal_year_start_month === "number" && org.fiscal_year_start_month > 0
      ? org.fiscal_year_start_month
      : jurisdiction === "india"
        ? 4
        : 1;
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
    fiscal_year_start_month: String(fiscalMonth),
    auto_reminders: Boolean(rawMeta.auto_reminders ?? true),
    terms_conditions: String(rawMeta.terms_conditions ?? ""),
    invoice_notes_template: String(rawMeta.invoice_notes_template ?? ""),
    round_off_policy: String(rawMeta.round_off_policy ?? "exact"),
    default_receipt_size: (["thermal_80mm", "thermal_58mm", "a5", "a4"].includes(
      String(rawMeta.default_receipt_size ?? ""),
    )
      ? String(rawMeta.default_receipt_size)
      : "a4") as PreferencesForm["default_receipt_size"],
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
      auto_reminders: v.auto_reminders ?? true,
      terms_conditions: v.terms_conditions ?? "",
      invoice_notes_template: v.invoice_notes_template ?? "",
      round_off_policy: v.round_off_policy ?? "exact",
      default_receipt_size: v.default_receipt_size ?? "a4",
    },
  };
}

export function workforceDefaults(org: Organization): WorkforceForm {
  const jurisdiction = orgTaxJurisdiction(org);
  const rawMeta = org.meta_json ?? {};
  const defaultWorkWeek =
    jurisdiction === "uae"
      ? "sun_thu"
      : jurisdiction === "india"
        ? "mon_sat"
        : "mon_fri";
  const rawSchedule =
    typeof rawMeta.work_week_schedule === "string" &&
    ["mon_fri", "sun_thu", "mon_sat", "sun_fri", "custom"].includes(
      rawMeta.work_week_schedule,
    )
      ? (rawMeta.work_week_schedule as WorkforceForm["work_week_schedule"])
      : defaultWorkWeek;
  const preset =
    rawSchedule === "custom"
      ? WORK_WEEK_PRESETS.mon_fri
      : WORK_WEEK_PRESETS[rawSchedule];
  const rawDays = Array.isArray(rawMeta.work_days_of_week)
    ? [...new Set(rawMeta.work_days_of_week.filter((d): d is number => typeof d === "number" && Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b)
    : [];
  const workDays = rawDays.length > 0 ? rawDays : [...preset.days];
  const weekStartDay: "0" | "6" =
    rawMeta.week_start_day === 6 || rawMeta.week_start_day === "6"
      ? "6"
      : rawMeta.week_start_day === 0 || rawMeta.week_start_day === "0"
        ? "0"
        : preset.weekStartDay;
  const rawStdDay = rawMeta.standard_hours_per_day;
  const stdDayText =
    typeof rawStdDay === "number" || typeof rawStdDay === "string"
      ? String(rawStdDay)
      : "8";
  const parsedStdDay = Number(stdDayText);
  const defaultWeekly =
    Number.isFinite(parsedStdDay) && parsedStdDay > 0
      ? String(workDays.length * parsedStdDay)
      : "40";
  const stdWeekText =
    rawMeta.standard_hours_per_week != null
      ? String(rawMeta.standard_hours_per_week)
      : defaultWeekly;
  const halfDayText =
    rawMeta.half_day_hours_threshold != null
      ? String(rawMeta.half_day_hours_threshold)
      : Number.isFinite(parsedStdDay) && parsedStdDay > 0
        ? String(Math.round((parsedStdDay / 2) * 100) / 100)
        : "4";
  const maxDayText =
    rawMeta.max_hours_per_day != null ? String(rawMeta.max_hours_per_day) : "24";
  const maxWeekText =
    rawMeta.max_hours_per_week != null
      ? String(rawMeta.max_hours_per_week)
      : "0";
  const enforcement: "hard_block" | "admin_override" =
    rawMeta.max_hours_enforcement === "admin_override"
      ? "admin_override"
      : "hard_block";
  const otMode: "daily" | "weekly" | "both" =
    rawMeta.overtime_calculation_mode === "weekly" ||
    rawMeta.overtime_calculation_mode === "both"
      ? rawMeta.overtime_calculation_mode
      : "daily";
  const otMult = String(rawMeta.overtime_multiplier ?? "1.5");
  const weekendOtMult = String(
    rawMeta.weekend_overtime_multiplier ?? otMult,
  );

  return {
    work_week_schedule: rawSchedule,
    week_start_day: weekStartDay,
    work_days_of_week: workDays,
    allow_rest_day_logging: Boolean(rawMeta.allow_rest_day_logging ?? true),
    standard_hours_per_day: stdDayText,
    standard_hours_per_week: stdWeekText,
    half_day_hours_threshold: halfDayText,
    max_hours_per_day: maxDayText,
    max_hours_per_week: maxWeekText,
    max_hours_enforcement: enforcement,
    overtime_calculation_mode: otMode,
    overtime_multiplier: otMult,
    weekend_overtime_multiplier: weekendOtMult,
    team_lead_approval: Boolean(rawMeta.team_lead_approval ?? false),
    require_timesheet_approval_for_payroll: Boolean(
      rawMeta.require_timesheet_approval_for_payroll ?? false,
    ),
    proration_strategy: (["NONE", "CALENDAR_DAYS", "SCHEDULED_WORKING_DAYS", "FIXED_DIVISOR", "SCHEDULED_WORKING_HOURS"].includes(
      String(rawMeta.proration_strategy ?? ""),
    )
      ? rawMeta.proration_strategy
      : "NONE") as WorkforceForm["proration_strategy"],
    enable_advanced_pay_models: Boolean(
      rawMeta.enable_advanced_pay_models ?? false,
    ),
    enable_statutory_payroll: Boolean(
      rawMeta.enable_statutory_payroll ?? false,
    ),
  };
}

export function workforcePatch(v: WorkforceForm): Partial<OrganizationPayload> {
  return {
    meta_json: {
      work_week_schedule: v.work_week_schedule,
      week_start_day: Number(v.week_start_day),
      work_days_of_week: [...v.work_days_of_week].sort((a, b) => a - b),
      allow_rest_day_logging: v.allow_rest_day_logging,
      standard_hours_per_day: Number(v.standard_hours_per_day),
      standard_hours_per_week: Number(v.standard_hours_per_week),
      half_day_hours_threshold: Number(v.half_day_hours_threshold),
      max_hours_per_day: Number(v.max_hours_per_day),
      max_hours_per_week: Number(v.max_hours_per_week),
      max_hours_enforcement: v.max_hours_enforcement,
      overtime_calculation_mode: v.overtime_calculation_mode,
      overtime_multiplier: v.overtime_multiplier,
      weekend_overtime_multiplier: v.weekend_overtime_multiplier,
      team_lead_approval: v.team_lead_approval,
      require_timesheet_approval_for_payroll:
        v.require_timesheet_approval_for_payroll,
      enable_advanced_pay_models: v.enable_advanced_pay_models,
      enable_statutory_payroll: v.enable_statutory_payroll,
    },
  };
}
