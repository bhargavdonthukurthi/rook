import { useMemo } from "react";
import { Link } from "react-router-dom";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Check } from "lucide-react";
import { Button, InlineAlert, RHFField, RHFSelect, buttonVariants } from "../../design-system";
import { SettingsFormActions, SettingsSection } from "../../layouts";
import { UnsavedChangesGuard } from "../../layouts/unsaved-changes";
import { useAuth } from "../../auth/provider";
import { canManage } from "../../auth/permissions";
import { useWorkspace } from "../../app/workspace-context";
import { useResourceAction } from "../../api/resource-hooks";
import { settingsApi } from "../../api/settings";
import { organizationPayload } from "./schemas";
import { parseRetailStaffConfig } from "../../domain/outlets-staff";
import {
  billNumbersDefaults,
  billNumbersFormSchema,
  billNumbersPatch,
  creditPolicyDefaults,
  creditPolicyDescriptions,
  creditPolicyFormSchema,
  creditPolicyLabels,
  creditPolicyPatch,
  creditPolicyValues,
  PREFIX_INPUT_MAX,
  PREFIX_MAX,
  previewNumber,
  type BillNumbersForm,
  type CreditPolicyForm,
  type RetailOrganizationPatch,
  type RetailSettingsPatch,
} from "./retail-settings-form";

const policyOptions = creditPolicyValues.map((value) => ({
  value,
  label: creditPolicyLabels[value],
}));

/** Saves just the retail fields that changed through the organization update (the server keeps every field not sent). */
function useRetailSave() {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const action = useResourceAction();
  const save = (patch: RetailSettingsPatch, notice: string) => {
    const body: RetailOrganizationPatch = patch;
    return action.run(
      () =>
        settingsApi.saveOrganization(
          store.api,
          context,
          organizationPayload(organization, body),
        ),
      ["organization"],
      notice,
    );
  };
  return { action, save };
}

/**
 * Settings > General > Customer credit: what happens when a sale takes a customer over their credit limit. Shown only while
 * Customer accounts is on; only owners and administrators can change it. The limits themselves are set on each customer.
 */
export function CustomerCreditSection() {
  const { organization, role, modules } = useWorkspace();
  const defaults = useMemo(
    () => creditPolicyDefaults(organization),
    [organization],
  );
  const form = useForm<CreditPolicyForm>({
    resolver: zodResolver(creditPolicyFormSchema),
    defaultValues: defaults,
  });
  const { action, save } = useRetailSave();
  const policy = useWatch({ control: form.control, name: "policy" });
  if (!modules.includes("customer_accounts")) return null;

  const manage = canManage(role);
  const dirty = form.formState.isDirty;
  return (
    <form
      noValidate
      aria-label="Customer credit"
      onSubmit={form.handleSubmit(async (values) => {
        if (!manage) return;
        const patch = creditPolicyPatch(defaults, values);
        if (Object.keys(patch).length === 0) return;
        if (await save(patch, "Customer credit settings saved."))
          form.reset(values);
      })}
    >
      <UnsavedChangesGuard unsaved={dirty} />
      <SettingsSection
        title="Customer credit"
        description="Set a credit limit on a customer from their statement (Edit credit terms). This decides what a limit does when a sale would go over it."
      >
        {!manage && (
          <InlineAlert tone="info">
            Only organization owners and administrators can change the credit
            limit policy.
          </InlineAlert>
        )}
        {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
        <fieldset
          className="settings-section-stack"
          disabled={!manage || action.pending}
        >
          <legend className="sr-only">Customer credit settings</legend>
          <RHFSelect
            control={form.control}
            name="policy"
            label="When a sale goes over the limit"
            options={policyOptions}
          />
          <p className="settings-muted">{creditPolicyDescriptions[policy]}</p>
          <p className="settings-muted">
            Only the part of a sale that is not paid now counts. Payments,
            returns and previous balances are never stopped.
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
              Save customer credit
            </Button>
          </SettingsFormActions>
        )}
      </SettingsSection>
    </form>
  );
}

/**
 * Settings > General > Bill numbers: the prefixes of the numbers customer sales, payment receipts and returns get, with a
 * live example. Shown only while Customer accounts is on; only owners and administrators can change them.
 */
export function BillNumbersSection() {
  const { organization, role, modules } = useWorkspace();
  const defaults = useMemo(
    () => billNumbersDefaults(organization),
    [organization],
  );
  const form = useForm<BillNumbersForm>({
    resolver: zodResolver(billNumbersFormSchema),
    defaultValues: defaults,
    mode: "onChange",
  });
  const { action, save } = useRetailSave();
  const shown = useWatch({ control: form.control });
  if (!modules.includes("customer_accounts")) return null;

  const manage = canManage(role);
  const dirty = form.formState.isDirty;
  const example = (prefix: string | undefined) =>
    `Example: ${previewNumber(prefix ?? "")}`;
  return (
    <form
      noValidate
      aria-label="Bill numbers"
      onSubmit={form.handleSubmit(async (values) => {
        if (!manage) return;
        const patch = billNumbersPatch(defaults, values);
        if (Object.keys(patch).length === 0) return;
        if (await save(patch, "Bill number settings saved."))
          form.reset(values);
      })}
    >
      <UnsavedChangesGuard unsaved={dirty} />
      <SettingsSection
        title="Bill numbers"
        description="The text in front of each number: sales bills, payment receipts and returns are numbered separately. Numbers have six digits."
      >
        {!manage && (
          <InlineAlert tone="info">
            Only organization owners and administrators can change bill
            numbers.
          </InlineAlert>
        )}
        {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
        <fieldset
          className="settings-section-stack"
          disabled={!manage || action.pending}
        >
          <legend className="sr-only">Bill number prefixes</legend>
          <div className="settings-field-grid">
            <RHFField
              control={form.control}
              name="sale"
              label="Sales bills"
              hint={example(shown.sale)}
              inputProps={{ maxLength: PREFIX_INPUT_MAX, autoComplete: "off" }}
            />
            <RHFField
              control={form.control}
              name="receipt"
              label="Payment receipts"
              hint={example(shown.receipt)}
              inputProps={{ maxLength: PREFIX_INPUT_MAX, autoComplete: "off" }}
            />
            <RHFField
              control={form.control}
              name="return"
              label="Returns"
              hint={example(shown.return)}
              inputProps={{ maxLength: PREFIX_INPUT_MAX, autoComplete: "off" }}
            />
          </div>
          <p className="settings-muted">
            Use 1 to {PREFIX_MAX} letters, numbers, - or /, ending with a
            letter, - or /. The three must be different.
          </p>
          <p className="settings-muted">
            Changing a prefix starts a new numbering; old numbers do not
            change.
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
              Save bill numbers
            </Button>
          </SettingsFormActions>
        )}
      </SettingsSection>
    </form>
  );
}

export function OutletsOverviewSection() {
  const { context, organization, modules } = useWorkspace();
  if (!modules.includes("customer_accounts") && !modules.includes("inventory")) return null;
  const config = parseRetailStaffConfig(organization.meta_json);

  return (
    <SettingsSection
      title="Outlets & Sales Staff"
      description="Manage billing counters, store locations, and staff assignments for sales."
      actions={
        <Link
          to={`/org/${context.orgId}/settings/outlets`}
          className={buttonVariants({ variant: "secondary", size: "sm" })}
        >
          Manage outlets & staff
        </Link>
      }
    >
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
        <div className="p-3 border rounded-lg bg-surface flex flex-col gap-1">
          <span className="text-xs font-semibold text-muted">Outlets & Counters</span>
          <span className="font-medium text-foreground">
            {config.outlets.length > 0 ? `${config.outlets.length} configured` : "Headquarters default"}
          </span>
          <span className="text-xs text-muted">
            Default: {config.default_outlet || "None specified"}
          </span>
        </div>
        <div className="p-3 border rounded-lg bg-surface flex flex-col gap-1">
          <span className="text-xs font-semibold text-muted">Sales Staff</span>
          <span className="font-medium text-foreground">
            {config.salespersons.length > 0 ? `${config.salespersons.length} configured` : "Current user default"}
          </span>
          <span className="text-xs text-muted">
            Default: {config.default_salesperson || "None specified"}
          </span>
        </div>
      </div>
    </SettingsSection>
  );
}

/** All retail sections, in the order General Preferences shows them (below the document numbering). */
export function RetailPreferenceSections() {
  return (
    <div className="settings-section-stack">
      <CustomerCreditSection />
      <BillNumbersSection />
      <OutletsOverviewSection />
    </div>
  );
}
