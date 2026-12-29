import { useId, type ReactNode } from "react";
import { useForm, type Path } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { mapFormError } from "../../auth/form-errors";
import {
  Button,
  FormDialog,
  InlineAlert,
  FormErrorSummary,
  RHFAddressFields,
  RHFField,
  RHFTextarea,
  RHFSelect,
} from "../../design-system";
import { clientsApi } from "../../api/clients";
import { useResourceAction } from "../../api/resource-hooks";
import { useWriteKey } from "../../api/idempotency";
import type { Client } from "../../api/resource-schemas";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { orgTaxJurisdiction } from "../../domain/sales-tax";
import {
  clientDefaults,
  clientDialogFormSchema,
  clientPayload,
  clientStatuses,
  type ClientForm,
} from "./schemas";
const fieldLabels: Record<keyof ClientForm, string> = {
  name: "Legal name",
  display_name: "Display name",
  salutation: "Salutation",
  contact_name: "Contact name",
  email: "Email",
  phone: "Phone",
  address: "Address",
  address_line1: "Address line 1",
  address_line2: "Address line 2",
  city: "City",
  state: "Emirate / State",
  state_code: "State code",
  postal_code: "Postal code",
  country: "Country",
  industry: "Industry",
  website: "Website",
  tax_id: "Tax number",
  notes: "Notes",
  status: "Status",
};
const formFields = Object.keys(fieldLabels) as Path<ClientForm>[];
/** Titled group of fields laid out in two columns (one below the small breakpoint). */
function FormGroup({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="grid gap-3">
      <h3 id={headingId}>{title}</h3>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">{children}</div>
    </section>
  );
}
export function ClientDialog({
  current,
  close,
  onSaved,
  quick = false,
  quickDescription,
}: {
  current?: Client;
  close: () => void;
  onSaved?: (client: Client) => void;
  quick?: boolean;
  quickDescription?: string;
}) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const write = useWriteKey(quick && !current ? `quick-customer:${context.userId}:${context.orgId}` : undefined);
  const orgCountry =
    typeof organization.meta_json?.country === "string"
      ? organization.meta_json.country
      : "";
  const form = useForm<ClientForm>({
    resolver: zodResolver(clientDialogFormSchema),
    defaultValues: clientDefaults(current, orgCountry),
  });
  const values = form.watch();
  const action = useResourceAction((e) =>
    mapFormError(e, form.setError, formFields),
    { waitForRefresh: !quick },
  );
  // Keep a stored status the form does not offer (for example from an import) selectable.
  const statuses: string[] = [...clientStatuses];
  if (current?.status && !statuses.includes(current.status))
    statuses.push(current.status);
  return (
    <FormDialog
      open
      size="lg"
      title={current ? "Edit client" : "Add client"}
      description={quick ? (quickDescription ?? "Add a customer and use them on this document.") : "Client legal name, contact and display preferences."}
      submitLabel="Save client"
      dirty={form.formState.isDirty}
      pending={action.pending}
      error={action.error}
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
      onSubmit={(event) => {
        event.stopPropagation();
        return form.handleSubmit(async (v) => {
          const result: { client: Client | null } = { client: null };
          if (
            await action.run(
              async () => {
                result.client = await clientsApi.save(
                  store.api,
                  context,
                  clientPayload(v, current),
                  current?.id,
                  quick && !current ? write.key() : undefined,
                );
              },
              ["clients"],
              current ? "Client updated." : "Client added.",
            )
          ) {
            if (quick && !current) write.renew();
            if (result.client && store.isCurrent(context)) onSaved?.(result.client);
            form.reset(v);
            close();
          }
        })(event);
      }}
    >
      {quick && action.error && <InlineAlert tone="warning">If the save result is uncertain, retry unchanged or check the customer list before starting a new entry. <Button type="button" variant="secondary" size="sm" disabled={action.pending} onClick={() => write.renew()}>I checked; start a new customer</Button></InlineAlert>}
      {form.formState.submitCount > 0 && (
        <FormErrorSummary
          errors={form.formState.errors}
          getLabel={(path) => fieldLabels[path as keyof ClientForm] ?? path}
        />
      )}
      <FormGroup title="Identity">
        <RHFField
          control={form.control}
          name="name"
          label={fieldLabels.name}
          required
        />
        {!quick && <><RHFField
          control={form.control}
          name="display_name"
          label={fieldLabels.display_name}
          hint="Shown in client lists and headings instead of the legal name."
        />
        <RHFField
          control={form.control}
          name="salutation"
          label={fieldLabels.salutation}
        />
        <RHFField
          control={form.control}
          name="industry"
          label={fieldLabels.industry}
        />
        <RHFSelect
          control={form.control}
          name="status"
          label={fieldLabels.status}
          options={statuses.map((value) => ({ value, label: value }))}
        />
        </>}
      </FormGroup>
      <FormGroup title="Contact">
        {!quick && <RHFField
          control={form.control}
          name="contact_name"
          label={fieldLabels.contact_name}
        />}
        <RHFField
          control={form.control}
          name="email"
          label={fieldLabels.email}
          inputProps={{ type: "email", inputMode: "email" }}
        />
        <RHFField
          control={form.control}
          name="phone"
          label={fieldLabels.phone}
          inputProps={{ type: "tel", inputMode: "tel" }}
        />
        {!quick && <RHFField
          control={form.control}
          name="website"
          label={fieldLabels.website}
          inputProps={{ inputMode: "url" }}
        />}
        <RHFField
          control={form.control}
          name="tax_id"
          label={
            orgTaxJurisdiction(organization) === "uae"
              ? "TRN"
              : orgTaxJurisdiction(organization) === "india"
                ? "GSTIN"
                : fieldLabels.tax_id
          }
          hint={
            orgTaxJurisdiction(organization) === "uae"
              ? "15-digit UAE TRN printed on invoices and quotes."
              : orgTaxJurisdiction(organization) === "india"
                ? "15-character GSTIN printed on tax invoices and quotes."
                : "Tax registration number printed on this client's invoices and quotes."
          }
          inputProps={{ maxLength: 50 }}
        />
        <div className="sm:col-span-2">
          {quick ? <RHFTextarea control={form.control} name="address" label="Billing address" /> : <RHFAddressFields
            control={form.control}
            values={values}
            setValue={form.setValue}
            defaultCountry={orgCountry}
          />}
        </div>
      </FormGroup>
      {!quick && <FormGroup title="Notes">
        <div className="sm:col-span-2">
          <RHFTextarea
            control={form.control}
            name="notes"
            label={fieldLabels.notes}
          />
        </div>
      </FormGroup>}
    </FormDialog>
  );
}
