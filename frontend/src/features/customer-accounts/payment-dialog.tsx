import { useMemo } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  Button,
  FormDialog,
  FormErrorSummary,
  MoneyText,
  RHFMoneyInput,
  RHFSelect,
  RHFTextarea,
} from "../../design-system";
import {
  accountsApi,
  ledgerResources,
  useSettlementPreview,
  type AccountEntry,
} from "../../api/accounts";
import { useWriteKey } from "../../api/idempotency";
import { useResourceAction } from "../../api/resource-hooks";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { today } from "../../domain/dates";
import { formatMoney } from "../../domain/money";
import { EntryDateField } from "./entry-parts";
import { methodOptions } from "./model";
import {
  mapAccountErrors,
  paymentFormSchema,
  paymentPayload,
  type PaymentForm,
} from "./schemas";
import "./sale.css";
import { useDebounced } from "./use-debounced";

const labels: Record<string, string> = {
  entry_date: "Payment date",
  amount_minor: "Amount received",
  method: "Payment method",
  note: "Note",
};
/** How long the amount must stay unchanged before the preview is requested. */
const PREVIEW_DELAY_MS = 300;

/** What the entered amount will clear, from the oldest bill down; refreshed as the amount or the date is typed. */
function SettlementPreviewPanel({
  clientId,
  amount,
  entryDate,
  currency,
}: {
  clientId: number;
  amount: number | null;
  entryDate: string;
  currency: string;
}) {
  // The request waits until the amount and date stop changing; a superseded request is aborted by its key changing.
  const wanted = useMemo(() => ({ amount, entryDate }), [amount, entryDate]);
  const settled = useDebounced(wanted, PREVIEW_DELAY_MS);
  const preview = useSettlementPreview(
    clientId,
    settled.amount,
    settled.entryDate,
  );
  if (amount === null || amount <= 0)
    return (
      <p className="text-secondary">
        Enter the amount to see which bills it will clear.
      </p>
    );
  if (preview.isError)
    return (
      <p role="status" className="text-secondary">
        The preview is unavailable. You can still record the payment.
      </p>
    );
  // Wait for the answer to the amount and date on screen so a stale preview is never shown next to a new amount.
  if (
    !preview.data ||
    settled.amount !== amount ||
    settled.entryDate !== entryDate ||
    preview.data.amount_minor !== amount
  )
    return (
      <p role="status" className="text-secondary">
        Checking which bills this will clear…
      </p>
    );
  const { settles, credit_left_minor: creditLeft } = preview.data;
  return (
    <section aria-label="Settlement preview" className="field-stack">
      <h3>This payment will clear</h3>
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
                  still unpaid
                </span>
              ) : (
                <span className="text-secondary"> — paid in full</span>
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
            is more than the customer owes. It stays on the account as credit
            for their next bills.
          </span>
        </p>
      )}
    </section>
  );
}

/** What the customer owes now, in words: shown above the amount so the person knows what to ask for. */
function owesText(balanceMinor: number, currency: string): string {
  if (balanceMinor > 0)
    return `Currently owes ${formatMoney(balanceMinor, currency)}`;
  if (balanceMinor < 0)
    return `Has ${formatMoney(-balanceMinor, currency)} credit with you`;
  return "Currently owes nothing";
}

export function PaymentDialog({
  clientId,
  clientName,
  balanceMinor,
  close,
  onRecorded,
  quiet = false,
}: {
  clientId: number;
  clientName: string;
  /** What the customer owes now (negative: credit), when the page knows it. */
  balanceMinor?: number;
  close: () => void;
  onRecorded?: (entry: AccountEntry, customerName: string) => void;
  /** No "Payment recorded" toast from the dialog: the caller announces it (with a receipt action) in `onRecorded`. */
  quiet?: boolean;
}) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const currency = organization.currency;
  const write = useWriteKey();
  const startDate = useMemo(() => today(organization), [organization]);
  const form = useForm<PaymentForm>({
    resolver: zodResolver(paymentFormSchema),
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
  const [amount, entryDate] = useWatch({
    control: form.control,
    name: ["amount_minor", "entry_date"],
  });
  const owed =
    balanceMinor !== undefined && balanceMinor > 0 ? balanceMinor : 0;
  return (
    <FormDialog
      open
      title={`Record payment from ${clientName}`}
      description="The amount clears the oldest unpaid bills first."
      submitLabel="Save payment"
      dirty={form.formState.isDirty}
      pending={action.pending}
      error={action.error}
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
      onSubmit={form.handleSubmit(async (v) => {
        // One request per attempt; a retry after a failure reuses the key so the server never records it twice.
        await write.once(async () => {
          let entry: AccountEntry | undefined;
          const ok = await action.run(
            async () => {
              entry = await accountsApi.recordPayment(
                store.api,
                context,
                clientId,
                paymentPayload(v),
                { idempotencyKey: write.key() },
              );
            },
            ledgerResources,
            quiet ? "" : "Payment recorded.",
          );
          if (!ok) return;
          write.renew();
          form.reset(v);
          close();
          if (entry) onRecorded?.(entry, clientName);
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
        {balanceMinor !== undefined && (
          <p className="entry-owes">{owesText(balanceMinor, currency)}</p>
        )}
        <RHFMoneyInput
          control={form.control}
          name="amount_minor"
          label={labels.amount_minor!}
          currency={currency}
          required
          labelAction={
            balanceMinor !== undefined ? (
              <Button
                className="entry-paid-action"
                variant="ghost"
                size="xs"
                disabled={owed <= 0}
                onClick={() =>
                  form.setValue("amount_minor", owed, {
                    shouldDirty: true,
                    shouldValidate: true,
                  })
                }
              >
                Pay full balance
              </Button>
            ) : undefined
          }
        />
        <SettlementPreviewPanel
          clientId={clientId}
          amount={typeof amount === "number" ? amount : null}
          entryDate={entryDate ?? ""}
          currency={currency}
        />
        <div className="entry-grid entry-grid-2">
          <EntryDateField
            control={form.control}
            name="entry_date"
            label={labels.entry_date!}
          />
          <RHFSelect
            control={form.control}
            name="method"
            label={labels.method!}
            options={methodOptions}
          />
        </div>
        <RHFTextarea control={form.control} name="note" label={labels.note!} />
      </div>
    </FormDialog>
  );
}
