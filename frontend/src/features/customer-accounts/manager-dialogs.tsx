import { useMemo } from "react";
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
import { accountsApi, ledgerResources } from "../../api/accounts";
import { useWriteKey } from "../../api/idempotency";
import { useResourceAction } from "../../api/resource-hooks";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { today } from "../../domain/dates";
import { formatMoney } from "../../domain/money";
import { methodOptions } from "./model";
import {
  adjustmentFormSchema,
  adjustmentPayload,
  mapAccountErrors,
  refundFormSchemaFor,
  refundPayload,
  type AdjustmentForm,
  type RefundForm,
} from "./schemas";
import "./sale.css";

const labels: Record<string, string> = {
  entry_date: "Date",
  direction: "Effect on the balance",
  amount_minor: "Amount",
  method: "Method",
  note: "Note",
};

type Props = { clientId: number; clientName: string; close: () => void };
type RefundProps = Props & {
  /** The credit the customer has with you now; a refund cannot be more than this. Unknown: no cap. */
  creditMinor?: number;
};

/** Manager-only correction: raises or lowers what the customer owes, with a required note. */
export function AdjustmentDialog({ clientId, clientName, close }: Props) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const write = useWriteKey();
  const startDate = useMemo(() => today(organization), [organization]);
  const form = useForm<AdjustmentForm>({
    resolver: zodResolver(adjustmentFormSchema),
    defaultValues: {
      entry_date: startDate,
      direction: "DEBIT",
      amount_minor: undefined,
      note: "",
    },
  });
  const action = useResourceAction(
    (error) => mapAccountErrors(error, form.setError),
    { waitForRefresh: false },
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
        await write.once(async () => {
          const ok = await action.run(
            () =>
              accountsApi.recordAdjustment(
                store.api,
                context,
                clientId,
                adjustmentPayload(v),
                { idempotencyKey: write.key() },
              ),
            ledgerResources,
            "Adjustment recorded.",
          );
          if (!ok) return;
          write.renew();
          form.reset(v);
          close();
        });
      })}
    >
      <div className="entry-form entry-form-compact">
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
        <div className="entry-grid entry-grid-2">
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
      </div>
    </FormDialog>
  );
}

/** Manager-only refund of money to the customer, paid out of the credit they have with you. */
export function RefundDialog({
  clientId,
  clientName,
  creditMinor,
  close,
}: RefundProps) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const write = useWriteKey();
  const startDate = useMemo(() => today(organization), [organization]);
  const schema = useMemo(
    () =>
      refundFormSchemaFor(
        creditMinor === undefined
          ? null
          : {
              maxMinor: creditMinor,
              message:
                creditMinor > 0
                  ? `A refund cannot be more than the ${formatMoney(creditMinor, organization.currency)} credit ${clientName} has.`
                  : `${clientName} has no credit to refund.`,
            },
      ),
    [creditMinor, clientName, organization.currency],
  );
  const form = useForm<RefundForm>({
    resolver: zodResolver(schema),
    defaultValues: {
      entry_date: startDate,
      amount_minor: undefined,
      method: "cash",
      note: "",
    },
  });
  const action = useResourceAction(
    (error) => mapAccountErrors(error, form.setError),
    { waitForRefresh: false },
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
        await write.once(async () => {
          const ok = await action.run(
            () =>
              accountsApi.recordRefund(
                store.api,
                context,
                clientId,
                refundPayload(v),
                { idempotencyKey: write.key() },
              ),
            ledgerResources,
            "Refund recorded.",
          );
          if (!ok) return;
          write.renew();
          form.reset(v);
          close();
        });
      })}
    >
      <div className="entry-form entry-form-compact">
        {form.formState.submitCount > 0 && (
          <FormErrorSummary
            errors={form.formState.errors}
            getLabel={(path) => labels[path] ?? path}
          />
        )}
        {creditMinor !== undefined && (
          <p className="entry-owes">
            {creditMinor > 0
              ? `${clientName} has ${formatMoney(creditMinor, organization.currency)} credit. You can refund up to this much.`
              : `${clientName} has no credit to refund.`}
          </p>
        )}
        <div className="entry-grid entry-grid-2">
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
      </div>
    </FormDialog>
  );
}
