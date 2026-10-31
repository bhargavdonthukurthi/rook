import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  FormDialog,
  FormErrorSummary,
  MoneyText,
  RHFCheckbox,
  RHFField,
  RHFMoneyInput,
  RHFSelect,
  RHFTextarea,
} from "../../design-system";
import {
  accountResources,
  accountsApi,
  type ReturnResult,
} from "../../api/accounts";
import { useResourceAction } from "../../api/resource-hooks";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { localCalendarDate } from "../../domain/dates";
import { LineFields } from "./line-fields";
import { methodOptions } from "./model";
import {
  entryTotal,
  mapAccountErrors,
  returnDefaults,
  returnFormSchema,
  returnPayload,
  type ReturnForm,
} from "./schemas";
import { fieldLabel } from "./sale-dialog";

const labels: Record<string, string> = {
  entry_date: "Return date",
  note: "Note",
  mode: "Enter return as",
  amount_minor: "Return total",
  refund_now: "Refund the customer now",
  refund_method: "Refund method",
};

/** Goods or an amount coming back. It settles the oldest open bills like a payment; "refund now" pays it out instead. */
export function ReturnDialog({
  clientId,
  clientName,
  close,
  onRecorded,
}: {
  clientId: number;
  clientName: string;
  close: () => void;
  onRecorded?: (result: ReturnResult) => void;
}) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const currency = organization.currency;
  const form = useForm<ReturnForm>({
    resolver: zodResolver(returnFormSchema),
    defaultValues: returnDefaults(localCalendarDate(new Date())),
  });
  const action = useResourceAction((error) =>
    mapAccountErrors(error, form.setError),
  );
  const values = useWatch({ control: form.control }) as ReturnForm;
  const total = entryTotal({
    mode: values.mode ?? "lines",
    lines: values.lines ?? [],
    amount_minor: values.amount_minor ?? null,
  });
  return (
    <FormDialog
      open
      size="lg"
      title={`Record return from ${clientName}`}
      description="Returned goods reduce what the customer owes, or can be refunded now."
      submitLabel="Save return"
      dirty={form.formState.isDirty}
      pending={action.pending}
      error={action.error}
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
      onSubmit={form.handleSubmit(async (v) => {
        let result: ReturnResult | undefined;
        const ok = await action.run(
          async () => {
            result = await accountsApi.recordReturn(
              store.api,
              context,
              clientId,
              returnPayload(v),
            );
          },
          accountResources,
          v.refund_now ? "Return recorded and refunded." : "Return recorded.",
        );
        if (ok) {
          form.reset(v);
          close();
          if (result) onRecorded?.(result);
        }
      })}
    >
      {form.formState.submitCount > 0 && (
        <FormErrorSummary
          errors={form.formState.errors}
          getLabel={(path) => labels[path] ?? fieldLabel(path)}
        />
      )}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <RHFField
          control={form.control}
          name="entry_date"
          label={labels.entry_date!}
          required
          inputProps={{ type: "date" }}
        />
        <RHFSelect
          control={form.control}
          name="mode"
          label={labels.mode!}
          options={[
            { value: "lines", label: "Itemised lines" },
            { value: "total", label: "A single total" },
          ]}
        />
      </div>
      {values.mode === "total" ? (
        <RHFMoneyInput
          control={form.control}
          name="amount_minor"
          label={labels.amount_minor!}
          currency={currency}
          required
        />
      ) : (
        <LineFields
          control={form.control}
          setValue={form.setValue}
          getValues={form.getValues}
          errors={form.formState.errors}
          currency={currency}
        />
      )}
      <p aria-live="polite">
        <span className="text-secondary">Return total: </span>
        <strong>
          <MoneyText currency={currency} minor={total} />
        </strong>
      </p>
      <RHFCheckbox
        control={form.control}
        name="refund_now"
        label={labels.refund_now!}
        hint="Pays the amount back instead of reducing what the customer owes."
      />
      {values.refund_now && (
        <RHFSelect
          control={form.control}
          name="refund_method"
          label={labels.refund_method!}
          options={methodOptions}
        />
      )}
      <RHFTextarea control={form.control} name="note" label={labels.note!} />
    </FormDialog>
  );
}
