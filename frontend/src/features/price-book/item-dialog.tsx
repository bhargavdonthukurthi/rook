import { useRef } from "react";
import { Controller, useForm, type Path } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { mapFormError } from "../../auth/form-errors";
import {
  FormDialog,
  FormErrorSummary,
  FormField,
  QuantityInput,
  RHFCheckbox,
  RHFCombobox,
  RHFField,
  RHFMoneyInput,
} from "../../design-system";
import {
  findItemConflicts,
  itemsApi,
  useItemCategories,
  type Item,
} from "../../api/items";
import { ApiError } from "../../api/errors";
import { useResourceAction } from "../../api/resource-hooks";
import { useAuth } from "../../auth/provider";
import { canManage } from "../../auth/permissions";
import { useWorkspace } from "../../app/workspace-context";
import {
  itemFieldLabels,
  itemFormDefaults,
  itemFormFields,
  itemFormSchema,
  itemPayload,
  type ItemForm,
} from "./schemas";

const formFields = [...itemFormFields] as Path<ItemForm>[];

export function ItemDialog({
  current,
  close,
}: {
  current?: Item;
  close: () => void;
}) {
  const { store } = useAuth();
  const { context, organization, role } = useWorkspace();
  const currency = organization.currency;
  const showCost = canManage(role);
  const categories = useItemCategories();
  const form = useForm<ItemForm>({
    resolver: zodResolver(itemFormSchema),
    defaultValues: itemFormDefaults(current),
  });
  const failure = useRef<unknown>(null);
  const action = useResourceAction((error) => {
    failure.current = error;
    mapFormError(error, form.setError, formFields);
  });
  const trackStock = form.watch("track_stock");
  const unit = form.watch("unit");
  const category = form.watch("category");
  const categoryOptions = [...(categories.data ?? [])];
  for (const extra of [current?.category, category])
    if (extra && !categoryOptions.includes(extra)) categoryOptions.push(extra);

  return (
    <FormDialog
      open
      size="lg"
      title={current ? "Edit item" : "Add item"}
      description="Name, price and stock settings for an item you sell."
      submitLabel="Save item"
      dirty={form.formState.isDirty}
      pending={action.pending}
      error={action.error}
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
      onSubmit={form.handleSubmit(async (values) => {
        failure.current = null;
        const payload = itemPayload(values, current, showCost);
        const saved = await action.run(
          () => itemsApi.save(store.api, context, payload, current?.id),
          ["items", "stock"],
          current ? "Item updated." : "Item added.",
        );
        if (saved) {
          form.reset(values);
          close();
          return;
        }
        const error = failure.current;
        if (error instanceof ApiError && error.status === 409) {
          // A message naming the field ("SKU 'X' is already used...") is enough; otherwise (the server only says "SKU or
          // barcode") ask the list route which unique field another item already holds.
          const named = /^(SKU|Barcode) '/.exec(error.message)?.[1];
          const conflicts = named
            ? { sku: named === "SKU", barcode: named === "Barcode" }
            : await findItemConflicts(
                store.api,
                context,
                payload,
                current?.id,
              ).catch(() => ({ sku: false, barcode: false }));
          if (conflicts.sku)
            form.setError("sku", {
              type: "server",
              message: "Another item already uses this SKU",
            });
          if (conflicts.barcode)
            form.setError("barcode", {
              type: "server",
              message: "Another item already uses this barcode",
            });
        }
      })}
    >
      {form.formState.submitCount > 0 && (
        <FormErrorSummary
          errors={form.formState.errors}
          getLabel={(path) => itemFieldLabels[path as keyof ItemForm] ?? path}
        />
      )}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <RHFField
            control={form.control}
            name="name"
            label={itemFieldLabels.name}
            required
          />
        </div>
        <RHFField
          control={form.control}
          name="sku"
          label={itemFieldLabels.sku}
          hint="Must be unique in your price book."
        />
        <RHFField
          control={form.control}
          name="barcode"
          label={itemFieldLabels.barcode}
          hint="Scan or type the code printed on the product."
          inputProps={{ inputMode: "numeric" }}
        />
        <RHFField
          control={form.control}
          name="unit"
          label={itemFieldLabels.unit}
          required
          hint="For example each, kg, box or metre."
        />
        <RHFCombobox
          control={form.control}
          name="category"
          label={itemFieldLabels.category}
          options={categoryOptions.map((value) => ({ value, label: value }))}
          clearable
          emptyText="No categories yet. Type a name to create one."
          onCreate={(query) =>
            form.setValue("category", query, {
              shouldDirty: true,
              shouldValidate: true,
            })
          }
          hint="Pick an existing category or type a new one."
        />
        <RHFMoneyInput
          control={form.control}
          name="price_minor"
          label={itemFieldLabels.price_minor}
          currency={currency}
          required
        />
        {showCost && (
          <RHFMoneyInput
            control={form.control}
            name="cost_price_minor"
            label={itemFieldLabels.cost_price_minor}
            currency={currency}
            hint="Optional. Only owners and admins see cost."
          />
        )}
        <RHFField
          control={form.control}
          name="tax_rate"
          label={itemFieldLabels.tax_rate}
          hint="Optional and informational."
          inputProps={{ inputMode: "decimal" }}
        />
        <div className="sm:col-span-2">
          <RHFCheckbox
            control={form.control}
            name="track_stock"
            label={itemFieldLabels.track_stock}
            hint="Count how many you have. Needs the Inventory module to show stock levels."
          />
        </div>
        {trackStock && (
          <Controller
            control={form.control}
            name="reorder_level_milli"
            render={({ field, fieldState }) => (
              <FormField
                label={itemFieldLabels.reorder_level_milli}
                hint="Flag the item as low when stock falls to this level."
                error={fieldState.error?.message}
              >
                <QuantityInput
                  name={field.name}
                  ref={field.ref}
                  onBlur={field.onBlur}
                  value={field.value}
                  unit={unit.trim() || undefined}
                  onChange={field.onChange}
                />
              </FormField>
            )}
          />
        )}
      </div>
    </FormDialog>
  );
}
