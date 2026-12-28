import { useForm } from "react-hook-form";
import { useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  FormDialog,
  FormErrorSummary,
  RHFField,
  RHFSelect,
  RHFTextarea,
  MoneyText,
  Button,
  InlineAlert,
} from "../../design-system";
import { useResourceAction } from "../../api/resource-hooks";
import { paymentsApi } from "../../api/documents";
import { useWriteKey } from "../../api/idempotency";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import {
  decimalMoney,
  toMinor,
  fromMinor,
  exponentForCurrency,
} from "../../domain/money";
import { mapFormError } from "../../auth/form-errors";
import { orgCalendarDate } from "../../domain/dates";
import {
  paymentFormSchema,
  paymentMethods,
  effectiveCurrency,
  savedMinor,
  type DocumentRow,
} from "./model";
import { useInvalidateDocuments } from "./hooks";

const fieldLabels: Record<string, string> = {
  amount: "Payment amount",
  payment_date: "Payment date",
  method: "Payment method",
  notes: "Payment notes",
};

export function PaymentDialog({
  invoice,
  close,
}: {
  invoice: DocumentRow;
  close: () => void;
}) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const currency = effectiveCurrency(invoice, organization.currency);
  const balance = savedMinor(
    invoice.balance_due_minor,
    invoice.balance_due,
    currency,
  );
  const form = useForm({
    resolver: zodResolver(paymentFormSchema(currency, balance)),
    defaultValues: {
      amount: decimalMoney(balance, exponentForCurrency(currency)),
      payment_date: orgCalendarDate(organization.timezone).date,
      method: paymentMethods[0]!,
      notes: "",
    },
  });
  const action = useResourceAction((e) =>
    mapFormError(e, form.setError, [
      "amount",
      "payment_date",
      "method",
      "notes",
    ]),
  );
  const invalidate = useInvalidateDocuments();
  const write = useWriteKey(`invoice-payment:${context.userId}:${context.orgId}:${invoice.id}`);
  const [startedNew, setStartedNew] = useState(false);
  return (
    <FormDialog
      open
      title="Record payment"
      description="The server checks the outstanding balance and updates the invoice. If the request fails, retry unchanged or check payment history before starting again."
      submitLabel="Save payment"
      dirty={form.formState.isDirty}
      pending={action.pending}
      error={action.error}
      onOpenChange={(v) => {
        if (!v && !action.pending) close();
      }}
      onSubmit={form.handleSubmit(async (v) => {
        setStartedNew(false);
        if (
          await action.run(
            async () => {
              await paymentsApi.save(store.api, context, invoice.id, {
                amount: fromMinor(
                  toMinor(Number(v.amount), exponentForCurrency(currency)),
                  exponentForCurrency(currency),
                ),
                payment_date: v.payment_date,
                method: v.method,
                notes: v.notes,
                meta_json: {},
              }, write.key());
              // The payment is committed; a failed refresh must not invite another payment.
              void invalidate(context).catch(() => undefined);
            },
            [],
            "Payment recorded.",
          )
        ) {
          write.renew();
          form.reset(v);
          close();
        }
      })}
    >
      {action.error && !startedNew && (
        <InlineAlert tone="warning">
          Check the invoice payment history before starting another payment. If this was already recorded, close this dialog.
          <Button type="button" variant="secondary" size="sm" disabled={action.pending} onClick={() => { write.renew(); setStartedNew(true); }}>
            I checked history; start a new payment
          </Button>
        </InlineAlert>
      )}
      {startedNew && <InlineAlert tone="info">Ready to record a new payment.</InlineAlert>}
      {form.formState.submitCount > 0 && (
        <FormErrorSummary
          errors={form.formState.errors}
          getLabel={(path) => fieldLabels[path] ?? path}
        />
      )}
      <p>
        {`${invoice.reference} outstanding: `}
        <MoneyText currency={currency} minor={balance} />
      </p>
      <RHFField
        control={form.control}
        name="amount"
        label="Payment amount"
        hint={`${currency}; payment is rounded to its minor unit.`}
      />
      <RHFField
        control={form.control}
        name="payment_date"
        label="Payment date"
        inputProps={{ type: "date" }}
      />
      <RHFSelect
        control={form.control}
        name="method"
        label="Payment method"
        options={paymentMethods.map((value) => ({ value, label: value }))}
      />
      <RHFTextarea control={form.control} name="notes" label="Payment notes" />
    </FormDialog>
  );
}
