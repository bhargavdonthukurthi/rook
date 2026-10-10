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
import { useResourceAction } from "../../api/resource-hooks";
import { projectsApi } from "../../api/projects";
import type { Project, Milestone, Expense } from "../../api/resource-schemas";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import {
  milestoneFormSchema,
  milestonePayload,
  expenseFormSchema,
  expensePayload,
  type MilestoneForm,
  type ExpenseForm,
} from "./schemas";
export function MilestoneDialog({
  project,
  current,
  close,
}: {
  project: Project;
  current?: Milestone;
  close: () => void;
}) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const form = useForm<MilestoneForm>({
    resolver: zodResolver(milestoneFormSchema),
    defaultValues: {
      title: current?.title ?? "",
      billing_percentage: String(current?.billing_percentage ?? ""),
      status: current?.status ?? "Pending",
    },
  });
  const action = useResourceAction((e) =>
    mapFormError(
      e,
      form.setError,
      Object.keys(form.getValues()) as Path<MilestoneForm>[],
    ),
  );
  return (
    <Dialog
      open
      title={current ? "Edit milestone" : "Add milestone"}
      description="Billing percentage against this project’s contract value."
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
    >
      <FormPage
        title="Milestone details"
        unsaved={form.formState.isDirty}
        onSubmit={form.handleSubmit(async (v) => {
          if (
            await action.run(
              () =>
                projectsApi.saveMilestone(
                  store.api,
                  context,
                  project.id,
                  milestonePayload(v, project.contract_value, current),
                  current?.id,
                ),
              ["milestones"],
            )
          ) {
            form.reset(v);
            close();
          }
        })}
        saveActions={
          <Button type="submit" pending={action.pending}>
            Save milestone
          </Button>
        }
      >
        <fieldset className="field-stack" disabled={action.pending}>
          <RHFField
            control={form.control}
            name="title"
            label="Milestone title"
            required
          />
          <RHFField
            control={form.control}
            name="billing_percentage"
            label="Billing percentage (%)"
            required
            inputProps={{ inputMode: "decimal" }}
          />
          <RHFSelect
            control={form.control}
            name="status"
            label="Status"
            options={["Pending", "Approved", "Invoiced"].map((value) => ({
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
export function ExpenseDialog({
  project,
  current,
  close,
}: {
  project: Project;
  current?: Expense;
  close: () => void;
}) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const form = useForm<ExpenseForm>({
    resolver: zodResolver(expenseFormSchema),
    defaultValues: {
      type: current?.type ?? "Labor",
      description: current?.description ?? "",
      amount: String(current?.amount ?? ""),
      date_logged:
        current?.date_logged.slice(0, 10) ??
        new Date().toLocaleDateString("en-CA"),
    },
  });
  const action = useResourceAction((e) =>
    mapFormError(
      e,
      form.setError,
      Object.keys(form.getValues()) as Path<ExpenseForm>[],
    ),
  );
  return (
    <Dialog
      open
      title={current ? "Edit expense" : "Log expense"}
      description="Record a project expense in organization currency."
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
    >
      <FormPage
        title="Expense details"
        unsaved={form.formState.isDirty}
        onSubmit={form.handleSubmit(async (v) => {
          if (
            await action.run(
              () =>
                projectsApi.saveExpense(
                  store.api,
                  context,
                  project.id,
                  expensePayload(v, current),
                  current?.id,
                ),
              ["expenses"],
            )
          ) {
            form.reset(v);
            close();
          }
        })}
        saveActions={
          <Button type="submit" pending={action.pending}>
            Save expense
          </Button>
        }
      >
        <fieldset className="field-stack" disabled={action.pending}>
          <RHFSelect
            control={form.control}
            name="type"
            label="Expense category"
            options={[
              "Labor",
              "Materials",
              "Equipment",
              "Subcontractor",
              "Other",
            ].map((value) => ({ value, label: value }))}
          />
          <RHFField
            control={form.control}
            name="description"
            label="Description"
            required
          />
          <RHFField
            control={form.control}
            name="amount"
            label={`Amount (${organization.currency})`}
            required
            inputProps={{ inputMode: "decimal" }}
          />
          <RHFField
            control={form.control}
            name="date_logged"
            label="Expense date"
            inputProps={{ type: "date" }}
          />
        </fieldset>
        {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      </FormPage>
    </Dialog>
  );
}
