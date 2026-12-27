import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  FormDialog,
  FormErrorSummary,
  RHFField,
  RHFSelect,
  RHFTextarea,
  MoneyText,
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
import {
  paymentFormSchema,
  paymentMethods,
  effectiveCurrency,
  savedMinor,
  calendarToday,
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
      payment_date: calendarToday(),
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
  const write = useWriteKey();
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
