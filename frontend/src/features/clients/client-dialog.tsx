import { mapFormError } from "../../auth/form-errors";
import { useForm, type Path } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  Button,
  Dialog,
  RHFField,
  RHFTextarea,
  RHFSelect,
  InlineAlert,
} from "../../design-system";
import { FormPage } from "../../layouts";
import { clientsApi } from "../../api/clients";
import { useResourceAction } from "../../api/resource-hooks";
import type { Client } from "../../api/resource-schemas";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { clientFormSchema, clientPayload, type ClientForm } from "./schemas";
export function ClientDialog({
  current,
  close,
}: {
  current?: Client;
  close: () => void;
}) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const form = useForm<ClientForm>({
    resolver: zodResolver(clientFormSchema.required()),
    defaultValues: {
      name: current?.name ?? "",
      display_name: String(current?.meta_json.display_name ?? ""),
      salutation: String(current?.meta_json.salutation ?? ""),
      contact_name: current?.contact_name ?? "",
      email: current?.email ?? "",
      phone: current?.phone ?? "",
      address: current?.address ?? "",
      industry: current?.industry ?? "",
      website: current?.website ?? "",
      notes: current?.notes ?? "",
      status: current?.status ?? "Active",
    },
  });
  const action = useResourceAction((e) =>
    mapFormError(
      e,
      form.setError,
      Object.keys(form.getValues()) as Path<ClientForm>[],
    ),
  );
  return (
    <Dialog
      open
      title={current ? "Edit client" : "Add client"}
      description="Client legal name, contact and display preferences."
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
    >
      <FormPage
        title="Client details"
        unsaved={form.formState.isDirty}
        onSubmit={form.handleSubmit(async (v) => {
          if (
            await action.run(
              () =>
                clientsApi.save(
                  store.api,
                  context,
                  clientPayload(v, current),
                  current?.id,
                ),
              ["clients"],
            )
          ) {
            form.reset(v);
            close();
          }
        })}
        saveActions={
          <>
            <Button
              variant="secondary"
              disabled={action.pending}
              onClick={close}
            >
              Cancel
            </Button>
            <Button type="submit" pending={action.pending}>
              Save client
            </Button>
          </>
        }
      >
        <fieldset disabled={action.pending} className="field-stack">
          {(
            [
              "name",
              "display_name",
              "salutation",
              "contact_name",
              "email",
              "phone",
              "address",
              "industry",
              "website",
              "notes",
            ] as const
          ).map((name) => {
            const Field = [
              "address",
              "notes",
              "bank_details",
              "default_payment_terms",
            ].includes(name)
              ? RHFTextarea
              : RHFField;
            return (
              <Field
                key={name}
                control={form.control}
                name={name}
                label={
                  {
                    name: "Legal name",
                    display_name: "Display name",
                    salutation: "Salutation",
                    contact_name: "Contact name",
                    email: "Email",
                    phone: "Phone",
                    address: "Address",
                    industry: "Industry",
                    website: "Website",
                    notes: "Notes",
                  }[name]
                }
                required={name === "name"}
              />
            );
          })}
          <RHFSelect
            control={form.control}
            name="status"
            label="Status"
            options={["Active", "Inactive"].map((value) => ({
              value,
              label: value,
            }))}
          />
        </fieldset>
        {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      </FormPage>
    </Dialog>
  );
}
