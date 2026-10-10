import { useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Link, useNavigate } from "react-router-dom";
import {
  InlineAlert,
  Button,
  FormField,
  Input,
  RHFField,
  Select,
} from "../../design-system";
import { FormPage, FormSection } from "../../layouts";
import { useAuth } from "../../auth/provider";
import { mapFormError } from "../../auth/form-errors";
import { isAbort, safeMessage } from "../../api/errors";
import { organizationsApi } from "../../api/organizations";
import { moduleLabels, orgFormSchema, presets, type OrgForm } from "./presets";
import { DeletedOrganizations } from "./deleted-panel";
export default function CreateOrganization() {
  const { store } = useAuth();
  const context = store.capture();
  const navigate = useNavigate();
  const [error, setError] = useState("");
  const form = useForm<OrgForm>({
    resolver: zodResolver(orgFormSchema),
    defaultValues: {
      name: "",
      business_type: "subcontractor",
      enabled_modules: [...presets.subcontractor.modules],
      tagline: "",
      industry: "",
      phone: "",
      email: "",
      tax_id: "",
      currency: "INR",
    },
  });
  async function create(values: OrgForm) {
    setError("");
    try {
      const preset = presets[values.business_type];
      const result = await organizationsApi.create(store.api, context, {
        ...values,
        default_due_days: preset.dueDays,
        default_payment_terms: preset.terms,
        meta_json: { default_retention_percent: preset.retention },
      });
      await store.refreshOrgs(result.id);
      form.reset(values);
      await navigate(`/org/${result.id}/team`);
    } catch (error) {
      if (!isAbort(error)) {
        mapFormError(error, form.setError, [
          "name",
          "business_type",
          "enabled_modules",
          "tagline",
          "industry",
          "phone",
          "email",
          "tax_id",
          "currency",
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
        actions={<Link to="/organizations">Back to organizations</Link>}
        onSubmit={form.handleSubmit(create)}
        unsaved={form.formState.isDirty && !form.formState.isSubmitSuccessful}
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
          <FormSection title="Business type">
            <Controller
              control={form.control}
              name="business_type"
              render={({ field, fieldState }) => (
                <FormField
                  label="Business type"
                  error={fieldState.error?.message}
                >
                  <Select
                    {...field}
                    onChange={(event) => {
                      const value = event.target
                        .value as OrgForm["business_type"];
                      field.onChange(value);
                      form.setValue(
                        "enabled_modules",
                        [...presets[value].modules],
                        { shouldDirty: true },
                      );
                      form.setValue("currency", presets[value].currency, {
                        shouldDirty: true,
                      });
                    }}
                  >
                    {Object.entries(presets).map(([id, preset]) => (
                      <option key={id} value={id}>
                        {preset.label}
                      </option>
                    ))}
                  </Select>
                </FormField>
              )}
            />
          </FormSection>
          <FormSection
            title="Modules"
            description="Team access stays available. You can change optional modules later without deleting data."
          >
            <Controller
              control={form.control}
              name="enabled_modules"
              render={({ field, fieldState }) => (
                <div className="field-stack">
                  {Object.entries(moduleLabels).map(([id, label]) => (
                    <FormField key={id} label={label}>
                      <Input
                        className="module-checkbox"
                        type="checkbox"
                        checked={field.value.includes(id)}
                        disabled={id === "team" || id === "dashboard"}
                        onChange={(event) =>
                          field.onChange(
                            event.target.checked
                              ? [...field.value, id]
                              : field.value.filter((module) => module !== id),
                          )
                        }
                      />
                    </FormField>
                  ))}
                  {fieldState.error && (
                    <p className="field-error">{fieldState.error.message}</p>
                  )}
                </div>
              )}
            />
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
              <Controller
                control={form.control}
                name="currency"
                render={({ field, fieldState }) => (
                  <FormField
                    label="Operational currency"
                    error={fieldState.error?.message}
                  >
                    <Select {...field}>
                      {["INR", "USD", "EUR", "GBP", "AED", "SAR"].map(
                        (code) => (
                          <option key={code} value={code}>
                            {code}
                          </option>
                        ),
                      )}
                    </Select>
                  </FormField>
                )}
              />
              <RHFField
                control={form.control}
                name="tax_id"
                label="Tax ID / GST / VAT number"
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
        {error && <InlineAlert tone="error">{error}</InlineAlert>}
      </FormPage>
      <div className="page page-form">
        <DeletedOrganizations />
      </div>
    </main>
  );
}
