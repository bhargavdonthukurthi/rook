import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  FormDialog,
  FormErrorSummary,
  RHFField,
  RHFMoneyInput,
  RHFSelect,
  RHFTextarea,
} from "../../design-system";
import { accountResources, accountsApi } from "../../api/accounts";
import { useResourceAction } from "../../api/resource-hooks";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { localCalendarDate } from "../../domain/dates";
import { methodOptions } from "./model";
import {
  adjustmentFormSchema,
  adjustmentPayload,
  mapAccountErrors,
  refundFormSchema,
  refundPayload,
  type AdjustmentForm,
  type RefundForm,
} from "./schemas";

const labels: Record<string, string> = {
  entry_date: "Date",
  direction: "Effect on the balance",
  amount_minor: "Amount",
  method: "Method",
  note: "Note",
};

type Props = { clientId: number; clientName: string; close: () => void };

/** Manager-only correction: raises or lowers what the customer owes, with a required note. */
export function AdjustmentDialog({ clientId, clientName, close }: Props) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const form = useForm<AdjustmentForm>({
    resolver: zodResolver(adjustmentFormSchema),
    defaultValues: {
      entry_date: localCalendarDate(new Date()),
      direction: "DEBIT",
      amount_minor: undefined,
      note: "",
    },
  });
  const action = useResourceAction((error) =>
    mapAccountErrors(error, form.setError),
  );
  return (
    <FormDialog
      open
      title={`Adjust the account of ${clientName}`}
      description="Use this to correct the balance. The note is kept on the statement."
      submitLabel="Save adjustment"
      dirty={form.formState.isDirty}
      pending={action.pending}
      error={action.error}
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
      onSubmit={form.handleSubmit(async (v) => {
        const ok = await action.run(
          () =>
            accountsApi.recordAdjustment(
              store.api,
              context,
              clientId,
              adjustmentPayload(v),
            ),
          accountResources,
          "Adjustment recorded.",
        );
        if (ok) {
          form.reset(v);
          close();
        }
      })}
    >
      {form.formState.submitCount > 0 && (
        <FormErrorSummary
          errors={form.formState.errors}
          getLabel={(path) => labels[path] ?? path}
        />
      )}
      <RHFSelect
        control={form.control}
        name="direction"
        label={labels.direction!}
        options={[
          { value: "DEBIT", label: "Customer owes more" },
          { value: "CREDIT", label: "Customer owes less" },
        ]}
      />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <RHFMoneyInput
          control={form.control}
          name="amount_minor"
          label={labels.amount_minor!}
          currency={organization.currency}
          required
        />
        <RHFField
          control={form.control}
          name="entry_date"
          label={labels.entry_date!}
          required
          inputProps={{ type: "date" }}
        />
      </div>
      <RHFTextarea
        control={form.control}
        name="note"
        label={labels.note!}
        required
      />
    </FormDialog>
  );
}

/** Manager-only cash refund to the customer (adds to what they owe, or reduces their credit). */
export function RefundDialog({ clientId, clientName, close }: Props) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const form = useForm<RefundForm>({
    resolver: zodResolver(refundFormSchema),
    defaultValues: {
      entry_date: localCalendarDate(new Date()),
      amount_minor: undefined,
      method: "cash",
      note: "",
    },
  });
  const action = useResourceAction((error) =>
    mapAccountErrors(error, form.setError),
  );
  return (
    <FormDialog
      open
      title={`Refund ${clientName}`}
      description="Money paid back to the customer, for example credit they no longer want to keep."
      submitLabel="Save refund"
      dirty={form.formState.isDirty}
      pending={action.pending}
      error={action.error}
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
      onSubmit={form.handleSubmit(async (v) => {
        const ok = await action.run(
          () =>
            accountsApi.recordRefund(
              store.api,
              context,
              clientId,
              refundPayload(v),
            ),
          accountResources,
          "Refund recorded.",
        );
        if (ok) {
          form.reset(v);
          close();
        }
      })}
    >
      {form.formState.submitCount > 0 && (
        <FormErrorSummary
          errors={form.formState.errors}
          getLabel={(path) => labels[path] ?? path}
        />
      )}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <RHFMoneyInput
          control={form.control}
          name="amount_minor"
          label={labels.amount_minor!}
          currency={organization.currency}
          required
        />
        <RHFField
          control={form.control}
          name="entry_date"
          label={labels.entry_date!}
          required
          inputProps={{ type: "date" }}
        />
      </div>
      <RHFSelect
        control={form.control}
        name="method"
        label={labels.method!}
        options={methodOptions}
      />
      <RHFTextarea control={form.control} name="note" label={labels.note!} />
    </FormDialog>
  );
}
