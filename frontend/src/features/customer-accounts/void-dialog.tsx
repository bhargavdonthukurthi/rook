import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { FormDialog, RHFTextarea } from "../../design-system";
import {
  accountResources,
  accountsApi,
  type AccountEntry,
} from "../../api/accounts";
import { useWriteKey } from "../../api/idempotency";
import { useResourceAction } from "../../api/resource-hooks";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { formatMoney } from "../../domain/money";
import { mapAccountErrors, voidFormSchema, type VoidForm } from "./schemas";
import "./sale.css";

/** "owes Rs 70", "has Rs 20 credit", "owes nothing": a balance in the words a shop owner uses. */
function balanceWords(balanceMinor: number, currency: string): string {
  if (balanceMinor > 0) return `owes ${formatMoney(balanceMinor, currency)}`;
  if (balanceMinor < 0)
    return `has ${formatMoney(-balanceMinor, currency)} credit`;
  return "owes nothing";
}

/**
 * What voiding does to the customer's balance, in one sentence. A sale or return with its own payment or refund is
 * voided together with it, so the balance does not move; any other entry takes its amount off (a bill) or puts it back
 * (a payment). Null when the balance is not known.
 */
export function voidEffect(
  entry: AccountEntry,
  balanceMinor: number | undefined,
  customer: string,
  currency: string,
): string {
  if (balanceMinor === undefined) return "";
  const pair =
    (entry.entry_type === "SALE" || entry.entry_type === "RETURN") &&
    entry.related_entry_id !== null;
  const change = pair
    ? 0
    : entry.direction === "DEBIT"
      ? -entry.amount_minor
      : entry.amount_minor;
  const after = balanceMinor + change;
  if (change === 0)
    return `The balance stays the same: ${customer} ${balanceWords(balanceMinor, currency)}.`;
  return `After voiding, ${customer} ${balanceWords(after, currency)} (now ${balanceWords(balanceMinor, currency)}).`;
}

/**
 * Void an entry (managers). The reason is required and kept on the entry; the entry stays visible but no longer
 * counts. The server's refusal (for example a conflict) is shown under the field and the dialog stays open.
 */
export function VoidDialog({
  entry,
  customerName,
  balanceMinor,
  close,
}: {
  entry: AccountEntry;
  customerName?: string;
  /** What the customer owes now (negative: credit); with it the dialog says what voiding changes. */
  balanceMinor?: number;
  close: () => void;
}) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const write = useWriteKey();
  const form = useForm<VoidForm>({
    resolver: zodResolver(voidFormSchema),
    defaultValues: { reason: "" },
  });
  const action = useResourceAction(
    (error) => mapAccountErrors(error, form.setError),
    { waitForRefresh: false },
  );
  const what = entry.reference_no
    ? `${entry.reference_no}`
    : entry.entry_type.toLowerCase();
  return (
    <FormDialog
      open
      destructive
      title={`Void ${what}`}
      description={
        entry.related_entry_id
          ? "This entry and the payment linked to it will stop counting. Stock is put back for sold items. This cannot be undone."
          : "This entry will stop counting towards the balance. Stock is put back for sold items. This cannot be undone."
      }
      submitLabel="Void entry"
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
              accountsApi.voidEntry(
                store.api,
                context,
                entry.id,
                v.reason.trim(),
                { idempotencyKey: write.key() },
              ),
            accountResources,
            "Entry voided.",
          );
          if (!ok) return;
          write.renew();
          form.reset(v);
          close();
        });
      })}
    >
      {balanceMinor !== undefined && (
        <p className="entry-owes">
          {voidEffect(
            entry,
            balanceMinor,
            customerName ?? "The customer",
            organization.currency,
          )}
        </p>
      )}
      <RHFTextarea
        control={form.control}
        name="reason"
        label="Reason"
        required
      />
    </FormDialog>
  );
}
