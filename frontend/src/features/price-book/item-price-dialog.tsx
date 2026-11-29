import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { FormDialog, RHFMoneyInput } from "../../design-system";
import { itemsApi, type Item } from "../../api/items";
import { useResourceAction } from "../../api/resource-hooks";
import { useWriteKey } from "../../api/idempotency";
import { mapFormError } from "../../auth/form-errors";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";

const priceSchema = z.object({
  price_minor: z
    .number({ message: "Enter a valid price." })
    .int()
    .min(0, "Price cannot be negative.")
    .max(10_000_000_000_000),
});
type PriceForm = z.infer<typeof priceSchema>;

/** Focused dialog for roles that can update only an item's sale price (e.g. cashiers). */
export function EditItemPriceDialog({
  item,
  close,
}: {
  item: Item;
  close: () => void;
}) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const write = useWriteKey();
  const form = useForm<PriceForm>({
    resolver: zodResolver(priceSchema),
    defaultValues: { price_minor: item.price_minor },
  });
  const action = useResourceAction((error) =>
    mapFormError(error, form.setError, ["price_minor"]),
  );

  return (
    <FormDialog
      open
      title={`Edit price · ${item.name}`}
      description={
        item.sku ? `SKU: ${item.sku}` : "Update the item's sale price."
      }
      submitLabel="Save price"
      dirty={form.formState.isDirty}
      pending={action.pending}
      error={action.error}
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
      onSubmit={form.handleSubmit((values) =>
        write.once(async () => {
          const saved = await action.run(
            () =>
              itemsApi.updatePrice(
                store.api,
                context,
                item.id,
                values.price_minor,
              ),
            ["items", "stock", "price-lists"],
            "Price updated.",
          );
          if (saved) {
            write.renew();
            form.reset(values);
            close();
          }
        }),
      )}
    >
      <RHFMoneyInput
        control={form.control}
        name="price_minor"
        label="Sale price"
        currency={organization.currency}
        required
      />
    </FormDialog>
  );
}
