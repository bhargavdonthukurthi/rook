import { useEffect, useMemo, useRef, useState } from "react";
import { Controller, useForm, type Path } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { mapFormError } from "../../auth/form-errors";
import {
  Button,
  ButtonGroup,
  Combobox,
  FormDialog,
  FormErrorSummary,
  FormField,
  InlineAlert,
  QuantityInput,
  RHFField,
  RHFMoneyInput,
  RHFSelect,
  RHFTextarea,
  type ComboboxOption,
} from "../../design-system";
import {
  stockApi,
  stockResources,
  useStockMovements,
  type StockItem,
} from "../../api/stock";
import { itemsApi, useItems, type Item } from "../../api/items";
import { useResourceAction } from "../../api/resource-hooks";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { useWorkspace } from "../../app/workspace-context";
import { canBackdate, canEditRecords, canSeeCost } from "../../auth/permissions";
import type { Role } from "../../api/contracts";
import { useWriteKey } from "../../api/idempotency";
import { today } from "../../domain/dates";
import { formatQuantity } from "../../domain/quantity";
import { stockAfter } from "../../domain/stock";
import {
  adjustDialogSchema,
  canRemoveFor,
  movementPayload,
  reasonLabels,
  reasonsFor,
  signedQuantity,
  startTrackingPayload,
  suggestedReason,
  type AdjustDialogForm,
} from "./schemas";
import { useDebounced } from "./use-debounced";

const fieldLabels: Record<keyof AdjustDialogForm, string> = {
  item_id: "Item",
  reason: "Reason",
  direction: "Change",
  quantity_milli: "Quantity",
  unit_cost_minor: "Unit cost",
  note: "Note",
  movement_date: "Date",
};
const formFields = Object.keys(fieldLabels) as Path<AdjustDialogForm>[];
const reasonOptionsFor = (role: Role) =>
  reasonsFor(role).map((value) => ({ value, label: reasonLabels[value] }));
/** Items offered at once; typing searches the whole price book on the server. */
const ITEM_LIMIT = 50;
const SEARCH_DELAY_MS = 250;

/** Name on the line above, "SKU - 12.5 kg on hand" (or "not tracked yet") under it. */
function itemOption(item: Item): ComboboxOption {
  const onHand =
    item.track_stock && item.stock_on_hand_milli !== null
      ? `${formatQuantity(item.stock_on_hand_milli, item.unit)} on hand`
      : `${item.unit} · not tracked yet`;
  return {
    value: String(item.id),
    label: item.name,
    description: [item.sku, onHand].filter(Boolean).join(" · "),
  };
}

/**
 * Records one stock movement and previews the on-hand quantity it leads to. With an `item` the item is fixed (a row or
 * the item page); without one the person picks any price-book item, tracked or not. Choosing an item that is not
 * tracked yet turns tracking on first (PUT /items/{id}), then records the movement, so "pick, enter quantity, save"
 * is one flow.
 */
export function AdjustStockDialog({
  item,
  close,
}: {
  item?: StockItem | null;
  close: () => void;
}) {
  const { store } = useAuth();
  const { context, organization, role } = useWorkspace();
  const cache = useQueryClient();
  // One Idempotency-Key per dialog open: a retry after an error or a timeout replays instead of recording twice.
  const write = useWriteKey();
  const reasonOptions = useMemo(() => reasonOptionsFor(role), [role]);
  const locked = Boolean(item);
  const [chosen, setChosen] = useState<Item | null>(item ?? null);
  const [searchText, setSearchText] = useState("");
  // Tracking was switched on by this dialog but the movement then failed: do not repeat the PUT on a retry.
  const [startedId, setStartedId] = useState<number | null>(null);
  const [trackingFailed, setTrackingFailed] = useState<string | null>(null);
  const reasonTouched = useRef(false);
  const form = useForm<AdjustDialogForm>({
    resolver: zodResolver(adjustDialogSchema),
    defaultValues: {
      item_id: item?.id ?? null,
      reason: suggestedReason(item ?? null, undefined),
      direction: "in",
      quantity_milli: null,
      unit_cost_minor: null,
      note: "",
      movement_date: today(organization),
    },
  });
  const action = useResourceAction((error) =>
    mapFormError(error, form.setError, formFields),
  );
  const settled = useDebounced(searchText.trim(), SEARCH_DELAY_MS);
  const list = useItems(
    {
      q: settled || undefined,
      trackStock: canEditRecords(role) ? undefined : true,
      limit: ITEM_LIMIT,
      offset: 0,
    },
    !locked,
  );
  const rows = useMemo(() => list.data?.data ?? [], [list.data]);
  const options = useMemo(() => {
    const all = rows.map(itemOption);
    if (chosen && !rows.some((row) => row.id === chosen.id))
      all.unshift(itemOption(chosen));
    return all;
  }, [rows, chosen]);

  const tracked =
    chosen !== null && (chosen.track_stock || startedId === chosen.id);
  const history = useStockMovements(
    { item_id: chosen?.id ?? 0, limit: 1, offset: 0 },
    chosen !== null && chosen.track_stock,
  );
  const hasMovements = history.data ? history.data.total > 0 : undefined;
  const suggested = suggestedReason(chosen, hasMovements);
  const setValue = form.setValue;
  useEffect(() => {
    if (!reasonTouched.current) setValue("reason", suggested);
  }, [suggested, setValue]);

  const reason = form.watch("reason");
  const direction = form.watch("direction");
  const removable = canRemoveFor(reason);
  useEffect(() => {
    if (!removable) setValue("direction", "in");
  }, [removable, setValue]);

  const unit = chosen?.unit || undefined;
  const delta = signedQuantity({
    direction,
    quantity_milli: form.watch("quantity_milli"),
  });
  const onHandNow = chosen ? (chosen.stock_on_hand_milli ?? 0) : null;
  const after = stockAfter(onHandNow, delta);
  const itemHint =
    !locked && list.data && list.data.total > rows.length
      ? `Showing the first ${rows.length} of ${list.data.total} items. Type a name or SKU to find the rest.`
      : locked
        ? undefined
        : "Type a name or SKU to search the price book.";

  function pickItem(value: string | null) {
    const next =
      [...rows, ...(chosen ? [chosen] : [])].find(
        (row) => String(row.id) === value,
      ) ?? null;
    setChosen(next);
    setSearchText("");
    setTrackingFailed(null);
    form.setValue("item_id", next?.id ?? null, {
      shouldDirty: true,
      shouldValidate: form.formState.submitCount > 0,
    });
  }

  return (
    <FormDialog
      open
      size="md"
      title={item?.track_stock ? "Adjust stock" : "Add stock"}
      description={
        item
          ? `Record a stock movement for ${item.name}.`
          : "Pick an item, enter the quantity and save. An item you have not tracked yet starts being tracked."
      }
      submitLabel="Record movement"
      dirty={form.formState.isDirty}
      pending={action.pending}
      error={action.error}
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
      // A second click or Enter while one save is in flight sends nothing (write.once).
      onSubmit={form.handleSubmit((values) =>
        write.once(async () => {
          if (!chosen) return;
          setTrackingFailed(null);
          const saved = await action.run(
            async () => {
              if (!chosen.track_stock && startedId !== chosen.id) {
                try {
                  await itemsApi.save(
                    store.api,
                    context,
                    startTrackingPayload(chosen),
                    chosen.id,
                  );
                } catch (error) {
                  setTrackingFailed(chosen.name);
                  throw error;
                }
                setStartedId(chosen.id);
              }
              try {
                await stockApi.record(
                  store.api,
                  context,
                  movementPayload(chosen.id, values),
                  { idempotencyKey: write.key() },
                );
              } catch (error) {
                // The item is already tracked: let lists show it even though the movement did not save.
                if (!chosen.track_stock)
                  void cache.invalidateQueries({
                    queryKey: queryKey(context, "items"),
                  });
                throw error;
              }
            },
            [...stockResources],
            "Stock updated.",
          );
          if (saved) {
            write.renew();
            form.reset(values);
            close();
          }
        }),
      )}
    >
      {form.formState.submitCount > 0 && (
        <FormErrorSummary
          errors={form.formState.errors}
          getLabel={(path) =>
            fieldLabels[path as keyof AdjustDialogForm] ?? path
          }
        />
      )}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <Controller
            control={form.control}
            name="item_id"
            render={({ field, fieldState }) => (
              <FormField
                label={fieldLabels.item_id}
                required
                hint={itemHint}
                error={fieldState.error?.message}
              >
                <Combobox
                  name={field.name}
                  ref={field.ref}
                  disabled={locked}
                  options={options}
                  value={chosen ? String(chosen.id) : null}
                  placeholder="Search items by name or SKU"
                  emptyText={
                    settled !== searchText.trim() || list.isFetching
                      ? "Searching…"
                      : rows.length === 0 && settled === ""
                        ? "No items yet. Add items in the price book first."
                        : "No items match."
                  }
                  onFocus={(event) => event.currentTarget.select()}
                  onInput={(event) => setSearchText(event.currentTarget.value)}
                  onBlur={() => {
                    setSearchText("");
                    field.onBlur();
                  }}
                  onValueChange={pickItem}
                />
              </FormField>
            )}
          />
        </div>
        {chosen && !tracked && (
          <div className="sm:col-span-2">
            <InlineAlert tone="info">
              {`${chosen.name} is not tracked yet. Adding stock will start tracking it.`}
            </InlineAlert>
          </div>
        )}
        {trackingFailed && (
          <div className="sm:col-span-2">
            <InlineAlert tone="error">
              {`Could not start tracking ${trackingFailed}, so no stock was recorded.`}
            </InlineAlert>
          </div>
        )}
        <RHFSelect
          control={form.control}
          name="reason"
          label={fieldLabels.reason}
          options={reasonOptions}
          required
          onValueChange={() => {
            reasonTouched.current = true;
          }}
        />
        <Controller
          control={form.control}
          name="direction"
          render={({ field, fieldState }) => (
            <div className="form-field">
              <span className="field-label">{fieldLabels.direction}</span>
              <ButtonGroup label={fieldLabels.direction}>
                <Button
                  variant="secondary"
                  aria-pressed={field.value === "in"}
                  onClick={() => field.onChange("in")}
                >
                  Add
                </Button>
                <Button
                  variant="secondary"
                  aria-pressed={field.value === "out"}
                  disabled={!removable}
                  onClick={() => field.onChange("out")}
                >
                  Remove
                </Button>
              </ButtonGroup>
              {!removable && (
                <p className="field-hint">
                  Opening stock, purchases and customer returns can only add
                  stock.
                </p>
              )}
              {fieldState.error?.message && (
                <p className="field-error">{fieldState.error.message}</p>
              )}
            </div>
          )}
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
                chosen && tracked && chosen.stock_on_hand_milli !== null
                  ? `On hand now: ${formatQuantity(chosen.stock_on_hand_milli, unit)}`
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
          hint={!canBackdate(role) ? "Today's date only." : undefined}
          inputProps={{
            type: "date",
            disabled: !canBackdate(role),
          }}
        />
        {reason === "purchase" && canSeeCost(role) && (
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
