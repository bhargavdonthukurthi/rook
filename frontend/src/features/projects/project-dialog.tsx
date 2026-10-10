import { mapFormError } from "../../auth/form-errors";
import { useForm, type Path } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  Button,
  Dialog,
  RHFField,
  RHFSelect,
  InlineAlert,
} from "../../design-system";
import { FormPage } from "../../layouts";
import { useClients, useResourceAction } from "../../api/resource-hooks";
import { projectsApi } from "../../api/projects";
import type { Project } from "../../api/resource-schemas";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { safeMessage } from "../../api/errors";
import { projectFormSchema, projectPayload, type ProjectForm } from "./schemas";
export function ProjectDialog({
  current,
  close,
}: {
  current?: Project;
  close: () => void;
}) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const clients = useClients();
  const form = useForm<ProjectForm>({
    resolver: zodResolver(projectFormSchema),
    defaultValues: {
      name: current?.name ?? "",
      tagline: current?.tagline ?? "",
      client_id: String(current?.client_id ?? ""),
      contract_value: String(current?.contract_value ?? ""),
      status: current?.status ?? "Active",
      priority: String(current?.meta_json.priority ?? "Medium"),
      po_number: String(current?.meta_json.po_number ?? ""),
      start_date:
        current?.start_date.slice(0, 10) ??
        new Date().toLocaleDateString("en-CA"),
      end_date: current?.end_date?.slice(0, 10) ?? "",
    },
  });
  const action = useResourceAction((e) =>
    mapFormError(
      e,
      form.setError,
      Object.keys(form.getValues()) as Path<ProjectForm>[],
    ),
  );
  const choices = (clients.data ?? []).map((c) => ({
    value: String(c.id),
    label: c.name,
  }));
  if (
    current?.client_id &&
    !choices.some((c) => c.value === String(current.client_id))
  )
    choices.push({
      value: String(current.client_id),
      label: `Saved client #${current.client_id}`,
    });
  return (
    <Dialog
      open
      title={current ? "Edit project" : "Create project"}
      description="Project scope, client and schedule."
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
    >
      <FormPage
        title="Project details"
        unsaved={form.formState.isDirty}
        onSubmit={form.handleSubmit(async (v) => {
          if (
            await action.run(
              () =>
                projectsApi.save(
                  store.api,
                  context,
                  projectPayload(v, current),
                  current?.id,
                ),
              ["projects", "project"],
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
              onClick={close}
              disabled={action.pending}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              pending={action.pending}
              disabled={clients.isPending || clients.isError}
            >
              Save project
            </Button>
          </>
        }
      >
        <fieldset className="field-stack" disabled={action.pending}>
          <RHFField
            control={form.control}
            name="name"
            label="Project name"
            required
          />
          <RHFField
            control={form.control}
            name="tagline"
            label="Short description / Scope"
            required
          />
          <RHFSelect
            control={form.control}
            name="client_id"
            label="Client profile"
            required
            options={[{ value: "", label: "Choose a client" }, ...choices]}
          />
          <RHFField
            control={form.control}
            name="contract_value"
            label={`Contract value (${organization.currency})`}
            required
            inputProps={{ inputMode: "decimal" }}
          />
          <RHFSelect
            control={form.control}
            name="status"
            label="Status"
            options={["Active", "Completed", "Paused"].map((value) => ({
              value,
              label: value,
            }))}
          />
          <RHFSelect
            control={form.control}
            name="priority"
            label="Priority"
            options={["Low", "Medium", "High", "Urgent"].map((value) => ({
              value,
              label: value,
            }))}
          />
          <RHFField
            control={form.control}
            name="po_number"
            label="Client PO / Contract reference"
          />
          <RHFField
            control={form.control}
            name="start_date"
            label="Start date"
            inputProps={{ type: "date" }}
          />
          <RHFField
            control={form.control}
            name="end_date"
            label="Target end date"
            inputProps={{ type: "date" }}
          />
        </fieldset>
        {clients.isError && (
          <InlineAlert tone="error">{safeMessage(clients.error)}</InlineAlert>
        )}
        {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      </FormPage>
    </Dialog>
  );
}
