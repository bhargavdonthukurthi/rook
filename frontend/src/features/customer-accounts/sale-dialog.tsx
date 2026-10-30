import { useMemo, useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { UserRound } from "lucide-react";
import {
  Button,
  FormDialog,
  FormErrorSummary,
  InlineAlert,
  MoneyText,
  RHFCombobox,
  RHFField,
  RHFMoneyInput,
  RHFSelect,
  RHFTextarea,
} from "../../design-system";
import {
  accountResources,
  accountsApi,
  type SaleResult,
} from "../../api/accounts";
import { useClients, useResourceAction } from "../../api/resource-hooks";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { localCalendarDate } from "../../domain/dates";
import { LineFields } from "./line-fields";
import {
  addDays,
  creditDaysFor,
  customerName,
  isWalkIn,
  methodOptions,
} from "./model";
import {
  entryTotal,
  mapAccountErrors,
  saleDefaults,
  saleFormSchema,
  salePayload,
  type SaleForm,
} from "./schemas";

const labels: Record<string, string> = {
  client_id: "Customer",
  entry_date: "Sale date",
  due_date: "Due date",
  reference_no: "Bill number",
  note: "Note",
  mode: "Enter sale as",
  lines: "Lines",
  amount_minor: "Sale total",
  paid_now_minor: "Paid now",
  method: "Payment method",
};
export function fieldLabel(path: string): string {
  const line = /^lines\.(\d+)\.(\w+)$/.exec(path);
  if (line) {
    const what =
      line[2] === "description"
        ? "description"
        : line[2] === "quantity_milli"
          ? "quantity"
          : "unit price";
    return `Item ${Number(line[1]) + 1} ${what}`;
  }
  return labels[path] ?? path;
}

/**
 * Record a sale. With `clientId` the customer is fixed (statement page); without it the dialog asks for one, and offers
 * the walk-in customer shortcut. "Paid now" turns it into a cash sale (a linked payment is created by the server).
 */
export function SaleDialog({
  clientId,
  clientName,
  close,
  onRecorded,
}: {
  clientId?: number;
  clientName?: string;
  close: () => void;
  onRecorded?: (result: SaleResult) => void;
}) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const currency = organization.currency;
  const clients = useClients();
  const today = localCalendarDate(new Date());
  const orgDefault = (organization as Record<string, unknown>).default_due_days;
  const fixed = clientId !== undefined;
  const clientList = useMemo(() => clients.data ?? [], [clients.data]);
  const [walkIn, setWalkIn] = useState<{ id: number; name: string } | null>(
    null,
  );
  const dueTouched = useRef(false);

  const daysFor = (id: number | null) =>
    creditDaysFor(
      clientList.find((c) => c.id === id)?.meta_json,
      orgDefault,
    );
  const form = useForm<SaleForm>({
    resolver: zodResolver(saleFormSchema(!fixed)),
    defaultValues: {
      ...saleDefaults(today, addDays(today, daysFor(clientId ?? null))),
      client_id: fixed ? String(clientId) : "",
    },
  });
  const action = useResourceAction((error) =>
    mapAccountErrors(error, form.setError),
  );
  const walkInAction = useResourceAction();
  const values = useWatch({ control: form.control }) as SaleForm;
  const selectedId = fixed ? clientId : Number(values.client_id) || null;
  const total = entryTotal({
    mode: values.mode ?? "lines",
    lines: values.lines ?? [],
    amount_minor: values.amount_minor ?? null,
  });
  const paid = values.paid_now_minor ?? 0;

  function retargetDueDate(entryDate: string, id: number | null) {
    if (dueTouched.current) return;
    if (/^\d{4}-\d{2}-\d{2}$/.test(entryDate))
      form.setValue("due_date", addDays(entryDate, daysFor(id)));
  }

  const customerOptions = useMemo(() => {
    const options = clientList
      .filter((c) => !isWalkIn(c.meta_json))
      .map((c) => ({ value: String(c.id), label: customerName(c) }));
    if (walkIn)
      options.unshift({ value: String(walkIn.id), label: "Walk-in customer" });
    return options;
  }, [clientList, walkIn]);

  async function chooseWalkIn() {
    let found: { client_id: number; name: string } | undefined;
    const done = await walkInAction.run(
      async () => {
        found = await accountsApi.walkIn(store.api, context);
      },
      ["clients"],
      "",
    );
    if (!done || !found) return;
    setWalkIn({ id: found.client_id, name: found.name });
    form.setValue("client_id", String(found.client_id), {
      shouldValidate: true,
    });
    // Walk-in customers pay on the spot: due the same day unless the user already chose a date.
    if (!dueTouched.current) form.setValue("due_date", values.entry_date);
  }

  const title = clientName ? `Record sale for ${clientName}` : "Record sale";
  return (
    <FormDialog
      open
      size="lg"
      title={title}
      description="Add what was sold. Enter an amount in Paid now to record a cash sale."
      submitLabel="Save sale"
      dirty={form.formState.isDirty}
      pending={action.pending}
      error={action.error}
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
      onSubmit={form.handleSubmit(async (v) => {
        const target = fixed ? clientId : Number(v.client_id);
        let result: SaleResult | undefined;
        const ok = await action.run(
          async () => {
            result = await accountsApi.recordSale(
              store.api,
              context,
              target,
              salePayload(v),
            );
          },
          accountResources,
          (v.paid_now_minor ?? 0) > 0 ? "Cash sale recorded." : "Sale recorded.",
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
          getLabel={fieldLabel}
        />
      )}
      {walkInAction.error && (
        <InlineAlert tone="error">{walkInAction.error}</InlineAlert>
      )}
      {!fixed && (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto] sm:items-end">
          <RHFCombobox
            control={form.control}
            name="client_id"
            label={labels.client_id!}
            options={customerOptions}
            placeholder="Search customers"
            required
            onValueChange={(next) =>
              retargetDueDate(values.entry_date, next ? Number(next) : null)
            }
          />
          <Button
            variant="secondary"
            pending={walkInAction.pending}
            onClick={() => void chooseWalkIn()}
          >
            <UserRound aria-hidden="true" />
            Walk-in customer
          </Button>
        </div>
      )}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <RHFField
          control={form.control}
          name="entry_date"
          label={labels.entry_date!}
          required
          inputProps={{ type: "date" }}
          onValueChange={(next) => retargetDueDate(next, selectedId)}
        />
        <RHFField
          control={form.control}
          name="due_date"
          label={labels.due_date!}
          hint="Defaults from the customer's credit days."
          inputProps={{ type: "date" }}
          onValueChange={() => {
            dueTouched.current = true;
          }}
        />
        <RHFField
          control={form.control}
          name="reference_no"
          label={labels.reference_no!}
          hint="Leave empty to number it automatically."
        />
      </div>
      <RHFSelect
        control={form.control}
        name="mode"
        label={labels.mode!}
        options={[
          { value: "lines", label: "Itemised lines" },
          { value: "total", label: "A single total" },
        ]}
      />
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
        <span className="text-secondary">Sale total: </span>
        <strong>
          <MoneyText currency={currency} minor={total} />
        </strong>
      </p>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_auto_1fr] sm:items-end">
        <RHFMoneyInput
          control={form.control}
          name="paid_now_minor"
          label={labels.paid_now_minor!}
          currency={currency}
          hint="Leave empty for a credit sale."
        />
        <Button
          variant="secondary"
          disabled={total <= 0}
          onClick={() =>
            form.setValue("paid_now_minor", total, {
              shouldDirty: true,
              shouldValidate: true,
            })
          }
        >
          Paid in full
        </Button>
        {paid > 0 && (
          <RHFSelect
            control={form.control}
            name="method"
            label={labels.method!}
            options={methodOptions}
          />
        )}
      </div>
      <RHFTextarea control={form.control} name="note" label={labels.note!} />
    </FormDialog>
  );
}

