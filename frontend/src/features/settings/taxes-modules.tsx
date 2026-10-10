import { mapFormError } from "../../auth/form-errors";
import { useState, useMemo } from "react";
import { useForm, type Path } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import type { ColumnDef } from "@tanstack/react-table";
import {
  Button,
  DataTable,
  Dialog,
  ConfirmDialog,
  RHFField,
  RHFCheckbox,
  InlineAlert,
  FormField,
  Input,
} from "../../design-system";
import { FormPage, FormSection } from "../../layouts";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { useResourceAction, useTaxes } from "../../api/resource-hooks";
import { settingsApi } from "../../api/settings";
import { organizationsApi } from "../../api/organizations";
import { canManage } from "../../auth/permissions";
import { safeMessage } from "../../api/errors";
import type { TaxRate } from "../../api/resource-schemas";
import { taxFormSchema, type TaxForm } from "./schemas";
import { moduleLabels, presets } from "../organizations/presets";
function TaxDialog({
  current,
  close,
}: {
  current?: TaxRate;
  close: () => void;
}) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const form = useForm<TaxForm>({
    resolver: zodResolver(taxFormSchema),
    defaultValues: {
      name: current?.name ?? "",
      percent: String(current?.percent ?? ""),
      is_default: current?.is_default ?? false,
    },
  });
  const action = useResourceAction((e) =>
    mapFormError(
      e,
      form.setError,
      Object.keys(form.getValues()) as Path<TaxForm>[],
    ),
  );
  return (
    <Dialog
      open
      title={current ? "Edit tax rate" : "Add tax rate"}
      description="Tax rate used by new documents."
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
    >
      <FormPage
        title="Tax rate"
        unsaved={form.formState.isDirty}
        onSubmit={form.handleSubmit(async (v) => {
          if (
            await action.run(
              () =>
                settingsApi.saveTax(
                  store.api,
                  context,
                  { ...v, percent: Number(v.percent) },
                  current?.id,
                ),
              ["taxes"],
            )
          ) {
            form.reset(v);
            close();
          }
        })}
        saveActions={
          <Button type="submit" pending={action.pending}>
            Save tax rate
          </Button>
        }
      >
        <fieldset className="field-stack" disabled={action.pending}>
          <RHFField control={form.control} name="name" label="Name" required />
          <RHFField
            control={form.control}
            name="percent"
            label="Percent"
            required
            inputProps={{ inputMode: "decimal" }}
          />
          <RHFCheckbox
            control={form.control}
            name="is_default"
            label="Default tax rate"
          />
        </fieldset>
        {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      </FormPage>
    </Dialog>
  );
}
export function TaxesSection() {
  const { store } = useAuth();
  const { context, role } = useWorkspace();
  const query = useTaxes();
  const action = useResourceAction();
  const [editing, setEditing] = useState<TaxRate | "new" | null>(null);
  const [removal, setRemoval] = useState<TaxRate | null>(null);
  const columns = useMemo<ColumnDef<TaxRate>[]>(
    () => [
      { accessorKey: "name", header: "Name" },
      { accessorKey: "percent", header: "Percent", meta: { align: "right" } },
      {
        accessorKey: "is_default",
        header: "Default",
        cell: ({ row }) => (row.original.is_default ? "Yes" : "No"),
      },
      {
        id: "actions",
        header: "Actions",
        cell: ({ row }) => (
          <div className="page-actions">
            {role !== "viewer" && (
              <Button variant="ghost" onClick={() => setEditing(row.original)}>
                Edit tax rate
              </Button>
            )}
            {canManage(role) && (
              <Button variant="ghost" onClick={() => setRemoval(row.original)}>
                Delete tax rate
              </Button>
            )}
          </div>
        ),
      },
    ],
    [role],
  );
  return (
    <FormSection title="Taxes & VAT">
      {role !== "viewer" && (
        <Button onClick={() => setEditing("new")}>Add tax rate</Button>
      )}
      <DataTable
        mode="client"
        label="Tax rates"
        columns={columns}
        data={query.data ?? []}
        getRowId={(r) => String(r.id)}
        loading={query.isPending}
        error={query.isError ? safeMessage(query.error) : undefined}
        onRetry={() => void query.refetch()}
      />
      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      {editing && (
        <TaxDialog
          current={editing === "new" ? undefined : editing}
          close={() => setEditing(null)}
        />
      )}{" "}
      {removal && (
        <ConfirmDialog
          open
          title="Delete tax rate"
          description={`Delete ${removal.name}?`}
          confirmLabel="Confirm deletion"
          onOpenChange={(open) => {
            if (!open) setRemoval(null);
          }}
          onConfirm={async () => {
            if (
              !(await action.run(
                () => settingsApi.removeTax(store.api, context, removal.id),
                ["taxes"],
              ))
            )
              throw Error("Delete failed");
            setRemoval(null);
          }}
        />
      )}
    </FormSection>
  );
}
export function ModulesSection() {
  const { store } = useAuth();
  const { context, role, modules } = useWorkspace();
  const action = useResourceAction();
  async function save(enabled_modules: string[]) {
    await action.run(
      () =>
        organizationsApi.updateModules(store.api, context, {
          enabled_modules: [
            ...new Set([...enabled_modules, "dashboard", "team"]),
          ],
        }),
      ["modules"],
      "Modules updated.",
    );
  }
  return (
    <FormSection title="Modules & Features">
      <p>Disabling a module hides tools and preserves records.</p>
      <div className="field-stack">
        {Object.entries(moduleLabels).map(([id, label]) => (
          <FormField key={id} label={label}>
            <Input
              type="checkbox"
              checked={
                modules.includes(id) || id === "dashboard" || id === "team"
              }
              disabled={
                !canManage(role) ||
                action.pending ||
                id === "dashboard" ||
                id === "team"
              }
              onChange={(e) =>
                void save(
                  e.target.checked
                    ? [...modules, id]
                    : modules.filter((m) => m !== id),
                )
              }
            />
          </FormField>
        ))}
      </div>
      {canManage(role) && (
        <>
          <h3>Industry presets</h3>
          <div className="page-actions">
            {Object.entries(presets).map(([id, preset]) => (
              <Button
                key={id}
                variant="secondary"
                disabled={action.pending}
                onClick={() => void save([...preset.modules])}
              >
                {preset.label}
              </Button>
            ))}
          </div>
          <p>
            Presets change the enabled module list. Saved currency, terms,
            branding and document defaults are preserved.
          </p>
        </>
      )}
      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      {action.notice && (
        <InlineAlert tone="success">{action.notice}</InlineAlert>
      )}
    </FormSection>
  );
}
