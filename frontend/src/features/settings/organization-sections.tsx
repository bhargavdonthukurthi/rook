import { mapFormError } from "../../auth/form-errors";
import { useForm, type Path } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  Button,
  RHFField,
  RHFTextarea,
  RHFBankDetails,
  RHFSelect,
  InlineAlert,
  FormField,
  Input,
} from "../../design-system";
import { FormPage, FormSection } from "../../layouts";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { useResourceAction } from "../../api/resource-hooks";
import { settingsApi } from "../../api/settings";
import { ApiError } from "../../api/errors";
import { BrandingPreview } from "./branding-preview";
import { canManage } from "../../auth/permissions";
import {
  organizationPayload,
  profileSchema,
  profileDefaults,
  preferencesSchema,
  preferencesDefaults,
  preferencesPatch,
  brandingSchema,
  type ProfileForm,
  type PreferencesForm,
  type BrandingForm,
} from "./schemas";
export function ProfileSection() {
  const { store } = useAuth();
  const { context, organization, role } = useWorkspace();
  const form = useForm<ProfileForm>({
    resolver: zodResolver(profileSchema),
    defaultValues: profileDefaults(organization),
  });
  const action = useResourceAction((e) =>
    mapFormError(
      e,
      form.setError,
      Object.keys(form.getValues()) as Path<ProfileForm>[],
    ),
  );
  return (
    <FormPage
      title="Organization Profile"
      unsaved={form.formState.isDirty}
      onSubmit={form.handleSubmit(async (v) => {
        if (
          await action.run(async () => {
            await settingsApi.saveOrganization(
              store.api,
              context,
              organizationPayload(organization, v),
            );
            try {
              await store.refreshOrgs();
            } catch {
              throw new ApiError(
                0,
                "Organization changes were saved, but the organization list could not refresh. Reload to see the updated name.",
              );
            }
          }, ["organization"])
        )
          form.reset(v);
      })}
      saveActions={
        canManage(role) && (
          <Button type="submit" pending={action.pending}>
            Save changes
          </Button>
        )
      }
    >
      <fieldset
        className="field-stack"
        disabled={!canManage(role) || action.pending}
      >
        {(
          [
            "name",
            "tagline",
            "industry",
            "address",
            "phone",
            "email",
            "website",
            "tax_id",
            "registration_number",
            "founded_year",
            "company_size",
          ] as const
        ).map((name) => {
          const Field = ["address", "default_payment_terms"].includes(name)
            ? RHFTextarea
            : RHFField;
          return (
            <Field
              key={name}
              control={form.control}
              name={name}
              label={
                {
                  name: "Company name",
                  tagline: "Tagline",
                  industry: "Industry",
                  address: "Address",
                  phone: "Phone",
                  email: "Email",
                  website: "Website",
                  tax_id: "Tax ID",
                  registration_number: "Registration number",
                  founded_year: "Founded year",
                  company_size: "Company size",
                }[name]
              }
              required={name === "name"}
            />
          );
        })}
      </fieldset>
      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      {action.notice && (
        <InlineAlert tone="success">{action.notice}</InlineAlert>
      )}
    </FormPage>
  );
}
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
    <FormPage
      title="General Preferences"
      unsaved={form.formState.isDirty}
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
      saveActions={
        canManage(role) && (
          <Button type="submit" pending={action.pending}>
            Save changes
          </Button>
        )
      }
    >
      <fieldset
        className="field-stack"
        disabled={!canManage(role) || action.pending}
      >
        {(
          [
            "currency",
            "quote_number_prefix",
            "invoice_number_prefix",
            "next_quote_number",
            "next_invoice_number",
            "default_payment_terms",
            "default_due_days",
            "standard_hours_per_day",
            "standard_hours_per_week",
          ] as const
        ).map((name) => {
          const Field = ["address", "default_payment_terms"].includes(name)
            ? RHFTextarea
            : RHFField;
          return (
            <Field
              key={name}
              control={form.control}
              name={name}
              label={
                {
                  currency: "Currency symbol or code",
                  bank_details: "Bank details",
                  quote_number_prefix: "Quote prefix",
                  invoice_number_prefix: "Invoice prefix",
                  next_quote_number: "Next quote number",
                  next_invoice_number: "Next invoice number",
                  default_payment_terms: "Default payment terms",
                  default_due_days: "Default due days",
                  standard_hours_per_day: "Standard hours per day",
                  standard_hours_per_week: "Standard hours per week",
                }[name]
              }
            />
          );
        })}
        <RHFBankDetails control={form.control} name="bank_details" />
        <RHFSelect
          control={form.control}
          name="fiscal_year_start_month"
          label="Fiscal year start"
          options={Array.from({ length: 12 }, (_, i) => ({
            value: String(i + 1),
            label: new Date(2020, i, 1).toLocaleString("en", { month: "long" }),
          }))}
        />
      </fieldset>
      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      {action.notice && (
        <InlineAlert tone="success">{action.notice}</InlineAlert>
      )}
    </FormPage>
  );
}
export function BrandingSection() {
  const { store } = useAuth();
  const { context, organization, role } = useWorkspace();
  const form = useForm<BrandingForm>({
    resolver: zodResolver(brandingSchema),
    defaultValues: {
      name_arabic: String(organization.name_arabic ?? ""),
      brand_color: organization.brand_color ?? "0F3284",
      default_pdf_template:
        organization.default_pdf_template === "modern"
          ? "modern"
          : "letterhead",
    },
  });
  const action = useResourceAction((e) =>
    mapFormError(
      e,
      form.setError,
      Object.keys(form.getValues()) as Path<BrandingForm>[],
    ),
  );
  return (
    <>
      <FormPage
        title="Branding & Assets"
        unsaved={form.formState.isDirty}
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
        saveActions={
          canManage(role) && (
            <Button type="submit" pending={action.pending}>
              Save changes
            </Button>
          )
        }
      >
        <fieldset
          className="field-stack"
          disabled={!canManage(role) || action.pending}
        >
          <RHFField
            control={form.control}
            name="name_arabic"
            label="Company name (Arabic)"
          />
          <RHFField
            control={form.control}
            name="brand_color"
            label="Brand color"
            hint="Six-digit hex value"
          />
          <RHFSelect
            control={form.control}
            name="default_pdf_template"
            label="Default PDF template"
            options={[
              { value: "letterhead", label: "Letterhead (image-based)" },
              { value: "modern", label: "Modern (data-driven)" },
            ]}
          />
        </fieldset>
      </FormPage>
      <FormSection title="Official assets">
        {(["logo", "stamp", "signature", "letterhead"] as const).map(
          (asset) => (
            <div key={asset} className="field-stack">
              <p>
                {asset}:{" "}
                {organization[`${asset}_url`]
                  ? "Saved asset available"
                  : "No saved asset"}
              </p>
              <BrandingPreview asset={asset} />{" "}
              {canManage(role) && (
                <FormField
                  label={`Upload ${asset}`}
                  hint="Image file, maximum 5 MB"
                >
                  <Input
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    disabled={action.pending}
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
                            ].includes(file.type)
                          )
                            throw new ApiError(
                              422,
                              "Choose a nonempty image file up to 5 MB.",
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
                </FormField>
              )}
            </div>
          ),
        )}
      </FormSection>
      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      {action.notice && (
        <InlineAlert tone="success">{action.notice}</InlineAlert>
      )}
    </>
  );
}
