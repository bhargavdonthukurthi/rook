import {
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
} from "react";
import { Controller, useForm, type Path } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { mapFormError } from "../../auth/form-errors";
import {
  Button,
  FormDialog,
  FormErrorSummary,
  FormField,
  InlineAlert,
  Input,
  MoneyText,
  QuantityInput,
  useOptionalToast,
  RHFCheckbox,
  RHFCombobox,
  RHFField,
  RHFMoneyInput,
} from "../../design-system";
import {
  findItemConflicts,
  itemsApi,
  useItemCategories,
  useItems,
  type Item,
} from "../../api/items";
import { useDebounced } from "./use-debounced";
import { ApiError, isAbort, safeMessage } from "../../api/errors";
import { useResourceAction } from "../../api/resource-hooks";
import { stockApi, stockResources } from "../../api/stock";
import { useWriteKey } from "../../api/idempotency";
import { useAuth } from "../../auth/provider";
import { canSeeCost } from "../../auth/permissions";
import { useWorkspace } from "../../app/workspace-context";
import { orgTaxJurisdiction } from "../../domain/sales-tax";
import {
  itemFieldLabels,
  itemFormDefaults,
  itemFormFields,
  itemFormSchema,
  itemPayload,
  type ItemForm,
} from "./schemas";
import {
  categoryOptions,
  gstBreakdownText,
  normalizeUnit,
  uaeVatBreakdownText,
  unitOptions,
} from "./item-options";
import { ItemPricesByList } from "./item-price-lists";

const formFields = [...itemFormFields] as Path<ItemForm>[];

/** SKU text box with a Generate button beside it; the button is as tall as the input and busy while it asks. */
function SkuInput({
  onGenerate,
  generating,
  ...props
}: ComponentProps<"input"> & { onGenerate: () => void; generating: boolean }) {
  return (
    <div className="flex items-stretch gap-2">
      <Input {...props} className="min-w-0 flex-1" />
      <Button variant="secondary" onClick={onGenerate} pending={generating}>
        Generate
      </Button>
    </div>
  );
}

export function ItemDialog({
  current,
  knownUnits = [],
  close,
  onSelectExisting,
}: {
  current?: Item;
  /** Units the loaded items already use, offered next to the standard ones. */
  knownUnits?: readonly string[];
  close: () => void;
  onSelectExisting?: (item: Item) => void;
}) {
  const { store } = useAuth();
  const { context, organization, role, modules } = useWorkspace();
  const currency = organization.currency;
  const jurisdiction = orgTaxJurisdiction(organization);
  const isUae = jurisdiction === "uae";
  const isIndia = jurisdiction === "india" || (!isUae && currency === "INR");
  const showCost = canSeeCost(role);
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
  const itemType = form.watch("item_type");
  const isService = itemType === "service";
  const watchedName = form.watch("name");
  const debouncedName = useDebounced(watchedName.trim(), 250);
  const similarQuery = useItems(
    { q: debouncedName, limit: 5, offset: 0 },
    debouncedName.length >= 2 &&
      (!current ||
        debouncedName.toLowerCase() !== current.name.trim().toLowerCase()),
  );
  const similarItems = (similarQuery.data?.data ?? []).filter(
    (item) => item.id !== current?.id,
  );
  const trackStock = form.watch("track_stock");
  const unit = form.watch("unit");
  const category = form.watch("category");
  const taxRate = form.watch("tax_rate");
  const [generating, setGenerating] = useState(false);
  const toast = useOptionalToast();
  const stock = useResourceAction();
  // One Idempotency-Key per dialog open for the opening-stock movement: a retry replays instead of adding it twice.
  const write = useWriteKey();
  // Stock counted today. Not part of the item form: it is recorded as an `opening` movement after the item is saved.
  const [opening, setOpening] = useState<number | null>(null);
  // Only while it makes sense: stock tracking is on, Inventory is on, and the item has no stock recorded yet (an opening
  // movement adds to what is on hand, so it is not offered for an item that already has some).
  const showOpening =
    !isService &&
    trackStock &&
    modules.includes("inventory") &&
    (!current?.track_stock || (current.stock_on_hand_milli ?? 0) === 0);

  /**
   * A barcode scanner types the code and then presses Enter. That must not save the half-filled item: Enter in any
   * single-line field is swallowed (the scanner's Enter moves on to the next field), and Ctrl/Cmd+Enter saves.
   */
  function onFieldKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;
    event.preventDefault();
    if (event.ctrlKey || event.metaKey) {
      event.currentTarget.closest("form")?.requestSubmit();
      return;
    }
    if (target.name !== "barcode") return;
    const fields = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>(
        "input:not([disabled]):not([type=hidden]), textarea:not([disabled])",
      ),
    );
    fields[fields.indexOf(target) + 1]?.focus();
  }

  async function recordOpening(item: Item) {
    if (!showOpening || opening === null || opening <= 0) return;
    const recorded = await stock.run(
      () =>
        stockApi.record(
          store.api,
          context,
          {
            item_id: item.id,
            quantity_milli: opening,
            reason: "opening",
          },
          { idempotencyKey: write.key() },
        ),
      stockResources,
      "",
    );
    if (recorded === false && store.isCurrent(context))
      toast?.notify({
        tone: "warning",
        title: "The item was saved, but its stock was not recorded.",
        description:
          "Open Inventory and choose Add stock to record how many you have.",
        duration: 0,
      });
  }

  async function generateSku() {
    setGenerating(true);
    try {
      const { sku } = await itemsApi.suggestSku(store.api, context, {
        category: form.getValues("category"),
        name: form.getValues("name"),
      });
      if (!store.isCurrent(context)) return;
      form.setValue("sku", sku, { shouldDirty: true });
      form.clearErrors("sku");
    } catch (caught) {
      if (store.isCurrent(context) && !isAbort(caught))
        form.setError("sku", { type: "server", message: safeMessage(caught) });
    } finally {
      if (store.isCurrent(context)) setGenerating(false);
    }
  }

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
      // A second click or Enter while one save is in flight sends nothing (write.once).
      onSubmit={form.handleSubmit((values) =>
        write.once(async () => {
          failure.current = null;
          const payload = itemPayload(values, current, showCost);
          const result: { item: Item | null } = { item: null };
          const saved = await action.run(
            async () => {
              result.item = await itemsApi.save(
                store.api,
                context,
                payload,
                current?.id,
              );
            },
            ["items", "stock"],
            current ? "Item updated." : "Item added.",
          );
          if (saved) {
            form.reset(values);
            if (result.item) await recordOpening(result.item);
            write.renew();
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
        }),
      )}
    >
      {form.formState.submitCount > 0 && (
        <FormErrorSummary
          errors={form.formState.errors}
          getLabel={(path) => itemFieldLabels[path as keyof ItemForm] ?? path}
        />
      )}
      <div
        role="presentation"
        className="grid grid-cols-1 gap-4 sm:grid-cols-2"
        onKeyDown={onFieldKeyDown}
      >
        <div className="sm:col-span-2">
          <FormField label={itemFieldLabels.item_type}>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Item type">
              <Button
                type="button"
                size="sm"
                variant={!isService ? "primary" : "secondary"}
                aria-pressed={!isService}
                onClick={() =>
                  form.setValue("item_type", "product", { shouldDirty: true })
                }
              >
                Product
              </Button>
              <Button
                type="button"
                size="sm"
                variant={isService ? "primary" : "secondary"}
                aria-pressed={isService}
                onClick={() => {
                  form.setValue("item_type", "service", { shouldDirty: true });
                  form.setValue("track_stock", false, { shouldDirty: true });
                  form.setValue("reorder_level_milli", null, {
                    shouldDirty: true,
                  });
                }}
              >
                Service
              </Button>
            </div>
          </FormField>
        </div>
        <div className="sm:col-span-2 space-y-2">
          <RHFField
            control={form.control}
            name="name"
            label={itemFieldLabels.name}
            required
          />
          {similarItems.length > 0 && (
            <InlineAlert tone="warning" title="Existing items with a similar name">
              <ul className="mt-1 space-y-1">
                {similarItems.map((item) => (
                  <li
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <span>
                      <strong>{item.name}</strong>
                      {item.sku ? ` · ${item.sku}` : ""} ·{" "}
                      <MoneyText minor={item.price_minor} currency={currency} />
                    </span>
                    {onSelectExisting && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() => onSelectExisting(item)}
                      >
                        Edit existing
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            </InlineAlert>
          )}
        </div>
        <Controller
          control={form.control}
          name="sku"
          render={({ field, fieldState }) => (
            <FormField
              label={itemFieldLabels.sku}
              hint="Leave empty if you do not use SKUs. Each SKU must be unique."
              error={fieldState.error?.message}
            >
              <SkuInput
                name={field.name}
                ref={field.ref}
                onBlur={field.onBlur}
                value={field.value}
                onChange={field.onChange}
                onGenerate={() => void generateSku()}
                generating={generating}
              />
            </FormField>
          )}
        />
        {!isService && (
          <RHFField
            control={form.control}
            name="barcode"
            label={itemFieldLabels.barcode}
            hint="Scan or type the code printed on the product."
            inputProps={{ inputMode: "numeric" }}
          />
        )}
        <RHFCombobox
          control={form.control}
          name="unit"
          label={itemFieldLabels.unit}
          required
          options={unitOptions(knownUnits, current?.unit, unit)}
          emptyText="No matching unit. Type a name to create one."
          onCreate={(query) =>
            form.setValue("unit", normalizeUnit(query), {
              shouldDirty: true,
              shouldValidate: true,
            })
          }
          hint="How you count or measure it. Type to add your own."
        />
        <RHFCombobox
          control={form.control}
          name="category"
          label={itemFieldLabels.category}
          options={categoryOptions(
            categories.data ?? [],
            current?.category,
            category,
          )}
          clearable
          emptyText="No matching category. Type a name to create one."
          onCreate={(query) =>
            form.setValue("category", query, {
              shouldDirty: true,
              shouldValidate: true,
            })
          }
          hint="Pick a category or type a new one. A new category appears in the list once an item uses it."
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
            hint="Optional. Only owners, admins and members see cost."
          />
        )}
        <div className="space-y-1">
          <RHFField
            control={form.control}
            name="tax_rate"
            label={isUae ? "VAT rate (%)" : itemFieldLabels.tax_rate}
            hint={
              isUae
                ? (uaeVatBreakdownText(taxRate) ??
                  "UAE VAT rate (e.g. 5 for standard, 0 for zero-rated/exempt).")
                : isIndia
                  ? (gstBreakdownText(taxRate) ??
                    "Tax % or GST slab (e.g. 0, 5, 12, 18, 28).")
                  : "Tax percentage applied when billing this item."
            }
            inputProps={{
              inputMode: "decimal",
              placeholder: isUae ? "e.g. 5" : isIndia ? "e.g. 18" : "e.g. 10",
              ...(isUae
                ? { list: "uae-vat-slabs-list" }
                : isIndia
                  ? { list: "gst-slabs-list" }
                  : {}),
            }}
          />
          {isUae && (
            <datalist id="uae-vat-slabs-list">
              <option value="5">5% Standard UAE VAT</option>
              <option value="0">0% Zero-rated / Exempt</option>
            </datalist>
          )}
          {isIndia && (
            <datalist id="gst-slabs-list">
              <option value="0">0% GST (Exempt)</option>
              <option value="5">5% GST (2.5% CGST + 2.5% SGST)</option>
              <option value="12">12% GST (6% CGST + 6% SGST)</option>
              <option value="18">18% GST (9% CGST + 9% SGST)</option>
              <option value="28">28% GST (14% CGST + 14% SGST)</option>
            </datalist>
          )}
        </div>
        {(!isUae || Boolean(form.getValues("hsn_code"))) && (
          <RHFField
            control={form.control}
            name="hsn_code"
            label={isService ? "SAC Code" : itemFieldLabels.hsn_code}
            hint={
              isIndia
                ? isService
                  ? "Service Accounting Code for GST invoice lines (e.g. 9983)."
                  : "HSN or SAC code for GST invoice lines (e.g. 8471, 9983)."
                : "Optional commodity / customs tariff code."
            }
            inputProps={{ placeholder: isService ? "e.g. 9983" : "e.g. 8471" }}
          />
        )}
        {!isService && (
          <div className="sm:col-span-2">
            <RHFCheckbox
              control={form.control}
              name="track_stock"
              label={itemFieldLabels.track_stock}
              hint="Count how many you have. Needs the Inventory module to show stock levels."
            />
          </div>
        )}
        {!isService && trackStock && (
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
        {showOpening && (
          <FormField
            label="How many do you have now?"
            hint="Optional. Saved as your opening stock when you save the item."
          >
            <QuantityInput
              name="opening_quantity"
              value={opening}
              unit={unit.trim() || undefined}
              onChange={setOpening}
            />
          </FormField>
        )}
        {current && <ItemPricesByList item={current} />}
      </div>
    </FormDialog>
  );
}
