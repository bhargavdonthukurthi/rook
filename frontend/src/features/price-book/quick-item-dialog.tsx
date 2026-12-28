import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Button, FormDialog, FormErrorSummary, InlineAlert, RHFField, RHFMoneyInput, RHFSelect } from "../../design-system";
import { itemsApi, type Item } from "../../api/items";
import { useResourceAction } from "../../api/resource-hooks";
import { useWriteKey } from "../../api/idempotency";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { canSeeCost } from "../../auth/permissions";
import { itemFieldLabels, itemFormDefaults, itemFormSchema, itemPayload, type ItemForm } from "./schemas";

/** Adds a simple price-book item without leaving the document being written. */
export function QuickItemDialog({ name, priceMinor, close, onSaved }: {
  name: string;
  priceMinor: number | null;
  close: () => void;
  onSaved: (item: Item) => void;
}) {
  const { store } = useAuth();
  const { context, organization, role } = useWorkspace();
  const form = useForm<ItemForm>({
    resolver: zodResolver(itemFormSchema),
    defaultValues: { ...itemFormDefaults(), name, price_minor: priceMinor },
  });
  const action = useResourceAction(undefined, { waitForRefresh: false });
  const write = useWriteKey(`quick-item:${context.userId}:${context.orgId}`);
  return <FormDialog open title="Add product or service" description="Save this item in your price book and add it to the document." submitLabel="Save and add" dirty={form.formState.isDirty} pending={action.pending} error={action.error} onOpenChange={(open) => { if (!open && !action.pending) close(); }} onSubmit={(event) => {
    event.stopPropagation();
    return form.handleSubmit(async (values) => {
      const result: { item: Item | null } = { item: null };
      const saved = await action.run(async () => { result.item = await itemsApi.save(store.api, context, itemPayload(values, undefined, canSeeCost(role)), undefined, write.key()); }, ["items"], "Item added.");
      if (saved && result.item && store.isCurrent(context)) {
        write.renew();
        onSaved(result.item);
        form.reset(values);
        close();
      }
    })(event);
  }}>
    {action.error && <InlineAlert tone="warning">If the save result is uncertain, retry unchanged or check the price book before starting a new entry. <Button type="button" variant="secondary" size="sm" disabled={action.pending} onClick={() => write.renew()}>I checked; start a new item</Button></InlineAlert>}
    {form.formState.submitCount > 0 && <FormErrorSummary errors={form.formState.errors} getLabel={(path) => itemFieldLabels[path as keyof ItemForm] ?? path} />}
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <RHFField control={form.control} name="name" label="Name" required />
      <RHFSelect control={form.control} name="item_type" label="Type" options={[{ value: "product", label: "Product" }, { value: "service", label: "Service" }]} />
      <RHFMoneyInput control={form.control} name="price_minor" label="Price" currency={organization.currency} required />
      <RHFField control={form.control} name="unit" label="Unit" />
    </div>
  </FormDialog>;
}
