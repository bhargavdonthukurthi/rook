import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { mapFormError } from "../../auth/form-errors";
import { useForm, type Path } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  Checkbox,
  FormDialog,
  FormErrorSummary,
  FormField,
  Input,
  LoadingState,
  Button,
  RHFField,
  RHFCombobox,
  RHFSelect,
  RHFTextarea,
  InlineAlert,
  Select,
} from "../../design-system";
import { useResourceAction } from "../../api/resource-hooks";
import { useClientSearch } from "../../api/record-search";
import { projectsApi } from "../../api/projects";
import { customFieldsApi } from "../../api/custom-fields";
import { queryKey } from "../../auth/session";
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
  const customFieldDefsQuery = useQuery({
    queryKey: queryKey(context, "custom-fields", "project"),
    queryFn: ({ signal }) =>
      customFieldsApi.list(store.api, context, "project", signal),
    retry: false,
  });
  const customFieldDefs = customFieldDefsQuery.data ?? [];
  const existingCustomFields =
    current?.meta_json?.custom_fields &&
    typeof current.meta_json.custom_fields === "object" &&
    !Array.isArray(current.meta_json.custom_fields)
      ? (current.meta_json.custom_fields as Record<string, unknown>)
      : {};
  const [initialCustomValues] = useState<
    Record<string, string | boolean | null>
  >(() => {
    const initial: Record<string, string | boolean | null> = {};
    for (const [k, v] of Object.entries(existingCustomFields)) {
      if (typeof v === "boolean") initial[k] = v;
      else if (typeof v === "number" || typeof v === "string")
        initial[k] = String(v);
      else initial[k] = null;
    }
    return initial;
  });
  const [customValues, setCustomValues] = useState<
    Record<string, string | boolean | null>
  >(initialCustomValues);
  const [customError, setCustomError] = useState<string | null>(null);
  const customDirty = customFieldDefs.some((def) => {
    const before = initialCustomValues[def.field_key] ?? null;
    const after = customValues[def.field_key] ?? null;
    if (typeof before === "boolean" || typeof after === "boolean") {
      return before !== after;
    }
    return (
      String(before ?? "").trim() !== String(after ?? "").trim()
    );
  });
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
      dirty={form.formState.isDirty || customDirty}
      pending={action.pending}
      error={action.error}
      submitLabel="Save project"
      submitDisabled={
        clients.isPending ||
        clients.isError ||
        customFieldDefsQuery.isPending ||
        customFieldDefsQuery.isError
      }
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
      onSubmit={form.handleSubmit(async (v) => {
        if (customFieldDefsQuery.isPending || customFieldDefsQuery.isError)
          return;
        setCustomError(null);
        const cfPayload: Record<string, unknown> = { ...existingCustomFields };
        for (const def of customFieldDefs) {
          const raw = customValues[def.field_key];
          const hadExisting = Object.prototype.hasOwnProperty.call(
            existingCustomFields,
            def.field_key,
          );
          if (def.field_type === "boolean") {
            if (typeof raw === "boolean") cfPayload[def.field_key] = raw;
            else if (def.required && (!current || hadExisting))
              cfPayload[def.field_key] = false;
            else if (raw === null && hadExisting)
              cfPayload[def.field_key] = null;
            continue;
          }
          const str = typeof raw === "string" ? raw.trim() : "";
          if (!str) {
            if (def.required && (!current || hadExisting)) {
              setCustomError(`Custom field "${def.label}" is required.`);
              return;
            }
            if (hadExisting) cfPayload[def.field_key] = null;
            else delete cfPayload[def.field_key];
            continue;
          }
          if (def.field_type === "number") {
            const num = Number(str);
            if (!Number.isFinite(num)) {
              setCustomError(`Custom field "${def.label}" must be a valid number.`);
              return;
            }
            cfPayload[def.field_key] = num;
          } else {
            cfPayload[def.field_key] = str;
          }
        }
        const basePayload = projectPayload(v, current);
        const mergedMeta =
          customFieldDefs.length > 0 ||
          Object.keys(existingCustomFields).length > 0
            ? { ...basePayload.meta_json, custom_fields: cfPayload }
            : basePayload.meta_json;
        if (
          await action.run(
            () =>
              projectsApi.save(
                store.api,
                context,
                { ...basePayload, meta_json: mergedMeta },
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
      {customError && <InlineAlert tone="error">{customError}</InlineAlert>}
      {customFieldDefsQuery.isPending && (
        <LoadingState label="Loading custom fields" />
      )}
      {customFieldDefsQuery.isError && (
        <InlineAlert tone="error">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              Could not load custom fields:{" "}
              {safeMessage(customFieldDefsQuery.error)}
            </span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void customFieldDefsQuery.refetch()}
            >
              Retry
            </Button>
          </div>
        </InlineAlert>
      )}
      {customFieldDefs.map((def) => {
        const val = customValues[def.field_key];
        const hadExisting = Object.prototype.hasOwnProperty.call(
          existingCustomFields,
          def.field_key,
        );
        const showRequired = def.required && (!current || hadExisting);
        if (def.field_type === "boolean") {
          if (showRequired) {
            return (
              <Checkbox
                key={def.field_key}
                label={def.label}
                checked={val === true}
                onCheckedChange={(checked) =>
                  setCustomValues((prev) => ({
                    ...prev,
                    [def.field_key]: checked,
                  }))
                }
              />
            );
          }
          const boolStr = val === true ? "true" : val === false ? "false" : "";
          return (
            <FormField key={def.field_key} label={def.label}>
              <Select
                value={boolStr}
                onChange={(e) => {
                  const next = e.target.value;
                  setCustomValues((prev) => ({
                    ...prev,
                    [def.field_key]:
                      next === "true" ? true : next === "false" ? false : null,
                  }));
                }}
              >
                <option value="">— Not set —</option>
                <option value="true">Yes</option>
                <option value="false">No</option>
              </Select>
            </FormField>
          );
        }
        if (def.field_type === "select") {
          return (
            <FormField
              key={def.field_key}
              label={def.label}
              required={showRequired}
            >
              <Select
                value={typeof val === "string" ? val : ""}
                onChange={(e) =>
                  setCustomValues((prev) => ({
                    ...prev,
                    [def.field_key]: e.target.value,
                  }))
                }
              >
                <option value="">— Select —</option>
                {def.options.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </Select>
            </FormField>
          );
        }
        return (
          <FormField
            key={def.field_key}
            label={def.label}
            required={showRequired}
          >
            <Input
              type={def.field_type === "date" ? "date" : "text"}
              inputMode={def.field_type === "number" ? "decimal" : undefined}
              value={typeof val === "string" ? val : ""}
              onChange={(e) =>
                setCustomValues((prev) => ({
                  ...prev,
                  [def.field_key]: e.target.value,
                }))
              }
            />
          </FormField>
        );
      })}
      {clients.isError && (
        <InlineAlert tone="error">{safeMessage(clients.error)}</InlineAlert>
      )}
    </FormDialog>
  );
}
