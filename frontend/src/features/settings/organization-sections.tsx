import {
  defaultDocumentBrand,
  documentBrandStyle,
} from "../../design-system/document-brand-style";
import {
  availablePdfLayoutLabels,
  pdfLayoutLabels,
} from "../documents/templates/pdf-layouts";
import { mapFormError } from "../../auth/form-errors";
import { Link } from "react-router-dom";
import { useMemo, useRef, useState } from "react";
import { useForm, Controller, type Path } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  Image as ImageIcon,
  Stamp,
  PenTool,
  FileText,
  Clock,
  Upload,
  CheckCircle2,
  AlertCircle,
  Check,
} from "lucide-react";
import {
  Badge,
  Button,
  ColorField,
  FormErrorSummary,
  RHFField,
  RHFTextarea,
  RHFBankDetails,
  RHFSelect,
  RHFCheckbox,
  InlineAlert,
  Input,
  buttonVariants,
} from "../../design-system";
import { SettingsCard, SettingsFormActions } from "../../layouts";
import { UnsavedChangesGuard } from "../../layouts/unsaved-changes";
import { useWorkspace } from "../../app/workspace-context";
import { useWorkspaceCapabilities } from "../../app/capabilities";
import { useAuth } from "../../auth/provider";
import { useResourceAction, useTaxes } from "../../api/resource-hooks";
import { settingsApi } from "../../api/settings";
import { ApiError } from "../../api/errors";
import { BrandingPreview } from "./branding-preview";
import { canManage } from "../../auth/permissions";
import { timeZoneOptions } from "../../domain/timezones";
import {
  INDIAN_GST_STATES,
  indianStateCodeForName,
} from "../../domain/sales-tax";
import {
  organizationPayload,
  createProfileSchema,
  orgTaxJurisdiction,
  taxJurisdictionForCountry,
  PROFILE_PHONE_COUNTRY_CODES,
  profileDefaults,
  profilePatch,
  profileTimezone,
  preferencesSchema,
  preferencesDefaults,
  preferencesPatch,
  brandingSchema,
  type ProfileForm,
  type PreferencesForm,
  type BrandingForm,
} from "./schemas";

import { profileCountries } from "./profile-countries";

/* =========================================================================
   1. Profile Section
   ========================================================================= */
const emirates = [
  "Abu Dhabi",
  "Dubai",
  "Sharjah",
  "Ajman",
  "Umm Al Quwain",
  "Ras Al Khaimah",
  "Fujairah",
];

const indianStateOptions = Array.from(
  new Map(
    Object.entries(INDIAN_GST_STATES)
      .filter(([code]) => code !== "28")
      .map(([code, name]) => [name, { code, name }]),
  ).values(),
).sort((a, b) => a.name.localeCompare(b.name));

/** Human labels for the error summary (field paths are the form field names). */
const profileFieldLabels: Record<string, string> = {
  name: "Legal company name",
  display_name: "Workspace display name",
  country: "Country",
  tax_id: "Tax registration number",
  registration_number: "Trade licence / registration number",
  email: "Work email",
  billing_email: "Billing email",
  phone_country_code: "Phone country code",
  phone: "Phone number",
  website: "Website URL",
  address: "Printable address",
  address_line1: "Address line 1",
  address_line2: "Address line 2",
  city: "City",
  emirate: "Emirate / State",
  postal_code: "Postal code",
  tagline: "Tagline / Motto",
  industry: "Industry",
  legal_entity_type: "Legal entity structure",
  founded_year: "Founded year",
  company_size: "Company size",
  date_format: "Date format",
  timezone: "Timezone",
};
const preferencesFieldLabels: Record<string, string> = {
  currency: "Currency symbol or code",
  quote_number_prefix: "Quote prefix",
  next_quote_number: "Next quote number",
  invoice_number_prefix: "Invoice prefix",
  next_invoice_number: "Next invoice number",
  round_off_policy: "Currency round-off policy",
  default_payment_terms: "Default payment terms",
  default_due_days: "Default due days",
  fiscal_year_start_month: "Fiscal year start",
  standard_hours_per_day: "Standard hours per day",
  standard_hours_per_week: "Standard hours per week",
  work_week_schedule: "Work week calendar",
  overtime_multiplier: "Overtime multiplier",
  terms_conditions: "Standard terms & conditions",
  bank_details: "Settlement account",
};
const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

export function ProfileSection() {
  const { store } = useAuth();
  const { context, organization, role } = useWorkspace();
  const taxes = useTaxes();
  const vatEnabled = (taxes.data ?? []).some((tax) => tax.percent > 0);
  const businessDetails = useRef<HTMLDetailsElement>(null);
  const [saved, setSaved] = useState(false);
  const [refreshWarning, setRefreshWarning] = useState("");
  const defaults = useMemo(
    () => profileDefaults(organization),
    [organization],
  );
  const form = useForm<ProfileForm>({
    resolver: zodResolver(createProfileSchema({ vatEnabled })),
    defaultValues: defaults,
  });
  const values = form.watch();
  const jurisdiction = taxJurisdictionForCountry(values.country);
  const isUae = jurisdiction === "uae";
  const isIndia = jurisdiction === "india";
  const vatRequired = isUae && (vatEnabled || values.vat_registered === true);
  const editable = canManage(role);
  const action = useResourceAction((e) =>
    mapFormError(
      e,
      form.setError,
      Object.keys(form.getValues()) as Path<ProfileForm>[],
    ),
  );
  const dirty =
    form.formState.isDirty &&
    Object.keys(form.formState.dirtyFields).some((k) => {
      const current = values[k as keyof ProfileForm];
      const initial = defaults[k as keyof ProfileForm];
      return (current ?? "") !== (initial ?? "");
    });
  // UAE VAT rules depend on the tax rates, so saving waits for them; say why instead of silently disabling.
  const saveBlocked = isUae && (taxes.isPending || taxes.isError);
  const saveBlockedReason = taxes.isPending
    ? "Save is unavailable while tax settings load."
    : "Save is unavailable until tax settings load. Use Retry tax settings.";
  const saveStatus = action.pending
    ? "Saving…"
    : action.error
      ? "Save failed"
      : dirty
        ? saveBlocked
          ? `Unsaved changes. ${saveBlockedReason}`
          : "Unsaved changes"
        : saved
          ? "Saved ✓"
          : "No unsaved changes";
  const countries = profileCountries.some(
    (country) => country.value === values.country,
  )
    ? profileCountries
    : [
        ...profileCountries,
        {
          value: values.country ?? "",
          label: values.country || "Select country",
        },
      ];
  const structuredAddress = !![
    values.address_line1,
    values.address_line2,
    values.city,
    values.emirate,
    values.postal_code,
  ].some((value) => value?.trim());
  const loadedTimezone = profileTimezone(organization);
  const preview = profilePatch(values, organization.meta_json, loadedTimezone);
  const zoneOptions = useMemo(
    () => timeZoneOptions(values.timezone || loadedTimezone),
    [values.timezone, loadedTimezone],
  );

  async function refreshMemberships() {
    try {
      await store.refreshOrgs();
      if (store.isCurrent(context)) setRefreshWarning("");
    } catch {
      if (store.isCurrent(context))
        setRefreshWarning(
          "Profile saved. The workspace list could not refresh; retry refreshing the list without saving again.",
        );
    }
  }

  return (
    <form
      noValidate
      className="organization-profile"
      onSubmit={form.handleSubmit(
        async (v) => {
          if (!editable || action.pending || saveBlocked) return;
          const success = await action.run(
            () =>
              settingsApi.saveOrganization(
                store.api,
                context,
                organizationPayload(
                  organization,
                  profilePatch(v, organization.meta_json, loadedTimezone),
                ),
              ),
            ["organization"],
            "Organization profile saved.",
          );
          if (success && store.isCurrent(context)) {
            form.reset({
              ...v,
              address:
                profilePatch(v, organization.meta_json, loadedTimezone)
                  .address ?? v.address,
            });
            setSaved(true);
            await refreshMemberships();
          }
        },
        (errors) => {
          const hiddenField = (
            [
              "tagline",
              "industry",
              "legal_entity_type",
              "founded_year",
              "company_size",
              "date_format",
              "timezone",
            ] as const
          ).find((key) => errors[key]);
          if (hiddenField && businessDetails.current) {
            businessDetails.current.open = true;
            queueMicrotask(() => form.setFocus(hiddenField));
          }
        },
      )}
    >
      <UnsavedChangesGuard unsaved={dirty} />
      {form.formState.submitCount > 0 && (
        <FormErrorSummary
          errors={form.formState.errors}
          getLabel={(path) => profileFieldLabels[path] ?? path}
        />
      )}
      {!editable && (
        <InlineAlert tone="info">
          Your role can view this profile. An owner or administrator can make
          changes.
        </InlineAlert>
      )}
      {action.error && (
        <InlineAlert tone="error">
          {action.error} Your edits are still here. Correct the fields or retry
          saving.
        </InlineAlert>
      )}
      {refreshWarning && (
        <InlineAlert tone="warning">
          {refreshWarning}
          <Button
            type="button"
            variant="ghost"
            onClick={() => void refreshMemberships()}
          >
            Refresh workspace list
          </Button>
        </InlineAlert>
      )}
      {isUae && taxes.isError && (
        <InlineAlert tone="error">
          Tax settings could not load. Retry to verify the UAE VAT requirements
          before saving.
          <Button
            type="button"
            variant="ghost"
            onClick={() => void taxes.refetch()}
          >
            Retry tax settings
          </Button>
        </InlineAlert>
      )}
      <fieldset
        disabled={!editable || action.pending}
        className="settings-section-stack"
      >
        <SettingsCard
          title="Legal & Tax Registration"
          description="Use the registered business identity printed on invoices and quotes."
          badge={<Badge tone="neutral">Official Identity</Badge>}
        >
          <div className="settings-field-grid">
            <RHFField
              control={form.control}
              name="name"
              label="Legal company name"
              required
              hint="Registered name, including LLC or other legal suffix. Printed on documents."
              inputProps={{
                autoComplete: "organization",
                placeholder: "Registered business name",
              }}
            />
            <RHFField
              control={form.control}
              name="display_name"
              label="Workspace display name"
              hint="Short name for navigation. Falls back to the legal name."
              inputProps={{ placeholder: "Short business name" }}
            />
            <RHFSelect
              control={form.control}
              name="country"
              label="Country"
              required={vatEnabled || values.vat_registered === true}
              options={countries}
            />
            <RHFField
              control={form.control}
              name="tax_id"
              label={
                isUae
                  ? "Tax registration number (TRN)"
                  : isIndia
                    ? "GSTIN"
                    : "Tax registration number"
              }
              required={vatRequired}
              hint={
                isUae
                  ? "15 digits, as issued by the FTA. Required when VAT is enabled."
                  : isIndia
                    ? "15-character GST Identification Number (e.g. 29ABCDE1234F1Z5) printed on tax invoices."
                    : "Tax identifier printed on your documents, if applicable."
              }
              inputProps={{
                inputMode: isUae ? "numeric" : "text",
                placeholder: isUae
                  ? "15-digit TRN"
                  : isIndia
                    ? "15-character GSTIN"
                    : "Tax identifier",
                maxLength: 100,
              }}
            />
            <RHFField
              control={form.control}
              name="registration_number"
              label={
                isIndia
                  ? "CIN / Udyam / Shop Act number"
                  : "Trade licence / registration number"
              }
              hint={
                isIndia
                  ? "Company Identification Number, MSME Udyam, or Shop & Establishment licence."
                  : isUae
                    ? "DED / Free Zone trade licence or commercial register (CR) number."
                    : "Commercial register, licence or CR number"
              }
              inputProps={{
                placeholder: isIndia
                  ? "CIN / Udyam / Licence #"
                  : "Business registration number",
              }}
            />
            <div className="settings-vat-toggle-cell">
              <RHFCheckbox
                control={form.control}
                name="vat_registered"
                label={
                  isIndia ? "GST-registered business" : "VAT-registered business"
                }
              />
              {isIndia && (
                <RHFCheckbox
                  control={form.control}
                  name="is_composition"
                  label="Composition scheme dealer"
                  hint="Issues Bill of Supply and does not collect tax on customer sales."
                />
              )}
              {isUae && vatEnabled && (
                <p className="profile-field-hint">
                  A positive tax rate is configured. A valid TRN is required for
                  this UAE organization.
                </p>
              )}
            </div>
          </div>
        </SettingsCard>
        <SettingsCard
          title="Headquarters & Contact Details"
          description="Public business contacts shown on documents. These fields do not configure email delivery."
        >
          {!values.email?.trim() && !values.billing_email?.trim() && (
            <InlineAlert tone="warning">
              No business contact email is set. Add a work or billing email so
              customers know where to contact you.
            </InlineAlert>
          )}
          <div className="settings-field-grid">
            <RHFField
              control={form.control}
              name="email"
              label="Work email"
              hint="Printed in the document header when supplied."
              inputProps={{
                type: "email",
                autoComplete: "email",
                placeholder: "hello@example.com",
              }}
            />
            <RHFField
              control={form.control}
              name="billing_email"
              label="Billing email"
              hint="Accounts contact stored with the organization."
              inputProps={{
                type: "email",
                placeholder: "accounts@example.com",
              }}
            />
            <div className="profile-phone-group">
              <RHFSelect
                control={form.control}
                name="phone_country_code"
                label="Phone country code"
                options={[
                  { value: "", label: "Full international number" },
                  ...PROFILE_PHONE_COUNTRY_CODES.map((code) => ({
                    value: code,
                    label: code,
                  })),
                ]}
              />
              <RHFField
                control={form.control}
                name="phone"
                label="Phone number"
                hint="Use international format, or choose a country code."
                inputProps={{
                  type: "tel",
                  autoComplete: "tel-national",
                  placeholder: "Phone number",
                }}
              />
            </div>
            <RHFTextarea
              control={form.control}
              name="website"
              label="Website URL"
              hint="Include https:// or http://. The complete URL wraps in this field."
              inputProps={{
                rows: 2,
                inputMode: "url",
                autoComplete: "url",
                spellCheck: false,
                placeholder: "https://example.com",
              }}
            />
          </div>
        </SettingsCard>
        <SettingsCard
          title="Registered Address"
          description="Structured details form the printable address. Existing addresses stay intact until you enter structured details."
        >
          {!structuredAddress && values.address && (
            <RHFTextarea
              control={form.control}
              name="address"
              label="Existing printable address"
              inputProps={{ rows: 3, autoComplete: "street-address" }}
            />
          )}
          {structuredAddress && values.address && (
            <details>
              <summary>Previous printable address</summary>
              <p>{values.address}</p>
            </details>
          )}
          {structuredAddress && values.address && (
            <p className="profile-field-hint">
              Saving replaces the printable address with the structured details
              below. Check the document header preview before saving.
            </p>
          )}
          <div className="settings-field-grid">
            <RHFField
              control={form.control}
              name="address_line1"
              label="Address line 1"
              inputProps={{
                autoComplete: "address-line1",
                placeholder: "Building, street or office",
              }}
            />
            <RHFField
              control={form.control}
              name="address_line2"
              label="Address line 2"
              inputProps={{
                autoComplete: "address-line2",
                placeholder: "Area or district (optional)",
              }}
            />
            <RHFField
              control={form.control}
              name="city"
              label="City"
              inputProps={{
                autoComplete: "address-level2",
                placeholder: "City",
              }}
            />
            {isUae ? (
              <RHFSelect
                control={form.control}
                name="emirate"
                label="Emirate / State"
                options={[
                  { value: "", label: "Select emirate" },
                  ...emirates.map((name) => ({ value: name, label: name })),
                  ...(!emirates.includes(values.emirate ?? "") && values.emirate
                    ? [{ value: values.emirate, label: values.emirate }]
                    : []),
                ]}
              />
            ) : isIndia ? (
              <RHFSelect
                control={form.control}
                name="emirate"
                label="Emirate / State"
                onValueChange={(stateName) => {
                  const code = indianStateCodeForName(stateName);
                  if (code) {
                    form.setValue("state_code", code, { shouldDirty: true });
                  }
                }}
                options={[
                  { value: "", label: "Select state / UT" },
                  ...indianStateOptions.map((st) => ({
                    value: st.name,
                    label: `${st.name} (${st.code})`,
                  })),
                  ...(!indianStateOptions.some(
                    (st) => st.name === (values.emirate ?? ""),
                  ) && values.emirate
                    ? [{ value: values.emirate, label: values.emirate }]
                    : []),
                ]}
              />
            ) : (
              <RHFField
                control={form.control}
                name="emirate"
                label="Emirate / State"
                inputProps={{
                  autoComplete: "address-level1",
                  placeholder: "State or region",
                }}
              />
            )}
            <RHFField
              control={form.control}
              name="postal_code"
              label={isIndia ? "PIN / Postal code" : "Postal code"}
              hint={
                isIndia
                  ? "6-digit Indian PIN code."
                  : isUae
                    ? "Optional; P.O. Box or postal code."
                    : "Optional; leave blank if your address has no postal code."
              }
              inputProps={{
                autoComplete: "postal-code",
                placeholder: isIndia ? "e.g. 560001" : undefined,
              }}
            />
          </div>
        </SettingsCard>
        <SettingsCard
          title="Business Details & Regional Preferences"
          description="Regional timezone, date format, and company profile."
        >
          {organization.timezone?.trim() === "UTC" && (
            <div className="settings-card-tip">
              <Clock className="h-4 w-4 text-warning" aria-hidden="true" />
              <span>
                Your organization timezone is UTC. Set it to match your physical
                operations so daily reports align with your day.
              </span>
            </div>
          )}
          <details
            ref={businessDetails}
            className="profile-section profile-business-details"
          >
            <summary>Business details & regional preferences</summary>
            <div className="settings-field-grid">
              <RHFTextarea
                control={form.control}
                name="tagline"
                label="Tagline / Motto"
                inputProps={{
                  rows: 2,
                  placeholder: "A short description of your business",
                }}
              />
              <RHFField
                control={form.control}
                name="industry"
                label="Industry"
                inputProps={{ placeholder: "e.g. Construction" }}
              />
              <RHFSelect
                control={form.control}
                name="legal_entity_type"
                label="Legal entity structure"
                options={[
                  { value: "LLC", label: "Limited Liability Company (LLC)" },
                  { value: "CORP", label: "Corporation / Inc." },
                  { value: "SOLE_PROP", label: "Sole Proprietorship" },
                  { value: "PARTNERSHIP", label: "General Partnership" },
                  { value: "FREE_ZONE", label: "Free Zone Establishment (FZE)" },
                  { value: "OTHER", label: "Other / Unspecified" },
                  ...(![
                    "LLC",
                    "CORP",
                    "SOLE_PROP",
                    "PARTNERSHIP",
                    "FREE_ZONE",
                    "OTHER",
                  ].includes(values.legal_entity_type ?? "") &&
                  values.legal_entity_type
                    ? [
                        {
                          value: values.legal_entity_type,
                          label: values.legal_entity_type,
                        },
                      ]
                    : []),
                ]}
              />
              <RHFField
                control={form.control}
                name="founded_year"
                label="Founded year"
                inputProps={{ inputMode: "numeric", placeholder: "e.g. 2018" }}
              />
              <RHFField
                control={form.control}
                name="company_size"
                label="Company size"
                inputProps={{ placeholder: "e.g. 25–50 employees" }}
              />
              <RHFSelect
                control={form.control}
                name="date_format"
                label="Date format"
                options={[
                  "DD/MM/YYYY",
                  "MM/DD/YYYY",
                  "YYYY-MM-DD",
                  ...(!["DD/MM/YYYY", "MM/DD/YYYY", "YYYY-MM-DD"].includes(
                    values.date_format ?? "",
                  ) && values.date_format
                    ? [values.date_format]
                    : []),
                ].map((value) => ({ value, label: value }))}
              />
              <RHFSelect
                control={form.control}
                name="timezone"
                label="Timezone"
                hint="Used for today's date, overdue days and daily totals."
                options={zoneOptions}
              />
            </div>
          </details>
        </SettingsCard>
        <SettingsCard
          title="Document Header Preview"
          description="How your legal business name, address, and credentials render on customer-facing documents."
        >
          <section
            className="profile-document-preview"
            aria-label="Document identity preview"
          >
            <h2>Document header preview</h2>
            <strong>{values.name || "Legal company name"}</strong>
            <p>
              {preview.address ||
                "Add a registered address to include it on documents."}
            </p>
            {values.tax_id && (
              <p>
                {isUae
                  ? `TRN: ${values.tax_id}`
                  : isIndia
                    ? `GSTIN: ${values.tax_id}${values.is_composition ? " (Composition Dealer)" : ""}`
                    : `TRN / Tax ID: ${values.tax_id}`}
              </p>
            )}
            {values.email && <p>{values.email}</p>}
          </section>
        </SettingsCard>
      </fieldset>
      <SettingsFormActions
        status={
          <div className="profile-save-status">
            {action.pending ? (
              <Clock aria-hidden="true" />
            ) : saved && !dirty && !action.error ? (
              <CheckCircle2 aria-hidden="true" />
            ) : (
              <span aria-hidden="true" className="profile-status-dot" />
            )}
            <span id="profile-save-status-text">{saveStatus}</span>
          </div>
        }
      >
        {editable && (
          <Button
            type="submit"
            pending={action.pending}
            disabled={!dirty || action.pending || saveBlocked}
            aria-describedby={
              saveBlocked && dirty ? "profile-save-status-text" : undefined
            }
          >
            <Check aria-hidden="true" />
            Save changes
          </Button>
        )}
      </SettingsFormActions>
    </form>
  );
}

/* =========================================================================
   2. Preferences Section
   ========================================================================= */
export function PreferencesSection() {
  const { store } = useAuth();
  const { context, organization, role } = useWorkspace();
  const capabilities = useWorkspaceCapabilities();
  const jurisdiction = orgTaxJurisdiction(organization);
  const isUae = jurisdiction === "uae";
  const isIndia = jurisdiction === "india";
  const defaults = useMemo(
    () => preferencesDefaults(organization),
    [organization],
  );
  const form = useForm<PreferencesForm>({
    resolver: zodResolver(preferencesSchema),
    defaultValues: defaults,
  });
  const values = form.watch();
  const dirty =
    form.formState.isDirty &&
    Object.keys(form.formState.dirtyFields).some((k) => {
      const current = values[k as keyof PreferencesForm];
      const initial = defaults[k as keyof PreferencesForm];
      return (current ?? "") !== (initial ?? "");
    });
  const action = useResourceAction((e) =>
    mapFormError(
      e,
      form.setError,
      Object.keys(form.getValues()) as Path<PreferencesForm>[],
    ),
  );

  return (
    <form
      onSubmit={form.handleSubmit(async (v) => {
        if (
          await action.run(
            () =>
              settingsApi.saveOrganization(
                store.api,
                context,
                organizationPayload(organization, preferencesPatch(v)),
              ),
            ["organization"],
          )
        )
          form.reset(v);
      })}
      className="settings-section-stack"
    >
      <UnsavedChangesGuard unsaved={dirty} />
      {form.formState.submitCount > 0 && (
        <FormErrorSummary
          errors={form.formState.errors}
          getLabel={(path) => preferencesFieldLabels[path] ?? path}
        />
      )}

      <fieldset
        className="settings-section-stack"
        disabled={!canManage(role) || action.pending}
      >
        <SettingsCard
          title="Document Sequences & Currency"
          description="System numbering series and primary transaction currency."
        >
          <div className="space-y-4">
            <div className="settings-field-grid">
              <RHFField
                control={form.control}
                name="currency"
                label="Currency symbol or code"
                hint={
                  isUae
                    ? "Base reporting currency (e.g. AED) across invoices, statements and POS."
                    : isIndia
                      ? "Base reporting currency (e.g. ₹ or INR) across invoices, statements and POS."
                      : "Base financial reporting currency across all projects and invoices."
                }
                inputProps={{
                  placeholder: isUae
                    ? "e.g. AED"
                    : isIndia
                      ? "e.g. ₹ or INR"
                      : "e.g. ₹, AED, $, SAR, €",
                }}
              />
              <RHFSelect
                control={form.control}
                name="round_off_policy"
                label="Currency round-off policy"
                hint="Rounding applied to final line items and invoice totals."
                options={[
                  { value: "exact", label: "Exact standard decimal precision" },
                  {
                    value: "round_nearest",
                    label: "Round off total to nearest integer",
                  },
                  { value: "floor", label: "Round down (floor to whole unit)" },
                ]}
              />
            </div>
            {capabilities.counterOrAccounts && (
              <div className="settings-field-grid">
                <RHFSelect
                  control={form.control}
                  name="default_receipt_size"
                  label="Default retail receipt format"
                  hint="Paper or thermal roll width opened by default after saving a counter sale."
                  options={[
                    { value: "thermal_80mm", label: "80mm Thermal Roll" },
                    { value: "thermal_58mm", label: "58mm Thermal Roll" },
                    { value: "a5", label: "A5 Receipt / Invoice" },
                    { value: "a4", label: "A4 Tax Invoice" },
                  ]}
                />
              </div>
            )}
            {capabilities.quotes && (
              <div className="settings-field-grid">
                <RHFField
                  control={form.control}
                  name="quote_number_prefix"
                  label="Quote prefix"
                  inputProps={{ placeholder: "e.g. Q-" }}
                />
                <RHFField
                  control={form.control}
                  name="next_quote_number"
                  label="Next quote number"
                  inputProps={{ placeholder: "1" }}
                />
              </div>
            )}
            {capabilities.invoices && (
              <div className="settings-field-grid">
                <RHFField
                  control={form.control}
                  name="invoice_number_prefix"
                  label="Invoice prefix"
                  inputProps={{ placeholder: "e.g. INV-" }}
                />
                <RHFField
                  control={form.control}
                  name="next_invoice_number"
                  label="Next invoice number"
                  inputProps={{ placeholder: "1" }}
                />
              </div>
            )}
          </div>
        </SettingsCard>

        <SettingsCard
          title="Operational & Payment Defaults"
          description="Standard payment terms, due days, and weekly working hours."
        >
          <div className="space-y-4">
            <RHFTextarea
              control={form.control}
              name="default_payment_terms"
              label="Default payment terms"
              inputProps={{
                placeholder: "Payment is due within 15 days of invoice date.",
                rows: 2,
              }}
            />
            <div className="settings-field-grid">
              <RHFField
                control={form.control}
                name="default_due_days"
                label="Default due days"
                hint="Days from issue to due date."
                inputProps={{ placeholder: "15" }}
              />
              <RHFSelect
                control={form.control}
                name="fiscal_year_start_month"
                label="Fiscal year start"
                options={Array.from({ length: 12 }, (_, i) => ({
                  value: String(i + 1),
                  label: MONTH_NAMES[i]!,
                }))}
              />
            </div>
            {capabilities.canManageWorkforce && (
              <>
                <div className="settings-field-grid">
                  <RHFField
                    control={form.control}
                    name="standard_hours_per_day"
                    label="Standard hours per day"
                    inputProps={{ placeholder: "8" }}
                  />
                  <RHFField
                    control={form.control}
                    name="standard_hours_per_week"
                    label="Standard hours per week"
                    inputProps={{ placeholder: "40" }}
                  />
                </div>
                <div className="settings-field-grid">
                  <RHFSelect
                    control={form.control}
                    name="work_week_schedule"
                    label="Work week calendar"
                    options={[
                      { value: "mon_fri", label: "Monday – Friday (5 Days)" },
                      {
                        value: "sun_thu",
                        label: "Sunday – Thursday (Gulf 5 Days)",
                      },
                      { value: "mon_sat", label: "Monday – Saturday (6 Days)" },
                    ]}
                  />
                  <RHFSelect
                    control={form.control}
                    name="overtime_multiplier"
                    label="Overtime multiplier"
                    options={[
                      { value: "1.25", label: "1.25x Base Pay" },
                      { value: "1.5", label: "1.50x Standard Overtime" },
                      { value: "2.0", label: "2.00x Double Time / Holiday" },
                    ]}
                  />
                </div>
              </>
            )}
            <RHFTextarea
              control={form.control}
              name="terms_conditions"
              label="Standard terms & conditions"
              hint="Boilerplate legal terms appended to estimates, quotes, and contract sheets."
              inputProps={{
                placeholder:
                  "e.g. 1. Quotations valid for 30 calendar days. 2. Work commences upon signed agreement.",
                rows: 2,
              }}
            />
          </div>
        </SettingsCard>

        <SettingsCard
          title="Settlement account"
          description={
            isUae
              ? "UAE settlement bank account details (IBAN, SWIFT/BIC, Account Name) printed on invoice and statement footers."
              : isIndia
                ? "Indian bank settlement details (Account No., IFSC Code, Bank & Branch) printed on invoices and statements."
                : "Settlement bank accounts printed on payment slips and invoice footers."
          }
        >
          <RHFBankDetails control={form.control} name="bank_details" />
        </SettingsCard>
      </fieldset>

      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}

      <SettingsFormActions
        status={
          action.pending
            ? "Saving…"
            : action.error
              ? "Save failed"
              : dirty
                ? "Unsaved changes"
                : action.notice || "No unsaved changes"
        }
      >
        {canManage(role) && (
          <>
            <Button
              type="submit"
              pending={action.pending}
              disabled={action.pending}
            >
              <Check aria-hidden="true" />
              Save changes
            </Button>
          </>
        )}
      </SettingsFormActions>
    </form>
  );
}

/* =========================================================================
   3. Branding Section
   ========================================================================= */
const BRAND_PRESETS = [
  { label: "Corporate Blue", hex: "0F3284" },
  { label: "Slate Navy", hex: "1E293B" },
  { label: "Royal Indigo", hex: "4F46E5" },
  { label: "Emerald Forest", hex: "059669" },
  { label: "Amber Gold", hex: "D97706" },
  { label: "Crimson Ruby", hex: "DC2626" },
];

const ASSET_META = {
  logo: {
    title: "Company Logo",
    description:
      "Header emblem displayed on quotes, invoices, and client portal.",
    specs: "PNG, SVG or JPG (min 400px wide, transparent bg recommended)",
    icon: ImageIcon,
  },
  stamp: {
    title: "Official Seal / Stamp",
    description:
      "Applied to signed letters, approved estimates, and milestone receipts.",
    specs: "Transparent PNG circular or rectangular seal",
    icon: Stamp,
  },
  signature: {
    title: "Authorized Signature",
    description:
      "Digital sign-off on formal invoices and commercial proposals.",
    specs: "Transparent PNG signature stroke (min 300px wide)",
    icon: PenTool,
  },
  letterhead: {
    title: "A4 Letterhead Template",
    description: "Background graphic for formal correspondence and reports.",
    specs: "A4 proportions (210×297mm), PNG or PDF format",
    icon: FileText,
  },
} as const;

export function BrandingSection() {
  const { store } = useAuth();
  const { context, organization, role, modules } = useWorkspace();
  const capabilities = useWorkspaceCapabilities();

  const defaults = useMemo(
    () => ({
      name_arabic: String(organization.name_arabic ?? ""),
      brand_color: organization.brand_color ?? "0F3284",
      default_pdf_template: (typeof organization.default_pdf_template ===
        "string" &&
      [
        "letterhead",
        "modern",
        "classic_corporate",
        "construction_subcontractor",
        "creative_studio",
        "compact_clean",
      ].includes(organization.default_pdf_template)
        ? organization.default_pdf_template
        : "letterhead") as BrandingForm["default_pdf_template"],
    }),
    [organization],
  );

  const form = useForm<BrandingForm>({
    resolver: zodResolver(brandingSchema),
    defaultValues: defaults,
  });

  const values = form.watch();
  const pageLayout = values.default_pdf_template;
  const currentColor =
    values.brand_color || defaultDocumentBrand.slice(1);
  const normalizedHex = currentColor.startsWith("#")
    ? currentColor
    : `#${currentColor}`;

  const dirty =
    form.formState.isDirty &&
    Object.keys(form.formState.dirtyFields).some((k) => {
      const current = values[k as keyof BrandingForm];
      const initial = defaults[k as keyof BrandingForm];
      return (current ?? "") !== (initial ?? "");
    });

  const action = useResourceAction((e) =>
    mapFormError(
      e,
      form.setError,
      Object.keys(form.getValues()) as Path<BrandingForm>[],
    ),
  );

  return (
    <form
      onSubmit={form.handleSubmit(async (v) => {
        if (
          await action.run(
            () =>
              settingsApi.saveOrganization(
                store.api,
                context,
                organizationPayload(organization, {
                  ...v,
                  brand_color: v.brand_color.replace(/^#/, ""),
                }),
              ),
            ["organization"],
          )
        )
          form.reset(v);
      })}
      className="settings-section-stack"
    >
      <UnsavedChangesGuard unsaved={dirty} />

      <div className="settings-section-stack">
        <SettingsCard
          title="Brand Appearance"
          description="Color accents and presentation styling for PDF documents."
        >
          <div className="space-y-6">
            <div className="settings-field-grid">
              <RHFField
                control={form.control}
                name="name_arabic"
                label="Company name (Arabic)"
                hint="Printed alongside English title in bilingual document templates."
                inputProps={{ placeholder: "e.g. شركة أوج الهندسية للمقاولات" }}
              />

              <RHFSelect
                control={form.control}
                name="default_pdf_template"
                label="Default PDF template"
                hint={
                  pdfLayoutLabels.find((layout) => layout.id === pageLayout)
                    ?.description
                }
                options={availablePdfLayoutLabels(
                  { modules, organization, role },
                  defaults.default_pdf_template,
                ).map((layout) => ({
                  value: layout.id,
                  label: layout.label,
                }))}
              />
            </div>

            {/* The brand colour is stored without "#" (as before); the shared colour field works in #RRGGBB. */}
            <div className="settings-brand-picker">
              <Controller
                control={form.control}
                name="brand_color"
                render={({ field, fieldState }) => (
                  <ColorField
                    label="Brand accent color"
                    value={field.value}
                    swatches={BRAND_PRESETS.map((preset) => `#${preset.hex}`)}
                    name={field.name}
                    ref={field.ref}
                    onBlur={field.onBlur}
                    error={fieldState.error?.message}
                    onChange={(hex) => field.onChange(hex.replace(/^#/, ""))}
                  />
                )}
              />

              {/* Live Preview Sample */}
              <div className="settings-brand-sample">
                <span className="text-muted">Document preview:</span>
                <span
                  className="settings-brand-badge"
                  style={documentBrandStyle(normalizedHex, "badge")}
                >
                  PAID
                </span>
                <strong style={documentBrandStyle(normalizedHex, "text")}>
                  #INV-2024-001
                </strong>
              </div>
            </div>
          </div>
        </SettingsCard>

        {(capabilities.quotes ||
          capabilities.invoices ||
          capabilities.letters) && (
          <SettingsCard
            title="Document templates"
            description="Choose how your quotes, invoices, and letters look, and which design new documents start from."
          >
            <div>
              <Link
                to={`/org/${context.orgId}/documents/templates`}
                className={buttonVariants({ variant: "secondary" })}
              >
                Document templates
              </Link>
            </div>
          </SettingsCard>
        )}

        <SettingsCard
          title="Official Document Assets"
          description="Vector logos, stamp seals, and signatures stamped on documents."
        >
          <div className="settings-asset-grid">
            {(["logo", "stamp", "signature", "letterhead"] as const).map(
              (asset) => {
                const meta = ASSET_META[asset];
                const Icon = meta.icon;
                const hasAsset = Boolean(organization[`${asset}_url`]);

                return (
                  <div key={asset} className="settings-item-row settings-asset">
                    <div className="settings-asset-heading">
                      <div className="settings-inline-actions">
                        <span className="settings-module-icon">
                          <Icon aria-hidden="true" />
                        </span>
                        <h3>{meta.title}</h3>
                      </div>
                      {hasAsset ? (
                        <Badge tone="success">
                          <CheckCircle2 aria-hidden="true" />
                          Saved
                        </Badge>
                      ) : (
                        <Badge>
                          <AlertCircle aria-hidden="true" />
                          Empty
                        </Badge>
                      )}
                    </div>

                    <div className="settings-asset-preview">
                      {hasAsset ? (
                        <BrandingPreview asset={asset} />
                      ) : (
                        <div className="settings-asset-empty">
                          <Icon aria-hidden="true" />
                          <span>No file</span>
                        </div>
                      )}
                    </div>

                    <div className="settings-toolbar">
                      <span className="settings-muted">Max 5 MB</span>
                      {canManage(role) && (
                        <label
                          className={buttonVariants({
                            variant: "secondary",
                            size: "sm",
                          })}
                        >
                          <Upload aria-hidden="true" />
                          {hasAsset ? "Replace" : "Upload"}
                          <Input
                            type="file"
                            aria-label={`Upload ${asset}`}
                            accept="image/png,image/jpeg,image/webp,image/gif,application/pdf"
                            disabled={action.pending}
                            className="settings-sr-only"
                            onChange={(event) => {
                              const file = event.target.files?.[0];
                              event.target.value = "";
                              if (!file) return;
                              void action.run(
                                async () => {
                                  if (
                                    !file.size ||
                                    file.size > 5 * 1024 * 1024 ||
                                    ![
                                      "image/png",
                                      "image/jpeg",
                                      "image/webp",
                                      "image/gif",
                                      "application/pdf",
                                    ].includes(file.type)
                                  )
                                    throw new ApiError(
                                      422,
                                      "Choose a nonempty image or PDF file up to 5 MB.",
                                    );
                                  await settingsApi.uploadBranding(
                                    store.api,
                                    context,
                                    asset,
                                    file,
                                  );
                                },
                                ["organization"],
                                "Uploaded.",
                              );
                            }}
                          />
                        </label>
                      )}
                    </div>
                  </div>
                );
              },
            )}
          </div>
        </SettingsCard>
      </div>

      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}

      <SettingsFormActions
        status={
          action.pending ? (
            "Saving…"
          ) : action.error ? (
            "Save failed"
          ) : dirty ? (
            action.notice === "Uploaded." ? (
              <>
                <span>Uploaded.</span>
                <span>Unsaved changes</span>
              </>
            ) : (
              "Unsaved changes"
            )
          ) : (
            action.notice || "No unsaved changes"
          )
        }
      >
        {canManage(role) && (
          <>
            <Button
              type="submit"
              pending={action.pending}
              disabled={action.pending}
            >
              <Check aria-hidden="true" />
              Save changes
            </Button>
          </>
        )}
      </SettingsFormActions>
    </form>
  );
}
