import { useMemo } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  FormDialog,
  FormErrorSummary,
  RHFField,
  RHFMoneyInput,
  RHFTextarea,
} from "../../design-system";
import { accountsApi, ledgerResources } from "../../api/accounts";
import { useWriteKey } from "../../api/idempotency";
import { useResourceAction } from "../../api/resource-hooks";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { today } from "../../domain/dates";
import {
  mapAccountErrors,
  openingFormSchema,
  openingPayload,
  type OpeningForm,
} from "./schemas";
import "./sale.css";

const labels: Record<string, string> = {
  entry_date: "Balance as of",
  amount_minor: "Amount owed",
  due_date: "Due date",
  note: "Note",
};

/** What the customer already owed before this app was used. Only one active previous balance is allowed. */
export function OpeningDialog({
  clientId,
  clientName,
  close,
}: {
  clientId: number;
  clientName: string;
  close: () => void;
}) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const write = useWriteKey();
  const startDate = useMemo(() => today(organization), [organization]);
  const form = useForm<OpeningForm>({
    resolver: zodResolver(openingFormSchema),
    defaultValues: {
      entry_date: startDate,
      amount_minor: undefined,
      due_date: "",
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
      title={`Previous balance for ${clientName}`}
      description="What this customer already owed before you started using this app. It is cleared first."
      submitLabel="Save previous balance"
      dirty={form.formState.isDirty}
      pending={action.pending}
      error={action.error}
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
      onSubmit={form.handleSubmit(async (v) => {
        // One request per attempt; a retry after a failure reuses the key so the server never records it twice.
        await write.once(async () => {
          const ok = await action.run(
            () =>
              accountsApi.setOpeningBalance(
                store.api,
                context,
                clientId,
                openingPayload(v),
                { idempotencyKey: write.key() },
              ),
            ledgerResources,
            "Previous balance saved.",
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
        <RHFMoneyInput
          control={form.control}
          name="amount_minor"
          label={labels.amount_minor!}
          currency={organization.currency}
          required
        />
        <div className="entry-grid entry-grid-2">
          <RHFField
            control={form.control}
            name="entry_date"
            label={labels.entry_date!}
            required
            inputProps={{ type: "date" }}
          />
          <RHFField
            control={form.control}
            name="due_date"
            label={labels.due_date!}
            hint="Leave empty to use the customer's credit days."
            inputProps={{ type: "date" }}
          />
        </div>
        <RHFTextarea control={form.control} name="note" label={labels.note!} />
      </div>
    </FormDialog>
  );
}
