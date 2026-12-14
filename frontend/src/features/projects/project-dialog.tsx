import { useEffect } from "react";
import { mapFormError } from "../../auth/form-errors";
import { useForm, type Path } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  FormDialog,
  FormErrorSummary,
  RHFField,
  RHFCombobox,
  RHFSelect,
  RHFTextarea,
  InlineAlert,
} from "../../design-system";
import { useResourceAction } from "../../api/resource-hooks";
import { useClientSearch } from "../../api/record-search";
import { projectsApi } from "../../api/projects";
import type { Project } from "../../api/resource-schemas";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { safeMessage } from "../../api/errors";
import { localCalendarDate } from "../../domain/dates";
import { projectFormSchema, projectPayload, type ProjectForm } from "./schemas";
const fieldLabels: Record<string, string> = {
  name: "Project name",
  tagline: "Short description / Scope",
  client_id: "Client profile",
  contract_value: "Contract value",
  status: "Status",
  priority: "Priority",
  po_number: "Client PO / Contract reference",
  site_address: "Site address",
  start_date: "Start date",
  end_date: "Target end date",
};
export function ProjectDialog({
  current,
  prefill,
  close,
}: {
  current?: Project;
  prefill?: {
    name?: string;
    tagline?: string;
    client_id?: string;
    client_name?: string;
    site_address?: string;
    po_number?: string;
  };
  close: () => void;
}) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const form = useForm<ProjectForm>({
    resolver: zodResolver(projectFormSchema),
    defaultValues: {
      name: current?.name ?? prefill?.name ?? "",
      tagline: current?.tagline ?? prefill?.tagline ?? "",
      client_id: String(current?.client_id ?? prefill?.client_id ?? ""),
      contract_value: String(current?.contract_value ?? ""),
      status: current?.status ?? "Active",
      priority: String(current?.meta_json.priority ?? "Medium"),
      po_number: String(current?.meta_json.po_number ?? prefill?.po_number ?? ""),
      site_address: String(
        current?.meta_json.site_address ?? prefill?.site_address ?? "",
      ),
      start_date:
        current?.start_date.slice(0, 10) ?? localCalendarDate(new Date()),
      end_date: current?.end_date?.slice(0, 10) ?? "",
    },
  });
  const selectedClient = Number(form.watch("client_id")) || undefined;
  const clients = useClientSearch(true, selectedClient);
  const setClientQuery = clients.setQuery;
  useEffect(() => {
    if (!current && !prefill?.client_id && prefill?.client_name) setClientQuery(prefill.client_name);
  }, [setClientQuery, current, prefill?.client_id, prefill?.client_name]);
  useEffect(() => {
    if (current || !clients.data || clients.data.length === 0) return;
    const currentId = form.getValues("client_id");
    if (currentId) return;
    if (prefill?.client_id) {
      const hasExact = clients.data.some(
        (c) => String(c.id) === prefill.client_id,
      );
      if (hasExact) {
        form.setValue("client_id", prefill.client_id);
        return;
      }
    }
    const targetName = prefill?.client_name?.trim().toLowerCase();
    if (targetName) {
      const matched = clients.data.find(
        (c) => c.name.trim().toLowerCase() === targetName,
      );
      if (matched) {
        form.setValue("client_id", String(matched.id));
      }
    }
  }, [clients.data, current, form, prefill?.client_id, prefill?.client_name]);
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
    <FormDialog
      open
      title={current ? "Edit project" : "Create project"}
      description="Project scope, client and schedule."
      dirty={form.formState.isDirty}
      pending={action.pending}
      error={action.error}
      submitLabel="Save project"
      submitDisabled={clients.isPending || clients.isError}
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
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
    >
      <FormErrorSummary
        errors={form.formState.errors}
        getLabel={(path) => fieldLabels[path] ?? path}
      />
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
        hint="Briefly describe the deliverables (for example, Exterior MEP works)."
        required
      />
      <RHFCombobox
        control={form.control}
        name="client_id"
        label="Client profile"
        placeholder="Search clients"
        required
        clearable
        options={choices}
        onQueryChange={clients.setQuery}
        filterOptions={false}
        loading={clients.isFetching}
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
      <RHFTextarea
        control={form.control}
        name="site_address"
        label="Site address"
        inputProps={{
          rows: 3,
          autoComplete: "street-address",
          placeholder: "Plot / building, site location\nCity, Country",
        }}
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
      {clients.isError && (
        <InlineAlert tone="error">{safeMessage(clients.error)}</InlineAlert>
      )}
    </FormDialog>
  );
}
