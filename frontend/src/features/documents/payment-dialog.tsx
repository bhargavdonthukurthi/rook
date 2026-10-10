import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  Button,
  Dialog,
  RHFField,
  RHFSelect,
  RHFTextarea,
  InlineAlert,
  MoneyText,
} from "../../design-system";
import { FormPage } from "../../layouts";
import { useResourceAction } from "../../api/resource-hooks";
import { paymentsApi } from "../../api/documents";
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
  return (
    <Dialog
      open
      title="Record payment"
      description="The server checks the outstanding balance and updates the invoice."
      onOpenChange={(v) => {
        if (!v && !action.pending) close();
      }}
    >
      <FormPage
        title={`Payment for ${invoice.reference}`}
        unsaved={form.formState.isDirty}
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
                });
                await invalidate(context);
              },
              [],
              "Payment recorded.",
            )
          ) {
            form.reset(v);
            close();
          }
        })}
        saveActions={
          <Button type="submit" pending={action.pending}>
            Save payment
          </Button>
        }
      >
        <p>
          Outstanding: <MoneyText currency={currency} minor={balance} />
        </p>
        <fieldset disabled={action.pending} className="field-stack">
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
          <RHFTextarea
            control={form.control}
            name="notes"
            label="Payment notes"
          />
        </fieldset>
        {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      </FormPage>
    </Dialog>
  );
}
