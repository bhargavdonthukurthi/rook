import { useId, useMemo } from "react";
import { useForm, useWatch, type Control } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  FormDialog,
  FormErrorSummary,
  RHFCheckbox,
  RHFMoneyInput,
  RHFSelect,
} from "../../design-system";
import {
  accountResources,
  accountsApi,
  type ReturnResult,
} from "../../api/accounts";
import { useWriteKey } from "../../api/idempotency";
import { useResourceAction } from "../../api/resource-hooks";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { can } from "../../auth/permissions";
import { today } from "../../domain/dates";
import { decimalMoney, exponentForCurrency } from "../../domain/money";
import {
  EntryDateField,
  EntrySection,
  EntrySummary,
  ModeToggle,
  NoteField,
} from "./entry-parts";
import { LineFields } from "./line-fields";
import { entryTotals, methodOptions, type TaxContext } from "./model";
import { useSalesTax } from "./sales-tax";
import { taxSummaryRows } from "./tax-parts";
import {
  mapAccountErrors,
  returnDefaults,
  returnFormSchema,
  returnPayload,
  type ReturnForm,
} from "./schemas";
import { fieldLabel } from "./sale-dialog";
import "./sale.css";

const labels: Record<string, string> = {
  entry_date: "Return date",
  note: "Note",
  mode: "Enter return as",
  amount_minor: "Return total",
  refund_now: "Refund the customer now",
  refund_method: "Refund method",
};

/** The refund block's live totals; it watches the lines itself so typing in a line does not re-render the dialog. */
function ReturnSummaryBlock({
  control,
  currency,
  tax,
}: {
  control: Control<ReturnForm>;
  currency: string;
  /** The organization charges sales tax. A return by amount only carries none, so it is summed as it is. */
  tax: TaxContext | null;
}) {
  const [mode, lines, amount, refundNow] = useWatch({
    control,
    name: ["mode", "lines", "amount_minor", "refund_now"],
  });
  const taxed = mode === "total" ? null : tax;
  const totals = entryTotals(
    {
      mode: mode ?? "lines",
      lines: lines ?? [],
      amount_minor: amount ?? null,
    },
    taxed,
  );
  const total = totals?.total_minor ?? null;
  return (
    <EntrySummary
      label="Return summary"
      currency={currency}
      unavailable={totals === null}
      rows={[
        ...(taxed && totals
          ? taxSummaryRows(totals, taxed, "Return total")
          : [
              {
                label: "Return total",
                minor: total ?? 0,
                emphasis: "total" as const,
              },
            ]),
        {
          label: refundNow ? "Refunded now" : "Reduces what they owe",
          minor: total ?? 0,
        },
      ]}
    />
  );
}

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
  const { context, organization, role } = useWorkspace();
  // A cashier returns goods by lines only and cannot pay money out; the server answers 403 to both.
  const byAmount = can(role, "recordReturnByAmount");
  const canRefund = can(role, "refund");
  const currency = organization.currency;
  // Null while the organization does not charge sales tax: nothing about the dialog changes then.
  const tax = useSalesTax();
  const noteTitleId = useId();
  const write = useWriteKey();
  const startDate = useMemo(() => today(organization), [organization]);
  const form = useForm<ReturnForm>({
    resolver: zodResolver(returnFormSchema),
    defaultValues: returnDefaults(startDate),
  });
  const action = useResourceAction(
    (error) => mapAccountErrors(error, form.setError),
    { waitForRefresh: false },
  );
  const [mode = "lines", refundNow] = useWatch({
    control: form.control,
    name: ["mode", "refund_now"],
  });
  return (
    <FormDialog
      open
      size="lg"
      className="entry-dialog"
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
        // One request per attempt; a retry after a failure reuses the key so the server never records it twice.
        await write.once(async () => {
          let result: ReturnResult | undefined;
          const ok = await action.run(
            async () => {
              result = await accountsApi.recordReturn(
                store.api,
                context,
                clientId,
                returnPayload(v, { tax }),
                { idempotencyKey: write.key() },
              );
            },
            accountResources,
            v.refund_now ? "Return recorded and refunded." : "Return recorded.",
          );
          if (!ok) return;
          write.renew();
          form.reset(v);
          close();
          if (result) onRecorded?.(result);
        });
      })}
    >
      <div className="entry-form">
        {form.formState.submitCount > 0 && (
          <FormErrorSummary
            errors={form.formState.errors}
            getLabel={(path) => labels[path] ?? fieldLabel(path)}
          />
        )}
        <EntrySection title="Details">
          <div className="entry-grid entry-grid-3">
            <EntryDateField
              control={form.control}
              name="entry_date"
              label={labels.entry_date!}
            />
          </div>
        </EntrySection>

        <EntrySection
          title="Items"
          action={
            byAmount ? (
              <ModeToggle
                label={labels.mode!}
                value={mode}
                onChange={(next) =>
                  form.setValue("mode", next, { shouldDirty: true })
                }
              />
            ) : undefined
          }
        >
          {mode === "total" && byAmount ? (
            <div className="entry-grid entry-grid-2">
              <RHFMoneyInput
                control={form.control}
                name="amount_minor"
                label={labels.amount_minor!}
                currency={currency}
                placeholder={decimalMoney(0, exponentForCurrency(currency))}
                required
              />
              {tax && (
                <p className="field-hint">
                  Amount-only returns carry no tax breakdown.
                </p>
              )}
            </div>
          ) : (
            <LineFields
              control={form.control}
              setValue={form.setValue}
              getValues={form.getValues}
              errors={form.formState.errors}
              currency={currency}
              clientId={clientId}
              tax={tax}
            />
          )}
        </EntrySection>

        <EntrySection title="Refund">
          <div className="entry-payment">
            <div className="entry-grid entry-grid-2">
              {canRefund && (
                <RHFCheckbox
                  control={form.control}
                  name="refund_now"
                  label={labels.refund_now!}
                  hint="Pays the amount back instead of reducing what the customer owes."
                />
              )}
              {canRefund && refundNow && (
                <RHFSelect
                  control={form.control}
                  name="refund_method"
                  label={labels.refund_method!}
                  options={methodOptions}
                />
              )}
            </div>
            <ReturnSummaryBlock
              control={form.control}
              currency={currency}
              tax={tax}
            />
          </div>
        </EntrySection>

        <EntrySection title="Note" titleId={noteTitleId}>
          <NoteField
            control={form.control}
            name="note"
            labelId={noteTitleId}
            placeholder="Why the goods came back (optional)"
          />
        </EntrySection>
      </div>
    </FormDialog>
  );
}
