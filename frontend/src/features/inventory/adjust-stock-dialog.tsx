import { Controller, useForm, type Path } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { mapFormError } from "../../auth/form-errors";
import {
  FormDialog,
  FormErrorSummary,
  FormField,
  InlineAlert,
  QuantityInput,
  RHFField,
  RHFMoneyInput,
  RHFSelect,
  RHFTextarea,
} from "../../design-system";
import { stockApi, stockResources, type StockItem } from "../../api/stock";
import { useResourceAction } from "../../api/resource-hooks";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { localCalendarDate } from "../../domain/dates";
import { formatQuantity } from "../../domain/quantity";
import { stockAfter } from "../../domain/stock";
import {
  adjustFormSchema,
  movementPayload,
  reasonLabels,
  signedQuantity,
  type AdjustForm,
} from "./schemas";

const fieldLabels: Record<keyof AdjustForm, string> = {
  reason: "Reason",
  direction: "Change",
  quantity_milli: "Quantity",
  unit_cost_minor: "Unit cost",
  note: "Note",
  movement_date: "Date",
};
const formFields = Object.keys(fieldLabels) as Path<AdjustForm>[];
const reasonOptions = Object.entries(reasonLabels).map(([value, label]) => ({
  value,
  label,
}));
const directionOptions = [
  { value: "in", label: "Add stock (receive)" },
  { value: "out", label: "Remove stock" },
];

/** Records one stock movement for a tracked item and previews the on-hand quantity it leads to. */
export function AdjustStockDialog({
  item,
  close,
}: {
  item: StockItem;
  close: () => void;
}) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const form = useForm<AdjustForm>({
    resolver: zodResolver(adjustFormSchema),
    defaultValues: {
      reason: "adjustment",
      direction: "in",
      quantity_milli: null,
      unit_cost_minor: null,
      note: "",
      movement_date: localCalendarDate(new Date()),
    },
  });
  const action = useResourceAction((error) =>
    mapFormError(error, form.setError, formFields),
  );
  const unit = item.unit || undefined;
  const reason = form.watch("reason");
  const delta = signedQuantity({
    direction: form.watch("direction"),
    quantity_milli: form.watch("quantity_milli"),
  });
  const after = stockAfter(item.stock_on_hand_milli, delta);
  return (
    <FormDialog
      open
      size="md"
      title="Adjust stock"
      description={`Record a stock movement for ${item.name}.`}
      submitLabel="Record movement"
      dirty={form.formState.isDirty}
      pending={action.pending}
      error={action.error}
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
      onSubmit={form.handleSubmit(async (values) => {
        const saved = await action.run(
          () =>
            stockApi.record(
              store.api,
              context,
              movementPayload(item.id, values),
            ),
          [...stockResources],
          "Stock updated.",
        );
        if (saved) {
          form.reset(values);
          close();
        }
      })}
    >
      {form.formState.submitCount > 0 && (
        <FormErrorSummary
          errors={form.formState.errors}
          getLabel={(path) => fieldLabels[path as keyof AdjustForm] ?? path}
        />
      )}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <RHFSelect
          control={form.control}
          name="reason"
          label={fieldLabels.reason}
          options={reasonOptions}
          required
        />
        <RHFSelect
          control={form.control}
          name="direction"
          label={fieldLabels.direction}
          options={directionOptions}
          required
        />
        <Controller
          control={form.control}
          name="quantity_milli"
          render={({ field, fieldState }) => (
            <FormField
              label={fieldLabels.quantity_milli}
              required
              error={fieldState.error?.message}
              hint={
                item.stock_on_hand_milli != null
                  ? `On hand now: ${formatQuantity(item.stock_on_hand_milli, unit)}`
                  : undefined
              }
            >
              <QuantityInput
                name={field.name}
                ref={field.ref}
                onBlur={field.onBlur}
                unit={unit}
                value={field.value}
                onChange={field.onChange}
              />
            </FormField>
          )}
        />
        <RHFField
          control={form.control}
          name="movement_date"
          label={fieldLabels.movement_date}
          required
          inputProps={{ type: "date" }}
        />
        {reason === "purchase" && (
          <RHFMoneyInput
            control={form.control}
            name="unit_cost_minor"
            label={fieldLabels.unit_cost_minor}
            currency={organization.currency}
            hint="Cost of one unit, optional."
          />
        )}
        <div className="sm:col-span-2">
          <RHFTextarea
            control={form.control}
            name="note"
            label={fieldLabels.note}
          />
        </div>
      </div>
      {after !== null && (
        <InlineAlert tone={after < 0 ? "warning" : "info"}>
          {`On hand after this change: ${formatQuantity(after, unit)}${
            after < 0 ? ". This leaves the item with negative stock." : ""
          }`}
        </InlineAlert>
      )}
    </FormDialog>
  );
}
