import { useEffect, useRef } from "react";
import { z } from "zod";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  Dialog,
  ConfirmDialog,
  Button,
  RHFField,
  RHFSelect,
  RHFTextarea,
  InlineAlert,
} from "../../design-system";
import { FormPage } from "../../layouts";
import { dateOnlySchema, localCalendarDate } from "../../domain/dates";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { employeesApi } from "../../api/employees";
import { useResourceAction } from "../../api/resource-hooks";
import { useEmployees, workforceResources } from "./hooks";
import type { Employee } from "./model";
const schema = z.object({
  leaving_date: z
    .string()
    .refine((v) => dateOnlySchema.safeParse(v).success, "Enter a valid date."),
  termination_reason: z.string(),
  notes: z.string(),
  manager: z.string(),
});
export function LifecycleDialog({
  employee,
  kind,
  close,
  onSaved,
}: {
  employee: Employee;
  kind: "terminate" | "archive" | "restore" | "delete";
  close: () => void;
  onSaved?: (row: Employee | undefined) => void;
}) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const action = useResourceAction();
  const lifetime = useRef({ active: true });
  useEffect(() => {
    const owner = { active: true };
    lifetime.current = owner;
    return () => {
      owner.active = false;
    };
  }, [employee.id, kind, context]);
  const managers = useEmployees(kind === "terminate");
  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: {
      leaving_date: localCalendarDate(new Date()),
      termination_reason: "",
      notes: "",
      manager: "",
    },
  });
  const run = async () => {
    const owner = lifetime.current;
    return action.run(async () => {
      const v = form.getValues();
      const saved =
        kind === "delete"
          ? await employeesApi.remove(store.api, context, employee.id)
          : await employeesApi.lifecycle(
              store.api,
              context,
              employee.id,
              kind,
              kind === "terminate"
                ? {
                    leaving_date: v.leaving_date,
                    termination_reason: v.termination_reason,
                    notes: v.notes,
                    reassign_reports_to_manager_id: v.manager
                      ? Number(v.manager)
                      : null,
                  }
                : undefined,
            );
      // The write still resolves for captured-context invalidation after this record unmounts.
      if (
        owner.active &&
        lifetime.current === owner &&
        store.isCurrent(context)
      ) {
        form.reset(v);
        onSaved?.(saved || undefined);
        close();
      }
    }, workforceResources);
  };
  if (kind !== "terminate")
    return (
      <>
        <ConfirmDialog
          open
          title={`${kind[0]!.toUpperCase() + kind.slice(1)} employee`}
          description={
            kind === "delete"
              ? `Permanently delete ${employee.name}? History or direct reports can prevent deletion; archive or terminate to preserve history.`
              : kind === "restore"
                ? `Restore ${employee.name} to Active? Existing leaving and termination dates are retained by the server.`
                : `Archive ${employee.name}? Historical records remain available.`
          }
          confirmLabel={`Confirm ${kind}`}
          onConfirm={async () => {
            if (!(await run()))
              throw Error("The action could not be completed.");
          }}
          onOpenChange={(open) => {
            if (!open && lifetime.current.active && store.isCurrent(context))
              close();
          }}
        />
        {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      </>
    );
  return (
    <Dialog
      open
      title="Terminate employment"
      description={`Close employment for ${employee.name} while preserving history.`}
      onOpenChange={(open) => {
        if (
          !open &&
          !action.pending &&
          lifetime.current.active &&
          store.isCurrent(context)
        )
          close();
      }}
    >
      <FormPage
        title="Termination details"
        unsaved={form.formState.isDirty}
        onSubmit={(event) => {
          void form.handleSubmit(async () => {
            await run();
          })(event);
        }}
        saveActions={
          <Button type="submit" pending={action.pending}>
            Confirm termination
          </Button>
        }
      >
        <fieldset disabled={action.pending} className="field-stack">
          <RHFField
            control={form.control}
            name="leaving_date"
            label="Leaving date"
            inputProps={{ type: "date" }}
            required
          />
          <RHFField
            control={form.control}
            name="termination_reason"
            label="Termination reason"
          />
          <RHFTextarea
            control={form.control}
            name="notes"
            label="Handover notes"
          />
          {employee.direct_reports_count > 0 && (
            <>
              <p>
                This employee manages {employee.direct_reports_count} direct
                reports. Leaving reports unassigned removes their reporting
                manager.
              </p>
              <RHFSelect
                control={form.control}
                name="manager"
                label="Reassign direct reports"
                disabled={managers.isPending || managers.isError}
                options={[
                  { value: "", label: "Leave unassigned" },
                  ...(managers.data ?? [])
                    .filter(
                      (r) =>
                        r.id !== employee.id &&
                        !["Terminated", "Archived"].includes(r.status),
                    )
                    .map((r) => ({ value: String(r.id), label: r.name })),
                ]}
              />
            </>
          )}
        </fieldset>
        {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      </FormPage>
    </Dialog>
  );
}
