import { useMemo, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Link, useNavigate } from "react-router-dom";
import {
  ConfirmDialog,
  InlineAlert,
  Button,
  FormErrorSummary,
  RHFCheckbox,
  RHFField,
  RHFSelect,
  buttonVariants,
} from "../../design-system";
import { FormPage, FormSection } from "../../layouts";
import { useAuth } from "../../auth/provider";
import { mapFormError } from "../../auth/form-errors";
import { isAbort, safeMessage } from "../../api/errors";
import { organizationsApi } from "../../api/organizations";
import { COUNTRY_OPTIONS } from "../../domain/countries";
import {
  countryPresetDefaults,
  taxIdLabel,
  taxJurisdictionForCountry,
} from "../../domain/sales-tax";
import { browserTimeZone, timeZoneOptions } from "../../domain/timezones";
import {
  currencyCodes,
  enabledModules,
  lockedModules,
  moduleLabels,
  moduleSelection,
  orgFormSchema,
  presets,
  type OrgForm,
} from "./presets";
import { enabledDependents, moduleRequires } from "./module-rules";
import { moduleDescription } from "./module-descriptions";

const lockedHints: Record<string, string> = {
  dashboard: "Always on. It is the landing page of every workspace.",
  team: "Always on. You need it to manage who can sign in.",
};
/** How a business type is named in "Replace your module choices with the ... defaults?". */
const presetShortNames: Record<string, string> = {
  subcontractor: "Subcontracting",
  agency: "Agency",
  professional: "Professional Services",
  retail: "Retail",
  custom: "Custom",
};
const sameSet = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id) => b.includes(id));
const fieldLabels: Record<string, string> = {
  name: "Company name",
  country: "Country / Region",
  business_type: "Business type",
  tagline: "Tagline",
  industry: "Industry",
  currency: "Operational currency",
  timezone: "Timezone",
  tax_id: "Tax ID / GST / VAT number",
  phone: "Phone",
  email: "Company email",
};
const currencyNames =
  typeof Intl.DisplayNames === "function"
    ? new Intl.DisplayNames("en", { type: "currency" })
    : null;
function currencyLabel(code: string): string {
  try {
    const name = currencyNames?.of(code);
    return name && name !== code ? `${code} · ${name}` : code;
  } catch {
    return code;
  }
}
const currencyOptions = currencyCodes.map((code) => ({
  value: code,
  label: currencyLabel(code),
}));
const businessTypeOptions = Object.entries(presets).map(([id, preset]) => ({
  value: id,
  label: preset.label,
}));

function defaultCountryFromTimeZone(tz: string): string {
  if (tz === "Asia/Dubai" || tz === "Asia/Muscat") return "AE";
  if (tz === "Asia/Kolkata" || tz === "Asia/Calcutta") return "IN";
  return "";
}

export default function CreateOrganization() {
  const { store } = useAuth();
  const context = store.capture();
  const navigate = useNavigate();
  const [error, setError] = useState("");
  const initialTz = browserTimeZone();
  const initialCountry = defaultCountryFromTimeZone(initialTz);
  const initialCountryDefaults = countryPresetDefaults(initialCountry);
  // The business type whose module defaults the checkboxes were last set from; the checkboxes count as "chosen by
  // hand" when they differ from those defaults.
  const appliedType = useRef<OrgForm["business_type"]>("subcontractor");
  const [pendingType, setPendingType] = useState<
    OrgForm["business_type"] | null
  >(null);
  const form = useForm<OrgForm>({
    resolver: zodResolver(orgFormSchema),
    defaultValues: {
      name: "",
      country: initialCountry,
      business_type: "subcontractor",
      modules: moduleSelection(presets.subcontractor.modules),
      tagline: "",
      industry: "",
      phone: "",
      email: "",
      tax_id: "",
      currency:
        initialCountryDefaults?.currency ?? presets.subcontractor.currency,
      timezone: initialCountryDefaults?.timezone ?? initialTz,
    },
  });
  const selectedCountry = form.watch("country");
  const jurisdiction = taxJurisdictionForCountry(selectedCountry);
  const timezoneOptions = useMemo(
    () => timeZoneOptions(form.getValues("timezone")),
    [form],
  );
  // A module another selected module needs stays checked and locked; selecting one checks what it needs.
  const selection = form.watch("modules");
  const selectedIds = Object.keys(moduleLabels).filter(
    (id) => selection[id] || lockedModules.includes(id),
  );
  function changeCountry(nextCountry: string) {
    const regional = countryPresetDefaults(nextCountry);
    if (!regional) return;
    if (!form.getFieldState("currency").isDirty) {
      form.setValue("currency", regional.currency, { shouldDirty: false });
    }
    if (!form.getFieldState("timezone").isDirty) {
      form.setValue("timezone", regional.timezone, { shouldDirty: false });
    }
  }
  /** Switch the business type: currency follows at once; modules follow unless the person has chosen their own. */
  function changeBusinessType(value: OrgForm["business_type"]) {
    const preset = presets[value];
    const regional = countryPresetDefaults(form.getValues("country"));
    if (!regional || !form.getFieldState("country").isDirty) {
      form.setValue("currency", regional?.currency ?? preset.currency, {
        shouldDirty: true,
      });
    }
    const chosen = enabledModules(form.getValues("modules"));
    const current = enabledModules(
      moduleSelection(presets[appliedType.current].modules),
    );
    const next = enabledModules(moduleSelection(preset.modules));
    if (sameSet(chosen, current) || sameSet(chosen, next)) {
      applyDefaults(value);
      return;
    }
    setPendingType(value);
  }
  function applyDefaults(value: OrgForm["business_type"]) {
    appliedType.current = value;
    form.setValue("modules", moduleSelection(presets[value].modules), {
      shouldDirty: true,
    });
  }
  function selectModule(id: string, checked: boolean) {
    if (!checked) return;
    for (const need of moduleRequires[id] ?? [])
      form.setValue(`modules.${need}`, true, { shouldDirty: true });
  }

  async function create(values: OrgForm) {
    setError("");
    try {
      const preset = presets[values.business_type];
      const { modules, country, ...details } = values;
      const regional = countryPresetDefaults(country);
      const featureFlags: Record<string, boolean> =
        values.business_type === "subcontractor"
          ? { milestone_billing: true, seal_stamping: true }
          : values.business_type === "professional"
            ? { seal_stamping: true }
            : {};
      const result = await organizationsApi.create(store.api, context, {
        ...details,
        enabled_modules: enabledModules(modules),
        default_due_days: preset.dueDays,
        default_payment_terms: preset.terms,
        meta_json: {
          default_retention_percent: preset.retention,
          ...(country ? { country } : {}),
          ...(regional
            ? {
                work_week_schedule: regional.workWeekSchedule,
                fiscal_year_start_month: regional.fiscalYearStartMonth,
              }
            : {}),
          ...(Object.keys(featureFlags).length > 0
            ? { features: featureFlags }
            : {}),
        },
      });
      await store.refreshOrgs(result.id);
      form.reset(values);
      await navigate(`/org/${result.id}`);
    } catch (error) {
      if (!isAbort(error)) {
        mapFormError(error, form.setError, [
          "name",
          "business_type",
          "tagline",
          "industry",
          "phone",
          "email",
          "tax_id",
          "currency",
          "timezone",
        ]);
        setError(safeMessage(error));
      }
    }
  }
  return (
    <main id="main-content">
      <FormPage
        title="Create organization"
        description="Choose a preset, review modules, and enter company details."
        actions={
          <Link
            to="/organizations"
            className={buttonVariants({ variant: "ghost" })}
          >
            Back to organizations
          </Link>
        }
        noValidate
        onSubmit={form.handleSubmit(create)}
        unsaved={form.formState.isDirty && !form.formState.isSubmitSuccessful}
        errorSummary={
          <FormErrorSummary
            errors={form.formState.errors}
            getLabel={(path) => fieldLabels[path] ?? path}
          />
        }
        summary={error ? <InlineAlert tone="error">{error}</InlineAlert> : null}
        saveActions={
          <Button type="submit" pending={form.formState.isSubmitting}>
            Create organization
          </Button>
        }
      >
        <fieldset
          disabled={form.formState.isSubmitting}
          className="field-stack"
        >
          <FormSection title="Country & business type">
            <div className="field-stack">
              <RHFSelect
                control={form.control}
                name="country"
                label="Country / Region"
                hint="Tailors tax labels (UAE VAT / TRN vs India GST / GSTIN), payment modes, work week and compliance templates."
                options={[
                  { value: "", label: "Select country (optional)" },
                  ...COUNTRY_OPTIONS,
                ]}
                onValueChange={changeCountry}
              />
              <RHFSelect
                control={form.control}
                name="business_type"
                label="Business type"
                hint="The preset picks the default modules, payment terms and currency. You can change modules and currency below."
                options={businessTypeOptions}
                onValueChange={(value) =>
                  changeBusinessType(value as OrgForm["business_type"])
                }
              />
            </div>
          </FormSection>
          <FormSection
            title="Modules"
            description="Dashboard and Team & Accounts are always on. Inventory needs Price book, Customer accounts and Goods held need Clients, and Sales needs Customer accounts. You can change the other modules later without deleting data."
          >
            <div className="field-stack">
              {Object.entries(moduleLabels).map(([id, label]) => {
                const requiredBy = enabledDependents(id, selectedIds).map(
                  (dependent) =>
                    moduleLabels[dependent as keyof typeof moduleLabels],
                );
                const needs = (moduleRequires[id] ?? []).map(
                  (need) => moduleLabels[need as keyof typeof moduleLabels],
                );
                return (
                  <RHFCheckbox
                    key={id}
                    control={form.control}
                    name={`modules.${id}`}
                    label={label}
                    disabled={lockedModules.includes(id) || requiredBy.length > 0}
                    hint={[
                      moduleDescription(id),
                      needs.length > 0 ? `Needs ${needs.join(" and ")}.` : "",
                      lockedHints[id] ??
                        (requiredBy.length > 0
                          ? `Required by ${requiredBy.join(" and ")}. Clear that module first to turn this one off.`
                          : ""),
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    onValueChange={(checked) => selectModule(id, checked)}
                  />
                );
              })}
            </div>
          </FormSection>
          <FormSection title="Company details">
            <div className="field-stack">
              <RHFField
                control={form.control}
                name="name"
                label="Company name"
                required
              />
              <RHFField control={form.control} name="tagline" label="Tagline" />
              <RHFField
                control={form.control}
                name="industry"
                label="Industry"
              />
              <RHFSelect
                control={form.control}
                name="currency"
                label="Operational currency"
                hint="New documents default to this currency. The business type suggests one; change it here if needed."
                options={currencyOptions}
              />
              <RHFSelect
                control={form.control}
                name="timezone"
                label="Timezone"
                hint="Used for today's date, overdue days and daily totals. Starts as this device's timezone."
                options={timezoneOptions}
              />
              <RHFField
                control={form.control}
                name="tax_id"
                label={taxIdLabel(jurisdiction)}
              />
              <RHFField
                control={form.control}
                name="phone"
                label="Phone"
                inputProps={{ type: "tel" }}
              />
              <RHFField
                control={form.control}
                name="email"
                label="Company email"
              />
            </div>
          </FormSection>
        </fieldset>
      </FormPage>
      {pendingType && (
        <ConfirmDialog
          open
          destructive={false}
          title={`Replace your module choices with the ${presetShortNames[pendingType]} defaults?`}
          description="You changed some modules yourself. Replace swaps them for this business type's modules. Keep my choices leaves every checkbox as it is; the business type and currency still change."
          confirmLabel="Replace"
          cancelLabel="Keep my choices"
          onConfirm={() => applyDefaults(pendingType)}
          onOpenChange={(open) => {
            if (!open) setPendingType(null);
          }}
        />
      )}
      <div className="page page-form">
        <p className="text-secondary">
          Looking for an organization you deleted?{" "}
          <Link to="/organizations">Restore it from your organizations</Link>.
        </p>
      </div>
    </main>
  );
}
