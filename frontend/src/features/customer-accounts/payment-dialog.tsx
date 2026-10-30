import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  FormDialog,
  FormErrorSummary,
  MoneyText,
  RHFField,
  RHFMoneyInput,
  RHFSelect,
  RHFTextarea,
} from "../../design-system";
import {
  accountResources,
  accountsApi,
  useSettlementPreview,
  type AccountEntry,
} from "../../api/accounts";
import { useResourceAction } from "../../api/resource-hooks";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { localCalendarDate } from "../../domain/dates";
import { methodOptions } from "./model";
import {
  mapAccountErrors,
  paymentFormSchema,
  paymentPayload,
  type PaymentForm,
} from "./schemas";
import { useDebounced } from "./use-debounced";

const labels: Record<string, string> = {
  entry_date: "Payment date",
  amount_minor: "Amount received",
  method: "Payment method",
  note: "Note",
};
/** How long the amount must stay unchanged before the preview is requested. */
const PREVIEW_DELAY_MS = 300;

/** What the entered amount will settle, from the oldest bill down; refreshed as the amount is typed. */
function SettlementPreviewPanel({
  clientId,
  amount,
  currency,
}: {
  clientId: number;
  amount: number | null;
  currency: string;
}) {
  const settled = useDebounced(amount, PREVIEW_DELAY_MS);
  const preview = useSettlementPreview(clientId, settled);
  if (amount === null || amount <= 0)
    return (
      <p className="text-secondary">
        Enter the amount to see which bills it will settle.
      </p>
    );
  if (preview.isError)
    return (
      <p role="status" className="text-secondary">
        The settlement preview is unavailable. You can still record the
        payment.
      </p>
    );
  // Wait for the answer to the amount on screen so a stale preview is never shown next to a new amount.
  if (!preview.data || settled !== amount || preview.data.amount_minor !== amount)
    return (
      <p role="status" className="text-secondary">
        Checking which bills this will settle…
      </p>
    );
  const { settles, credit_left_minor: creditLeft } = preview.data;
  return (
    <section aria-label="Settlement preview" className="field-stack">
      <h3>This payment will settle</h3>
      {settles.length === 0 ? (
        <p className="text-secondary">
          Nothing is owed yet, so the whole amount stays as credit.
        </p>
      ) : (
        <ul>
          {settles.map((settle) => (
            <li key={settle.entry_id}>
              <strong>{settle.reference_no || `#${settle.entry_id}`}</strong>
              {": "}
              <MoneyText currency={currency} minor={settle.amount_minor} />
              {settle.remaining_after_minor > 0 ? (
                <span className="text-secondary">
                  {" — part of the bill; "}
                  <MoneyText
                    currency={currency}
                    minor={settle.remaining_after_minor}
                  />{" "}
                  still open
                </span>
              ) : (
                <span className="text-secondary"> — settled in full</span>
              )}
            </li>
          ))}
        </ul>
      )}
      {creditLeft > 0 && (
        <p>
          <strong>
            <MoneyText currency={currency} minor={creditLeft} />
          </strong>{" "}
          <span className="text-secondary">
            credit left: more than the customer owes, kept on the account for
            later sales.
          </span>
        </p>
      )}
    </section>
  );
}

export function PaymentDialog({
  clientId,
  clientName,
  close,
  onRecorded,
}: {
  clientId: number;
  clientName: string;
  close: () => void;
  onRecorded?: (entry: AccountEntry) => void;
}) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const currency = organization.currency;
  const form = useForm<PaymentForm>({
    resolver: zodResolver(paymentFormSchema),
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
  const amount = useWatch({ control: form.control, name: "amount_minor" });
  return (
    <FormDialog
      open
      title={`Record payment from ${clientName}`}
      description="The amount settles the oldest open bills first."
      submitLabel="Save payment"
      dirty={form.formState.isDirty}
      pending={action.pending}
      error={action.error}
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
      onSubmit={form.handleSubmit(async (v) => {
        let entry: AccountEntry | undefined;
        const ok = await action.run(
          async () => {
            entry = await accountsApi.recordPayment(
              store.api,
              context,
              clientId,
              paymentPayload(v),
            );
          },
          accountResources,
          "Payment recorded.",
        );
        if (ok) {
          form.reset(v);
          close();
          if (entry) onRecorded?.(entry);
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
        currency={currency}
        required
      />
      <SettlementPreviewPanel
        clientId={clientId}
        amount={typeof amount === "number" ? amount : null}
        currency={currency}
      />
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
          name="method"
          label={labels.method!}
          options={methodOptions}
        />
      </div>
      <RHFTextarea control={form.control} name="note" label={labels.note!} />
    </FormDialog>
  );
}
