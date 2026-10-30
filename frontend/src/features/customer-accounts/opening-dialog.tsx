import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  FormDialog,
  FormErrorSummary,
  RHFField,
  RHFMoneyInput,
  RHFTextarea,
} from "../../design-system";
import { accountResources, accountsApi } from "../../api/accounts";
import { useResourceAction } from "../../api/resource-hooks";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { localCalendarDate } from "../../domain/dates";
import {
  mapAccountErrors,
  openingFormSchema,
  openingPayload,
  type OpeningForm,
} from "./schemas";

const labels: Record<string, string> = {
  entry_date: "Balance as of",
  amount_minor: "Amount owed",
  due_date: "Due date",
  note: "Note",
};

/** What the customer already owed before this account was started. Only one active opening balance is allowed. */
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
  const form = useForm<OpeningForm>({
    resolver: zodResolver(openingFormSchema),
    defaultValues: {
      entry_date: localCalendarDate(new Date()),
      amount_minor: undefined,
      due_date: "",
      note: "",
    },
  });
  const action = useResourceAction((error) =>
    mapAccountErrors(error, form.setError),
  );
  return (
    <FormDialog
      open
      title={`Opening balance for ${clientName}`}
      description="The amount this customer owed before you started using the account. It is settled first."
      submitLabel="Save opening balance"
      dirty={form.formState.isDirty}
      pending={action.pending}
      error={action.error}
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
      onSubmit={form.handleSubmit(async (v) => {
        const ok = await action.run(
          () =>
            accountsApi.setOpeningBalance(
              store.api,
              context,
              clientId,
              openingPayload(v),
            ),
          accountResources,
          "Opening balance saved.",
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
      <RHFMoneyInput
        control={form.control}
        name="amount_minor"
        label={labels.amount_minor!}
        currency={organization.currency}
        required
      />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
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
    </FormDialog>
  );
}
