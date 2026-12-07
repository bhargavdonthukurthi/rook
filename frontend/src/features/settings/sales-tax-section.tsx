import { useMemo } from "react";
import { Link } from "react-router-dom";
import { useForm, type Path } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Check } from "lucide-react";
import {
  Button,
  InlineAlert,
  RHFCheckbox,
  RHFField,
} from "../../design-system";
import { SettingsFormActions, SettingsSection } from "../../layouts";
import { UnsavedChangesGuard } from "../../layouts/unsaved-changes";
import { mapFormError } from "../../auth/form-errors";
import { useAuth } from "../../auth/provider";
import { canManage } from "../../auth/permissions";
import { useWorkspace } from "../../app/workspace-context";
import { useResourceAction, useTaxes } from "../../api/resource-hooks";
import { settingsApi } from "../../api/settings";
import { formatTaxRate, TAX_LABEL_MAX } from "../../domain/sales-tax";
import { organizationPayload, orgTaxJurisdiction } from "./schemas";
import {
  salesTaxDefaults,
  salesTaxFormSchema,
  salesTaxPatch,
  type SalesTaxForm,
} from "./sales-tax-form";

/**
 * Settings > Taxes & VAT > Sales tax: whether customer-account sales charge tax, whether entered prices already contain
 * it, the default rate and the name receipts give it. Shown only while Customer accounts is on; only owners and
 * administrators can change it. Saving sends just the fields that changed through the organization update.
 */
export function SalesTaxSection() {
  const { store } = useAuth();
  const { context, organization, role, modules } = useWorkspace();
  const taxes = useTaxes();
  const defaults = useMemo(() => salesTaxDefaults(organization), [organization]);
  const form = useForm<SalesTaxForm>({
    resolver: zodResolver(salesTaxFormSchema),
    defaultValues: defaults,
  });
  const action = useResourceAction((error) =>
    mapFormError(
      error,
      form.setError,
      Object.keys(form.getValues()) as Path<SalesTaxForm>[],
    ),
  );
  if (!modules.includes("customer_accounts")) return null;

  const manage = canManage(role);
  const jurisdiction = orgTaxJurisdiction(organization);
  const isUae = jurisdiction === "uae";
  const isIndia = jurisdiction === "india";
  const showIndianGst =
    !isUae &&
    (isIndia ||
      (jurisdiction === "other" &&
        (form.watch("label")?.trim().toUpperCase() === "GST" ||
          organization.currency === "INR")));
  const dirty =
    form.formState.isDirty &&
    Object.keys(form.formState.dirtyFields).some((k) => {
      const current = form.getValues(k as keyof SalesTaxForm);
      const initial = defaults[k as keyof SalesTaxForm];
      return (current ?? "") !== (initial ?? "");
    });
  const shopRate = taxes.data?.find((tax) => tax.is_default);
  const registration =
    typeof organization.tax_id === "string" ? organization.tax_id.trim() : "";
  const hasValidGstin = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/i.test(
    registration,
  );
  const hasValidTrn = /^\d{15}$/.test(registration);
  const salesTaxEnabled = Boolean(form.watch("enabled"));

  return (
    <form
      noValidate
      aria-label="Sales tax"
      onSubmit={form.handleSubmit(async (values) => {
        if (!manage) return;
        const patch = salesTaxPatch(defaults, values);
        if (Object.keys(patch).length === 0) return;
        const saved = await action.run(
          () =>
            settingsApi.saveOrganization(
              store.api,
              context,
              organizationPayload(organization, patch),
            ),
          ["organization"],
          "Sales tax settings saved.",
        );
        if (saved) form.reset(values);
      })}
    >
      <UnsavedChangesGuard unsaved={dirty} />
      <SettingsSection
        title="Sales tax"
        description={
          isUae
            ? "Charge UAE VAT on customer sales and returns. While this is off, sales are recorded without tax."
            : isIndia
              ? "Charge Indian GST on customer sales and returns. While this is off, sales are recorded exactly as before."
              : "Charge VAT or sales tax on customer sales and returns. While this is off, sales are recorded exactly as before."
        }
      >
        {!manage && (
          <InlineAlert tone="info">
            Only organization owners and administrators can change sales tax.
          </InlineAlert>
        )}
        {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
        <fieldset
          className="settings-section-stack"
          disabled={!manage || action.pending}
        >
          <legend className="sr-only">Sales tax settings</legend>
          <RHFCheckbox
            control={form.control}
            name="enabled"
            label="Charge tax on customer sales"
            hint="Adds a Tax % to each sale line and to returns, and shows the tax on receipts and statements."
          />
          <RHFCheckbox
            control={form.control}
            name="inclusive"
            label="Prices already include tax"
            hint="Off: tax is added on top of the prices you enter. On: the prices you enter already contain it, so the total does not change."
          />
          <div className="settings-field-grid">
            <RHFField
              control={form.control}
              name="rate"
              label="Default tax rate (%)"
              hint={
                shopRate
                  ? `Leave empty to use the organization's default tax rate, ${formatTaxRate(Number(shopRate.percent))} (${shopRate.name}).`
                  : "Leave empty for no default. Add a default tax rate above to use it here."
              }
              inputProps={{
                inputMode: "decimal",
                placeholder: isUae ? "e.g. 5" : "e.g. 18",
              }}
            />
            <RHFField
              control={form.control}
              name="label"
              label="Tax name"
              hint={
                isUae
                  ? "What receipts call the tax: VAT or Tax."
                  : isIndia
                    ? "What receipts call the tax: GST or Tax."
                    : "What receipts call the tax: VAT or Tax."
              }
              inputProps={{
                maxLength: TAX_LABEL_MAX,
                placeholder: isUae ? "VAT" : "Tax",
              }}
            />
          </div>
          <p className="settings-muted">
            The tax registration number on receipts is the tax ID in your{" "}
            <Link to={`/org/${context.orgId}/settings/profile`}>
              organization profile
            </Link>
            {registration ? ` (currently ${registration}).` : " (not set yet)."}
          </p>
          {showIndianGst && hasValidGstin && (
            <div className="p-3 border bg-subtle text-xs text-muted flex flex-col gap-1">
              <span className="font-semibold text-foreground">
                Indian GST Compliance Active:
              </span>
              {!salesTaxEnabled && (
                <span>
                  • Sales tax charging is currently turned off for counter sales above; enable it to calculate GST on POS receipts.
                </span>
              )}
              <span>
                • Intra-state sales automatically split equally into CGST & SGST.
              </span>
              <span>• Inter-state sales apply full IGST.</span>
              <span>
                • Invoices & receipts print buyer/seller GSTIN, HSN codes, and tax breakdown.
              </span>
            </div>
          )}
          {showIndianGst && !hasValidGstin && (
            <InlineAlert tone="warning" title="Indian GST setup incomplete">
              {registration
                ? `The saved tax ID ("${registration}") is not a valid 15-character GSTIN. Update it in `
                : "Set your 15-character GSTIN in "}
              <Link to={`/org/${context.orgId}/settings/profile`}>
                organization profile
              </Link>
              {salesTaxEnabled
                ? " to activate compliant GST invoices and receipts."
                : " and enable sales tax charging above before issuing GST bills."}
            </InlineAlert>
          )}
          {isUae && hasValidTrn && (
            <div className="p-3 border bg-subtle text-xs text-muted flex flex-col gap-1">
              <span className="font-semibold text-foreground">
                UAE FTA VAT Compliance Active:
              </span>
              {!salesTaxEnabled && (
                <span>
                  • Counter sales tax is currently turned off above; enable it to collect VAT on counter sales.
                </span>
              )}
              <span>
                • Counter sales and returns compute UAE VAT (5% standard or 0% zero-rated) cleanly without regional splits.
              </span>
              <span>
                • Receipts and invoices display your 15-digit FTA TRN and customer TRN when supplied.
              </span>
            </div>
          )}
          {isUae && !hasValidTrn && (
            <InlineAlert tone="warning" title="UAE VAT setup incomplete">
              {registration
                ? `The saved tax ID ("${registration}") is not a 15-digit FTA TRN. Update it in `
                : "Set your 15-digit FTA TRN in "}
              <Link to={`/org/${context.orgId}/settings/profile`}>
                organization profile
              </Link>
              {salesTaxEnabled
                ? " to activate UAE FTA VAT compliance."
                : " and enable VAT charging above before collecting tax."}
            </InlineAlert>
          )}
          <p className="settings-muted">
            Changing this does not change past sales.
          </p>
        </fieldset>
        {manage && (
          <SettingsFormActions>
            <Button
              type="submit"
              pending={action.pending}
              disabled={!dirty || action.pending}
            >
              <Check aria-hidden="true" />
              Save sales tax
            </Button>
          </SettingsFormActions>
        )}
      </SettingsSection>
    </form>
  );
}
