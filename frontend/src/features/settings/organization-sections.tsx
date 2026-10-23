import { mapFormError } from "../../auth/form-errors";
import { useRef, useState } from "react";
import { useForm, Controller, type Path } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  Palette,
  Image as ImageIcon,
  Stamp,
  PenTool,
  FileText,
  Hash,
  Clock,
  Landmark,
  Upload,
  CheckCircle2,
  AlertCircle,
  Check,
} from "lucide-react";
import {
  Button,
  RHFField,
  RHFTextarea,
  RHFBankDetails,
  RHFSelect,
  RHFCheckbox,
  InlineAlert,
  Input,
} from "../../design-system";
import { UnsavedChangesGuard } from "../../layouts/unsaved-changes";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { useResourceAction, useTaxes } from "../../api/resource-hooks";
import { settingsApi } from "../../api/settings";
import { ApiError } from "../../api/errors";
import { BrandingPreview } from "./branding-preview";
import { canManage } from "../../auth/permissions";
import { cn } from "../../design-system/utils";
import {
  organizationPayload,
  createProfileSchema,
  normalizeProfileCountry,
  PROFILE_PHONE_COUNTRY_CODES,
  profileDefaults,
  profilePatch,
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

export function ProfileSection() {
  const { store } = useAuth();
  const { context, organization, role } = useWorkspace();
  const taxes = useTaxes();
  const vatEnabled = (taxes.data ?? []).some((tax) => tax.percent > 0);
  const businessDetails = useRef<HTMLDetailsElement>(null);
  const [saved, setSaved] = useState(false);
  const [refreshWarning, setRefreshWarning] = useState("");
  const form = useForm<ProfileForm>({
    resolver: zodResolver(createProfileSchema({ vatEnabled })),
    defaultValues: profileDefaults(organization),
  });
  const values = form.watch();
  const isUae = normalizeProfileCountry(values.country ?? "") === "AE";
  const vatRequired = isUae && (vatEnabled || values.vat_registered === true);
  const editable = canManage(role);
  const action = useResourceAction((e) =>
    mapFormError(
      e,
      form.setError,
      Object.keys(form.getValues()) as Path<ProfileForm>[],
    ),
  );
  const dirty = form.formState.isDirty;
  const saveStatus = action.pending
    ? "Saving…"
    : action.error
      ? "Save failed"
      : dirty
        ? "Unsaved changes"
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
  const preview = profilePatch(values, organization.meta_json);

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
          if (
            !editable ||
            action.pending ||
            (isUae && (taxes.isPending || taxes.isError))
          )
            return;
          const success = await action.run(
            () =>
              settingsApi.saveOrganization(
                store.api,
                context,
                organizationPayload(
                  organization,
                  profilePatch(v, organization.meta_json),
                ),
              ),
            ["organization"],
            "Organization profile saved.",
          );
          if (success && store.isCurrent(context)) {
            form.reset({
              ...v,
              address:
                profilePatch(v, organization.meta_json).address ?? v.address,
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
      <div className="profile-commandbar">
        <div
          className="profile-save-status"
          role="status"
          aria-live="polite"
          aria-atomic="true"
        >
          {action.pending ? (
            <Clock aria-hidden="true" />
          ) : saved && !dirty && !action.error ? (
            <CheckCircle2 aria-hidden="true" />
          ) : (
            <span aria-hidden="true" className="profile-status-dot" />
          )}
          <span>{saveStatus}</span>
        </div>
        {editable && (
          <Button
            type="submit"
            pending={action.pending}
            disabled={
              !dirty ||
              action.pending ||
              (isUae && (taxes.isPending || taxes.isError))
            }
          >
            <Check aria-hidden="true" />
            Save changes
          </Button>
        )}
      </div>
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
        className="profile-sections"
      >
        <section
          className="profile-section"
          aria-labelledby="profile-identity-heading"
        >
          <div className="profile-section-heading">
            <h2 id="profile-identity-heading">Identity & tax registration</h2>
            <p>
              Use the registered business identity printed on invoices and
              quotes.
            </p>
          </div>
          <div className="profile-field-grid">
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
                  : "Tax registration number"
              }
              required={vatRequired}
              hint={
                isUae
                  ? "15 digits, as issued by the FTA. Required when VAT is enabled."
                  : "Tax identifier printed on your documents, if applicable."
              }
              inputProps={{
                inputMode: isUae ? "numeric" : "text",
                placeholder: isUae ? "15-digit TRN" : "Tax identifier",
                maxLength: 100,
              }}
            />
            <div className="profile-field-full">
              <RHFCheckbox
                control={form.control}
                name="vat_registered"
                label="VAT-registered business"
              />
              {isUae && vatEnabled && (
                <p className="profile-field-hint">
                  A positive tax rate is configured. A valid TRN is required for
                  this UAE organization.
                </p>
              )}
            </div>
            <RHFField
              control={form.control}
              name="registration_number"
              label="Trade licence / registration number"
              inputProps={{ placeholder: "Business registration number" }}
            />
          </div>
        </section>
        <section
          className="profile-section"
          aria-labelledby="profile-contact-heading"
        >
          <div className="profile-section-heading">
            <h2 id="profile-contact-heading">Contact details</h2>
            <p>
              Public business contacts shown on documents. These fields do not
              configure email delivery.
            </p>
          </div>
          {!values.email?.trim() && !values.billing_email?.trim() && (
            <InlineAlert tone="warning">
              No business contact email is set. Add a work or billing email so
              customers know where to contact you.
            </InlineAlert>
          )}
          <div className="profile-field-grid">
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
        </section>
        <section
          className="profile-section"
          aria-labelledby="profile-address-heading"
        >
          <div className="profile-section-heading">
            <h2 id="profile-address-heading">Registered address</h2>
            <p>
              Structured details form the printable address. Existing addresses
              stay intact until you enter structured details.
            </p>
          </div>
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
          <div className="profile-address-grid">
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
              label="Postal code"
              hint="Optional; leave blank if your address has no postal code."
              inputProps={{ autoComplete: "postal-code" }}
            />
          </div>
        </section>
        <details
          ref={businessDetails}
          className="profile-section profile-business-details"
        >
          <summary>Business details & regional preferences</summary>
          <div className="profile-field-grid">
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
              options={[
                ...new Set([
                  "UTC",
                  "Asia/Dubai",
                  "Asia/Riyadh",
                  "Asia/Kolkata",
                  "Europe/London",
                  "America/New_York",
                  values.timezone || "UTC",
                ]),
              ].map((value) => ({ value, label: value }))}
            />
          </div>
        </details>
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
          {values.tax_id && <p>TRN / Tax ID: {values.tax_id}</p>}
          {values.email && <p>{values.email}</p>}
        </section>
      </fieldset>
    </form>
  );
}

/* =========================================================================
   2. Preferences Section
   ========================================================================= */
export function PreferencesSection() {
  const { store } = useAuth();
  const { context, organization, role } = useWorkspace();
  const form = useForm<PreferencesForm>({
    resolver: zodResolver(preferencesSchema),
    defaultValues: preferencesDefaults(organization),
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
      className="space-y-6"
    >
      <UnsavedChangesGuard unsaved={form.formState.isDirty} />

      <fieldset
        className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start"
        disabled={!canManage(role) || action.pending}
      >
        {/* Left Column: Sequences & Currency */}
        <section className="bg-surface rounded-2xl border border-border/80 p-6 shadow-xs space-y-4">
          <div className="flex items-center gap-2.5 pb-2 border-b border-border/60">
            <div className="h-8 w-8 rounded-lg bg-primary/10 flex items-center justify-center text-primary">
              <Hash className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-text-primary">
                Document Sequences & Currency
              </h2>
              <p className="text-xs text-text-tertiary">
                System numbering series and primary transaction currency.
              </p>
            </div>
          </div>

          <div className="space-y-4">
            <RHFField
              control={form.control}
              name="currency"
              label="Currency symbol or code"
              hint="Base financial reporting currency across all projects and invoices."
              inputProps={{ placeholder: "e.g. ₹, AED, $, SAR, €" }}
            />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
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
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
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
            <RHFSelect
              control={form.control}
              name="round_off_policy"
              label="Currency round-off policy"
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
        </section>

        {/* Right Column: Operational Defaults + Bank Details */}
        <div className="space-y-6">
          <section className="bg-surface rounded-2xl border border-border/80 p-6 shadow-xs space-y-4">
            <div className="flex items-center gap-2.5 pb-2 border-b border-border/60">
              <div className="h-8 w-8 rounded-lg bg-info/10 flex items-center justify-center text-info">
                <Clock className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-text-primary">
                  Operational & Payment Defaults
                </h2>
                <p className="text-xs text-text-tertiary">
                  Standard payment terms, due days, and weekly working hours.
                </p>
              </div>
            </div>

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
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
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
                    label: new Date(2020, i, 1).toLocaleString("en", {
                      month: "long",
                    }),
                  }))}
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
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
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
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
          </section>

          <section className="bg-surface rounded-2xl border border-border/80 p-6 shadow-xs space-y-4">
            <div className="flex items-center gap-2.5 pb-2 border-b border-border/60">
              <div className="h-8 w-8 rounded-lg bg-success/10 flex items-center justify-center text-success">
                <Landmark className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-text-primary">
                  Bank & Wire Details
                </h2>
                <p className="text-xs text-text-tertiary">
                  Settlement bank accounts printed on payment slips and invoice
                  footers.
                </p>
              </div>
            </div>

            <RHFBankDetails control={form.control} name="bank_details" />
          </section>
        </div>
      </fieldset>

      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      {action.notice && (
        <InlineAlert tone="success">{action.notice}</InlineAlert>
      )}

      {canManage(role) && (
        <div className="flex items-center justify-end gap-3 pt-3 border-t border-border/60">
          <Button type="submit" pending={action.pending} className="gap-1.5">
            <Check className="h-4 w-4" />
            Save changes
          </Button>
        </div>
      )}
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
  const { context, organization, role } = useWorkspace();
  const colorInputRef = useRef<HTMLInputElement>(null);

  const form = useForm<BrandingForm>({
    resolver: zodResolver(brandingSchema),
    defaultValues: {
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
    },
  });

  const currentColor = form.watch("brand_color") || "0F3284";
  const normalizedHex = currentColor.startsWith("#")
    ? currentColor
    : `#${currentColor}`;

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
      className="space-y-6"
    >
      <UnsavedChangesGuard unsaved={form.formState.isDirty} />

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        {/* Left Column: Brand Appearance */}
        <section className="bg-surface rounded-2xl border border-border/80 p-6 shadow-xs space-y-5">
          <div className="flex items-center gap-2.5 pb-2 border-b border-border/60">
            <div className="h-8 w-8 rounded-lg bg-primary/10 flex items-center justify-center text-primary">
              <Palette className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-text-primary">
                Brand Appearance
              </h2>
              <p className="text-xs text-text-tertiary">
                Color accents and presentation styling for PDF documents.
              </p>
            </div>
          </div>

          <div className="space-y-4">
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
              options={[
                { value: "letterhead", label: "Letterhead (image-based)" },
                { value: "modern", label: "Modern (clean data-driven)" },
                {
                  value: "classic_corporate",
                  label: "Classic Corporate (formal & boxed)",
                },
                {
                  value: "construction_subcontractor",
                  label: "Construction & Subcontractor (AEC)",
                },
                {
                  value: "creative_studio",
                  label: "Creative Studio (agency & consulting)",
                },
                {
                  value: "compact_clean",
                  label: "Compact Clean (1-page high-density)",
                },
              ]}
            />

            {/* Brand Color Picker & Swatches */}
            <div className="pt-3 border-t border-border/40 space-y-3">
              <label className="text-xs font-medium text-text-primary block">
                Brand Accent Color
              </label>
              <div className="flex flex-wrap items-center gap-3">
                {/* Visual Swatch Trigger */}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => colorInputRef.current?.click()}
                    className="h-9 w-9 rounded-xl border border-border/80 shadow-xs transition-transform hover:scale-105 active:scale-95 cursor-pointer relative overflow-hidden"
                    style={{ backgroundColor: normalizedHex }}
                    aria-label="Choose color from palette"
                    title="Click to open color picker"
                  />
                  <input
                    ref={colorInputRef}
                    type="color"
                    value={
                      /^#[0-9a-f]{6}$/i.test(normalizedHex)
                        ? normalizedHex
                        : "#0F3284"
                    }
                    onChange={(e) =>
                      form.setValue(
                        "brand_color",
                        e.target.value.replace(/^#/, ""),
                        { shouldDirty: true },
                      )
                    }
                    className="sr-only"
                  />
                  <Controller
                    control={form.control}
                    name="brand_color"
                    render={({ field }) => (
                      <div className="relative w-28">
                        <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-text-tertiary font-mono text-xs">
                          #
                        </span>
                        <Input
                          {...field}
                          value={field.value.replace(/^#/, "")}
                          onChange={(e) =>
                            field.onChange(e.target.value.replace(/^#/, ""))
                          }
                          className="pl-6 font-mono text-xs uppercase h-9"
                          placeholder="0F3284"
                        />
                      </div>
                    )}
                  />
                </div>

                {/* Color Presets */}
                <div className="flex items-center gap-1.5 flex-wrap">
                  {BRAND_PRESETS.map((p) => (
                    <button
                      key={p.hex}
                      type="button"
                      onClick={() =>
                        form.setValue("brand_color", p.hex, {
                          shouldDirty: true,
                        })
                      }
                      title={p.label}
                      className={cn(
                        "h-6 w-6 rounded-full border transition-transform hover:scale-110",
                        currentColor.toUpperCase() === p.hex.toUpperCase()
                          ? "border-text-primary ring-2 ring-primary/40 scale-110"
                          : "border-black/10 hover:border-black/30",
                      )}
                      style={{ backgroundColor: `#${p.hex}` }}
                    />
                  ))}
                </div>
              </div>

              {/* Live Preview Sample */}
              <div className="flex items-center gap-2 px-3 py-2 rounded-xl border border-border/60 bg-surface-subtle/50 text-xs mt-2">
                <span className="text-text-tertiary">Document preview:</span>
                <span
                  className="px-2 py-0.5 rounded-md text-[11px] font-semibold text-white shadow-xs"
                  style={{ backgroundColor: normalizedHex }}
                >
                  PAID
                </span>
                <span
                  className="font-semibold text-xs"
                  style={{ color: normalizedHex }}
                >
                  #INV-2024-001
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* Right Column: Official Assets 2x2 Grid */}
        <section className="bg-surface rounded-2xl border border-border/80 p-6 shadow-xs space-y-4">
          <div className="flex items-center gap-2.5 pb-2 border-b border-border/60">
            <div className="h-8 w-8 rounded-lg bg-info/10 flex items-center justify-center text-info">
              <ImageIcon className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-text-primary">
                Official Document Assets
              </h2>
              <p className="text-xs text-text-tertiary">
                Vector logos, stamp seals, and signatures stamped on documents.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {(["logo", "stamp", "signature", "letterhead"] as const).map(
              (asset) => {
                const meta = ASSET_META[asset];
                const Icon = meta.icon;
                const hasAsset = Boolean(organization[`${asset}_url`]);

                return (
                  <div
                    key={asset}
                    className="rounded-xl border border-border/80 bg-surface p-3.5 flex flex-col justify-between space-y-2.5 transition-colors hover:border-border"
                  >
                    <div className="flex items-start justify-between gap-1.5">
                      <div className="flex items-center gap-2 min-w-0">
                        <div className="h-6 w-6 rounded-md bg-surface-subtle flex items-center justify-center text-text-secondary shrink-0">
                          <Icon className="h-3.5 w-3.5" />
                        </div>
                        <h3 className="text-xs font-semibold text-text-primary truncate">
                          {meta.title}
                        </h3>
                      </div>
                      {hasAsset ? (
                        <span className="inline-flex items-center gap-0.5 rounded-full bg-success/10 px-1.5 py-0.5 text-[9px] font-medium text-success shrink-0">
                          <CheckCircle2 className="h-2.5 w-2.5" />
                          Saved
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-0.5 rounded-full bg-surface-subtle px-1.5 py-0.5 text-[9px] font-medium text-text-tertiary shrink-0">
                          <AlertCircle className="h-2.5 w-2.5" />
                          Empty
                        </span>
                      )}
                    </div>

                    <div className="h-24 rounded-lg border border-dashed border-border/70 bg-surface-subtle/40 flex items-center justify-center overflow-hidden p-1.5 relative">
                      {hasAsset ? (
                        <BrandingPreview asset={asset} />
                      ) : (
                        <div className="flex flex-col items-center gap-1 text-text-tertiary">
                          <Icon className="h-5 w-5 opacity-40" />
                          <span className="text-[10px]">No file</span>
                        </div>
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-1">
                      <span className="text-[9px] text-text-tertiary truncate">
                        Max 5 MB
                      </span>
                      {canManage(role) && (
                        <label className="cursor-pointer">
                          <span className="inline-flex items-center gap-1 rounded-md border border-border bg-surface px-2 py-0.5 text-[11px] font-medium text-text-primary shadow-xs transition-colors hover:bg-surface-subtle active:scale-95">
                            <Upload className="h-3 w-3 text-text-secondary" />
                            {hasAsset ? "Replace" : "Upload"}
                          </span>
                          <input
                            type="file"
                            aria-label={`Upload ${asset}`}
                            accept="image/png,image/jpeg,image/webp,image/gif,application/pdf"
                            disabled={action.pending}
                            className="sr-only"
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
        </section>
      </div>

      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      {action.notice && (
        <InlineAlert tone="success">{action.notice}</InlineAlert>
      )}

      {canManage(role) && (
        <div className="flex items-center justify-end gap-3 pt-3 border-t border-border/60">
          <Button type="submit" pending={action.pending} className="gap-1.5">
            <Check className="h-4 w-4" />
            Save changes
          </Button>
        </div>
      )}
    </form>
  );
}
