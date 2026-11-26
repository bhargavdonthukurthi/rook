import {
  memo,
  useCallback,
  useEffect,
  useId,
  useRef,
  type KeyboardEvent,
} from "react";
import { Plus, Trash2 } from "lucide-react";
import {
  Controller,
  useFieldArray,
  useWatch,
  type Control,
  type FieldErrors,
  type FieldValues,
  type UseFormGetValues,
  type UseFormSetValue,
} from "react-hook-form";
import {
  Button,
  IconButton,
  MoneyInput,
  MoneyText,
  QuantityInput,
} from "../../design-system";
import { decimalMoney, exponentForCurrency } from "../../domain/money";
import { formatQuantity, quantityText } from "../../domain/quantity";
import { rateMilliOf } from "../../domain/sales-tax";
import { calculateLineDiscount } from "../../domain/discount-math";
import { ItemPicker } from "../price-book/item-picker";
import {
  DEFAULT_QUANTITY_MILLI,
  emptyLine,
  lineAmountMinor,
  type DraftLine,
  type TaxContext,
} from "./model";
import "./sale.css";

type LinesForm = FieldValues & {
  lines: DraftLine[];
  amount_minor: number | null;
  mode: "lines" | "total";
};

type LineError = {
  description?: { message?: string };
  quantity_milli?: { message?: string };
  unit_price_minor?: { message?: string };
  tax_rate_milli?: { message?: string };
};

/** The control ids of one row, derived from the row's stable key so focus can find them. */
const idsOf = (baseId: string, key: string) => ({
  item: `${baseId}-item-${key}`,
  qty: `${baseId}-qty-${key}`,
  price: `${baseId}-price-${key}`,
  disc: `${baseId}-disc-${key}`,
  tax: `${baseId}-tax-${key}`,
});
const focusById = (id: string) => document.getElementById(id)?.focus();

/** Quantity and price are numbers a person overtypes: focusing them selects what is there. */
function selectOnFocus(event: { target: EventTarget | null }) {
  const input = event.target as HTMLInputElement | null;
  // After the field has rewritten its text for editing, so the selection survives it.
  queueMicrotask(() => input?.select?.());
}

type RowProps = {
  control: Control<LinesForm>;
  setValue: UseFormSetValue<LinesForm>;
  getValues: UseFormGetValues<LinesForm>;
  baseId: string;
  rowKey: string;
  index: number;
  count: number;
  /** The row's messages as text: a row is skipped when they are unchanged, and the form edits its error objects in place. */
  descriptionError: string;
  quantityError: string;
  priceError: string;
  taxError: string;
  /** The organization charges sales tax: the row has a Tax % field. */
  taxOn: boolean;
  /** Entered prices already contain the tax: the Price column says so. */
  taxInclusive: boolean;
  /** The Tax % shown while the field is blank: the organization's default rate in thousandths of a percent. */
  taxDefaultMilli: number | null;
  currency: string;
  disabled?: boolean;
  priceListId?: number | null;
  clientId?: number | null;
  stockWarning: boolean;
  /** Enter on a complete line: go to the next row's Item field, adding an empty row after the last one. */
  onNext: (index: number) => void;
  onRemove: (index: number) => void;
};

/** One line. It watches only its own values, so typing in one row does not re-render the others. */
const LineRow = memo(function LineRow({
  control,
  setValue,
  getValues,
  baseId,
  rowKey,
  index,
  count,
  descriptionError,
  quantityError,
  priceError,
  taxError,
  taxOn,
  taxInclusive,
  taxDefaultMilli,
  currency,
  disabled,
  priceListId,
  clientId,
  stockWarning,
  onNext,
  onRemove,
}: RowProps) {
  const line =
    (useWatch({ control, name: `lines.${index}` }) as DraftLine | undefined) ??
    emptyLine();
  const number = index + 1;
  const ids = idsOf(baseId, rowKey);
  const hintId = `${ids.qty}-hint`;
  const pricePlaceholder = decimalMoney(0, exponentForCurrency(currency));
  const at = (name: string) => `lines.${index}.${name}`;
  const set = (name: string, value: unknown, shouldDirty = true) =>
    setValue(at(name), value as never, { shouldDirty });

  const unit = line.unit ?? "";
  const onHand = line.on_hand_milli ?? null;
  const wanted = line.quantity_milli ?? DEFAULT_QUANTITY_MILLI;
  const stockText =
    onHand !== null ? `${formatQuantity(onHand, unit)} on hand` : unit;
  const short = stockWarning && onHand !== null && wanted > onHand;
  const rawAmount = lineAmountMinor(line.quantity_milli, line.unit_price_minor);
  const lineDisc =
    rawAmount !== null && line.discount_value
      ? calculateLineDiscount(
          rawAmount,
          line.discount_value,
          line.discount_is_percent ?? true,
        )
      : 0;
  const amount = rawAmount !== null ? Math.max(0, rawAmount - lineDisc) : null;

  /** Enter in Quantity or Price: finish the line and start the next, or go to what is still missing. */
  function onEnter(event: KeyboardEvent<HTMLInputElement>) {
    if (
      event.key !== "Enter" ||
      event.ctrlKey ||
      event.metaKey ||
      event.nativeEvent.isComposing
    )
      return;
    // Never submit the sale from a line field; Save is the button.
    event.preventDefault();
    const current = getValues(`lines.${index}`) as DraftLine;
    if (current.description.trim() === "") return focusById(ids.item);
    if (current.unit_price_minor === null) return focusById(ids.price);
    onNext(index);
  }

  return (
    <li className="line-row">
      <div className="line-cell line-item">
        <label className="line-label" htmlFor={ids.item}>
          Item
        </label>
        <ItemPicker
          label={`Item ${number} description`}
          value={line.description}
          disabled={disabled}
          priceListId={priceListId}
          clientId={clientId}
          rowKey={rowKey}
          inputProps={{
            id: ids.item,
            placeholder: "Search or type an item",
            onKeyDown: (event) => {
              // The picker has already picked or kept the text; Enter moves on to the quantity, never submits.
              if (
                event.key !== "Enter" ||
                event.ctrlKey ||
                event.metaKey ||
                event.nativeEvent.isComposing
              )
                return;
              event.preventDefault();
              if (event.currentTarget.value.trim() !== "") focusById(ids.qty);
            },
          }}
          onTextChange={(textValue) => {
            // setValue keeps the row's key stable (useFieldArray.update would remount it per keystroke).
            set("description", textValue);
            // Read the form (not this render's copy): a picker may report the picked name right after onPick.
            const picked = getValues(at("picked_name")) as unknown;
            if (textValue !== picked) {
              set("item_id", null, false);
              set("unit", undefined, false);
              set("on_hand_milli", null, false);
              set("item_tax_rate_milli", null, false);
            }
          }}
          onPick={(item) => {
            set("description", item.name);
            set("item_id", item.id);
            set("picked_name", item.name);
            set("unit_price_minor", item.price_minor);
            set("unit", item.unit);
            set("on_hand_milli", item.stock_on_hand_milli);
            const itemHsn = item.hsn_code;
            if (itemHsn) {
              set("hsn_code", String(itemHsn));
            }
            if (taxOn) {
              // The item's own rate fills the Tax % field (editable); an item without one leaves it to the default.
              const rate = rateMilliOf(item.tax_rate);
              set("item_tax_rate_milli", rate, false);
              set("tax_rate_milli", rate);
            }
            if (getValues(at("quantity_milli")) === null)
              set("quantity_milli", DEFAULT_QUANTITY_MILLI);
            // The next thing a counter person does is type the quantity.
            focusById(ids.qty);
          }}
        />
        {descriptionError && <p className="field-error">{descriptionError}</p>}
      </div>
      <div className="line-cell line-qty">
        <label className="line-label" htmlFor={ids.qty}>
          Qty
        </label>
        <Controller
          control={control}
          name={`lines.${index}.quantity_milli`}
          render={({ field: f }) => (
            <QuantityInput
              id={ids.qty}
              aria-label={`Item ${number} quantity`}
              aria-describedby={stockText ? hintId : undefined}
              placeholder="1"
              name={f.name}
              ref={f.ref}
              onBlur={f.onBlur}
              onFocus={selectOnFocus}
              onKeyDown={onEnter}
              disabled={disabled}
              invalid={!!quantityError}
              value={typeof f.value === "number" ? f.value : null}
              onChange={f.onChange}
            />
          )}
        />
        {stockText && (
          <p
            id={hintId}
            className="line-hint"
            data-warning={short || undefined}
          >
            {short
              ? onHand !== null && onHand > 0
                ? `Only ${formatQuantity(onHand, unit)} on hand; the sale is still allowed.`
                : "None on hand; the sale is still allowed."
              : stockText}
          </p>
        )}
        {quantityError && <p className="field-error">{quantityError}</p>}
      </div>
      <div className="line-cell line-price">
        <label className="line-label" htmlFor={ids.price}>
          Price{taxInclusive ? " (incl. tax)" : ""}
        </label>
        <Controller
          control={control}
          name={`lines.${index}.unit_price_minor`}
          render={({ field: f }) => (
            <MoneyInput
              id={ids.price}
              aria-label={`Item ${number} unit price`}
              placeholder={pricePlaceholder}
              name={f.name}
              ref={f.ref}
              onBlur={f.onBlur}
              onFocus={selectOnFocus}
              onKeyDown={onEnter}
              disabled={disabled}
              currency={currency}
              invalid={!!priceError}
              value={typeof f.value === "number" ? f.value : null}
              onChange={f.onChange}
            />
          )}
        />
        {priceError && <p className="field-error">{priceError}</p>}
      </div>
      <div className="line-cell line-disc">
        <label className="line-label" htmlFor={ids.disc}>
          Disc %
        </label>
        <Controller
          control={control}
          name={`lines.${index}.discount_value`}
          render={({ field: f }) => (
            <QuantityInput
              id={ids.disc}
              aria-label={`Item ${number} discount %`}
              placeholder="0"
              unit="%"
              name={f.name}
              ref={f.ref}
              onBlur={f.onBlur}
              onFocus={selectOnFocus}
              onKeyDown={onEnter}
              disabled={disabled}
              value={typeof f.value === "number" ? f.value : null}
              onChange={(val) => {
                const num =
                  val === null || val === undefined
                    ? null
                    : Math.max(0, Math.min(100, val));
                f.onChange(num);
              }}
            />
          )}
        />
      </div>
      {taxOn && (
        <div className="line-cell line-tax">
          <label className="line-label" htmlFor={ids.tax}>
            Tax %
          </label>
          <Controller
            control={control}
            name={`lines.${index}.tax_rate_milli`}
            render={({ field: f }) => (
              <QuantityInput
                id={ids.tax}
                aria-label={`Item ${number} tax rate`}
                placeholder={quantityText(
                  line.item_tax_rate_milli ?? taxDefaultMilli ?? 0,
                )}
                unit="%"
                name={f.name}
                ref={f.ref}
                onBlur={f.onBlur}
                onFocus={selectOnFocus}
                onKeyDown={onEnter}
                disabled={disabled}
                invalid={!!taxError}
                value={typeof f.value === "number" ? f.value : null}
                onChange={f.onChange}
              />
            )}
          />
          {taxError && <p className="field-error">{taxError}</p>}
        </div>
      )}
      <div className="line-cell line-amount">
        <span className="line-label" aria-hidden="true">
          Amount
        </span>
        <p className="line-amount-value" aria-label={`Item ${number} amount`}>
          {amount === null ? (
            <>
              <span aria-hidden="true">{"—"}</span>
              <span className="sr-only">Check the amounts</span>
            </>
          ) : (
            <MoneyText currency={currency} minor={amount} />
          )}
        </p>
      </div>
      <IconButton
        className="line-remove"
        label={`Remove item ${number}`}
        variant="ghost"
        disabled={disabled || count === 1}
        onClick={() => onRemove(index)}
      >
        <Trash2 aria-hidden="true" />
      </IconButton>
    </li>
  );
});

/**
 * Itemised lines for a sale or return: item picker (free text always allowed), quantity in thousandths, unit price
 * and the computed amount. A header row names the columns on wide screens; on narrow screens each row is a card with a
 * visible label per field. Row controls carry the line number in their accessible name, so each has a distinct name.
 *
 * Keyboard (counter flow): picking an item moves to its quantity, which is 1 unless typed; Enter in the quantity or the
 * price finishes a complete line and starts the next one at its Item field; "Add item" focuses the new row's Item field;
 * removing a row focuses its neighbour. A blank quantity counts as 1.
 */
export function LineFields<T extends LinesForm>({
  control,
  setValue,
  getValues,
  errors,
  currency,
  disabled,
  priceListId,
  clientId,
  stockWarning = false,
  tax = null,
}: {
  control: Control<T>;
  setValue: UseFormSetValue<T>;
  getValues: UseFormGetValues<T>;
  errors: FieldErrors<T>;
  currency: string;
  disabled?: boolean;
  /** Price the picked items through this list, or through `clientId`'s default list. */
  priceListId?: number | null;
  clientId?: number | null;
  /** Warn (without blocking) when a quantity is more than the item's stock on hand: for sales, not returns. */
  stockWarning?: boolean;
  /** The organization charges sales tax: each line gets a Tax % field. Without it the editor is exactly as before. */
  tax?: TaxContext | null;
}) {
  const baseId = useId();
  // Rows are typed against the lines form; the caller's generic form is a superset of it.
  const lineControl = control as unknown as Control<LinesForm>;
  const lineSet = setValue as unknown as UseFormSetValue<LinesForm>;
  const lineGet = getValues as unknown as UseFormGetValues<LinesForm>;
  const { fields, append, remove } = useFieldArray({
    control: lineControl,
    name: "lines",
  });
  // Messages for the rows sit under their index. When the list itself also has a message (none added, total too large)
  // the form keeps both on one object, so the rows are read by index whether or not that object is an array.
  const lineErrors = (errors as FieldErrors<LinesForm>).lines as
    | (Record<number, LineError | undefined> & {
        message?: string;
        root?: { message?: string };
      })
    | undefined;
  const rowError = (index: number) => lineErrors?.[index];
  const listError = lineErrors?.root?.message ?? lineErrors?.message ?? "";

  // A row added by "Add item" or by Enter gets focus once it exists.
  const focusNewRow = useRef(false);
  useEffect(() => {
    if (!focusNewRow.current) return;
    focusNewRow.current = false;
    const last = fields[fields.length - 1];
    if (last) focusById(idsOf(baseId, last.id).item);
  }, [fields, baseId]);
  // The row callbacks stay the same function between renders, so a row re-renders only for its own changes.
  const latest = useRef({ fields, append, remove });
  useEffect(() => {
    latest.current = { fields, append, remove };
  });
  const addRow = useCallback(() => {
    focusNewRow.current = true;
    latest.current.append(emptyLine(), { shouldFocus: false });
  }, []);
  const next = useCallback(
    (index: number) => {
      const following = latest.current.fields[index + 1];
      if (following) focusById(idsOf(baseId, following.id).item);
      else addRow();
    },
    [baseId, addRow],
  );
  const removeRow = useCallback(
    (index: number) => {
      const rows = latest.current.fields;
      const neighbour = rows[index + 1] ?? rows[index - 1];
      if (neighbour) focusById(idsOf(baseId, neighbour.id).item);
      latest.current.remove(index);
    },
    [baseId],
  );

  return (
    <div className="line-editor" data-tax={tax ? "" : undefined}>
      {/* Column headings for the wide layout; every control still carries its own full name. */}
      <div className="line-head" aria-hidden="true">
        <span className="line-head-item">Item</span>
        <span className="line-head-qty line-num">Qty</span>
        <span className="line-head-price line-num">
          Price{tax?.inclusive ? " (incl. tax)" : ""}
        </span>
        <span className="line-head-disc line-num">Disc %</span>
        {tax && <span className="line-head-tax line-num">Tax %</span>}
        <span className="line-head-amount line-num">Amount</span>
        <span className="line-head-remove" />
      </div>
      <ul className="line-list" aria-label="Lines">
        {fields.map((field, index) => (
          <LineRow
            key={field.id}
            control={lineControl}
            setValue={lineSet}
            getValues={lineGet}
            baseId={baseId}
            rowKey={field.id}
            index={index}
            count={fields.length}
            descriptionError={rowError(index)?.description?.message ?? ""}
            quantityError={rowError(index)?.quantity_milli?.message ?? ""}
            priceError={rowError(index)?.unit_price_minor?.message ?? ""}
            taxError={rowError(index)?.tax_rate_milli?.message ?? ""}
            taxOn={tax !== null}
            taxInclusive={tax?.inclusive ?? false}
            taxDefaultMilli={tax?.defaultRateMilli ?? null}
            currency={currency}
            disabled={disabled}
            priceListId={priceListId}
            clientId={clientId}
            stockWarning={stockWarning}
            onNext={next}
            onRemove={removeRow}
          />
        ))}
      </ul>
      {listError && <p className="field-error">{listError}</p>}
      <Button
        className="line-add"
        variant="secondary"
        size="sm"
        disabled={disabled}
        onClick={addRow}
      >
        <Plus aria-hidden="true" />
        Add item
      </Button>
    </div>
  );
}
