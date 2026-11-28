import {
  memo,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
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
  Badge,
  Button,
  IconButton,
  Input,
  MoneyInput,
  MoneyText,
  QuantityInput,
  Select,
} from "../../design-system";
import {
  currencyPrefix,
  decimalMoney,
  exponentForCurrency,
} from "../../domain/money";
import { formatQuantity, quantityText } from "../../domain/quantity";
import { rateMilliOf } from "../../domain/sales-tax";
import { calculateLineDiscount } from "../../domain/discount-math";
import { unitOptions } from "../../domain/units";
import { ItemPicker, type PickedItem } from "../price-book/item-picker";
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
  code: `${baseId}-code-${key}`,
  item: `${baseId}-item-${key}`,
  qty: `${baseId}-qty-${key}`,
  unit: `${baseId}-unit-${key}`,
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

/** Compact stock warning copy: positive shortfalls warn with unit, zero/negative preserve actual formatted stock. */
function stockWarningText(onHand: number, unit: string): string {
  return onHand > 0
    ? `Only ${formatQuantity(onHand, unit)} on hand; the sale is still allowed.`
    : `${formatQuantity(onHand)} in stock`;
}

function parsePercentDraft(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed === "-" || trimmed === "." || trimmed === "-.")
    return undefined;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return undefined;
  return Math.max(0, Math.min(100, parsed));
}

function PercentDiscountInput({
  value,
  onChange,
  onBlur,
  onFocus,
  disabled,
  invalid,
  ...rest
}: Omit<ComponentProps<typeof Input>, "value" | "onChange"> & {
  value: number | null;
  onChange: (value: number | null) => void;
  invalid?: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const draftParsed = draft === null ? null : parsePercentDraft(draft);
  const shown =
    draft !== null &&
    (draftParsed === value || (draftParsed === undefined && draft !== ""))
      ? draft
      : value !== null && value !== undefined
        ? String(value)
        : "";
  return (
    <div
      className="money-input"
      data-currency-position="suffix"
      data-invalid={invalid || undefined}
      data-disabled={disabled || undefined}
    >
      <Input
        {...rest}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        aria-invalid={invalid ? true : undefined}
        className="money-input-field"
        value={shown}
        onFocus={(event) => {
          setDraft(value !== null && value !== undefined ? String(value) : "");
          onFocus?.(event);
        }}
        onChange={(event) => {
          const nextRaw = event.target.value;
          const trimmed = nextRaw.trim();
          if (trimmed === "") {
            setDraft("");
            onChange(null);
            return;
          }
          if (!/^-?\d*\.?\d*$/.test(trimmed)) return;
          const parsed = parsePercentDraft(trimmed);
          if (parsed === undefined) {
            setDraft(nextRaw);
            return;
          }
          const rawNum = Number(trimmed);
          setDraft(rawNum !== parsed ? String(parsed) : nextRaw);
          onChange(parsed);
        }}
        onBlur={(event) => {
          setDraft(null);
          onBlur?.(event);
        }}
      />
      <span className="money-input-currency" aria-hidden="true">
        %
      </span>
    </div>
  );
}

type RowProps = {
  control: Control<LinesForm>;
  setValue: UseFormSetValue<LinesForm>;
  getValues: UseFormGetValues<LinesForm>;
  baseId: string;
  rowKey: string;
  index: number;
  count: number;
  variant: "default" | "pos";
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
  /** Enter on a complete line: go to the next row's Code/Item field, adding an empty row after the last one. */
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
  variant,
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
  const isPos = variant === "pos";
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
    onHand !== null ? `${formatQuantity(onHand, unit)} on hand` : isPos ? "" : unit;
  const short = stockWarning && onHand !== null && wanted > onHand;
  const hsnText = line.hsn_code?.trim() ? `HSN ${line.hsn_code.trim()}` : "";
  const itemMetaText = [
    hsnText,
    short && onHand !== null ? stockWarningText(onHand, unit) : stockText,
  ]
    .filter(Boolean)
    .join(" · ");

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

  function applyPickedItem(item: PickedItem) {
    set("description", item.name);
    set("item_id", item.id);
    set("picked_name", item.name);
    set("sku", item.sku ?? item.barcode ?? "");
    set("unit_price_minor", item.price_minor);
    set("unit", item.unit);
    set("on_hand_milli", item.stock_on_hand_milli);
    set("hsn_code", item.hsn_code ? String(item.hsn_code) : "");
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
  }

  /** Enter in Quantity, Price, Disc %, or Tax %: finish the line and start the next, or go to what is still missing. */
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

  const adHocUnitOptions = unitOptions([], line.unit);

  return (
    <li className="line-row" data-pos-row={index + 1}>
      {isPos && (
        <div className="line-cell line-index">
          <span className="line-row-number" aria-hidden="true">
            {number}
          </span>
        </div>
      )}
      {isPos && (
        <div className="line-cell line-code">
          <label className="line-label" htmlFor={ids.code}>
            Code
          </label>
          <ItemPicker
            searchMode="code"
            label={`Item ${number} code`}
            value={line.sku ?? ""}
            disabled={disabled}
            priceListId={priceListId}
            clientId={clientId}
            rowKey={rowKey}
            inputProps={{
              id: ids.code,
              placeholder: "Code",
              onKeyDown: (event) => {
                if (
                  event.key !== "Enter" ||
                  event.ctrlKey ||
                  event.metaKey ||
                  event.nativeEvent.isComposing
                )
                  return;
                if (event.currentTarget.value.trim() === "") {
                  event.preventDefault();
                  focusById(ids.item);
                }
              },
            }}
            onTextChange={(textValue) => set("sku", textValue)}
            onPick={applyPickedItem}
          />
        </div>
      )}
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
              set("on_hand_milli", null, false);
              set("item_tax_rate_milli", null, false);
              if (!isPos) set("unit", undefined, false);
            }
          }}
          onPick={applyPickedItem}
        />
        {isPos && itemMetaText && (
          <p
            id={hintId}
            className="line-hint line-item-meta"
            data-warning={short || undefined}
          >
            {itemMetaText}
          </p>
        )}
        {descriptionError && <p className="field-error">{descriptionError}</p>}
      </div>
      <div className="line-cell line-qty">
        <label className="line-label" htmlFor={ids.qty}>
          {isPos ? "Qty & UOM" : "Qty"}
        </label>
        <div className={isPos ? "line-qty-group" : undefined}>
          <Controller
            control={control}
            name={`lines.${index}.quantity_milli`}
            render={({ field: f }) => (
              <QuantityInput
                id={ids.qty}
                className={isPos ? "line-qty-input" : undefined}
                aria-label={`Item ${number} quantity`}
                aria-describedby={
                  isPos
                    ? itemMetaText
                      ? hintId
                      : undefined
                    : stockText
                      ? hintId
                      : undefined
                }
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
          {isPos &&
            (line.item_id !== null ? (
              <Badge
                tone="neutral"
                className="line-uom-badge"
                aria-label={`Item ${number} unit`}
              >
                {unit || "each"}
              </Badge>
            ) : (
              <Select
                id={ids.unit}
                aria-label={`Item ${number} unit`}
                className="line-uom-select"
                disabled={disabled}
                value={unit}
                onChange={(event) => set("unit", event.target.value)}
              >
                <option value="">Unit</option>
                {adHocUnitOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.value}
                  </option>
                ))}
              </Select>
            ))}
        </div>
        {!isPos && stockText && (
          <p
            id={hintId}
            className="line-hint"
            data-warning={short || undefined}
          >
            {short && onHand !== null
              ? stockWarningText(onHand, unit)
              : stockText}
          </p>
        )}
        {quantityError && <p className="field-error">{quantityError}</p>}
      </div>
      <div className="line-cell line-price">
        <label className="line-label" htmlFor={ids.price}>
          {isPos
            ? `Rate (${currencyPrefix(currency)})${taxInclusive ? " (incl.)" : ""}`
            : `Price${taxInclusive ? " (incl. tax)" : ""}`}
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
            <PercentDiscountInput
              id={ids.disc}
              aria-label={`Item ${number} discount %`}
              placeholder="0"
              name={f.name}
              ref={f.ref}
              onBlur={f.onBlur}
              onFocus={selectOnFocus}
              onKeyDown={onEnter}
              disabled={disabled}
              value={typeof f.value === "number" ? f.value : null}
              onChange={(val) => {
                f.onChange(val);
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
 * and the computed amount. `variant="pos"` renders the dedicated full-screen POS columns (`#`, `Code`, `Item`,
 * `Qty & UOM`, `Rate`, `Disc %`, `Tax %`, `Amount`, `Delete`) while `variant="default"` preserves the Return dialog.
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
  variant = "default",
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
  /** `pos` enables `#`, exact `Code` lookup, UOM badge/select, and POS header labels. */
  variant?: "default" | "pos";
}) {
  const baseId = useId();
  const isPos = variant === "pos";
  const lineControl = control as unknown as Control<LinesForm>;
  const lineSet = setValue as unknown as UseFormSetValue<LinesForm>;
  const lineGet = getValues as unknown as UseFormGetValues<LinesForm>;
  const { fields, append, remove } = useFieldArray({
    control: lineControl,
    name: "lines",
  });
  const lineErrors = (errors as FieldErrors<LinesForm>).lines as
    | (Record<number, LineError | undefined> & {
        message?: string;
        root?: { message?: string };
      })
    | undefined;
  const rowError = (index: number) => lineErrors?.[index];
  const listError = lineErrors?.root?.message ?? lineErrors?.message ?? "";

  const focusRowTarget = useCallback(
    (key: string) => {
      const ids = idsOf(baseId, key);
      const codeEl = document.getElementById(ids.code);
      if (isPos && codeEl) codeEl.focus();
      else focusById(ids.item);
    },
    [baseId, isPos],
  );

  // A row added by "Add item" or by Enter gets focus once it exists.
  const focusNewRow = useRef(false);
  useEffect(() => {
    if (!focusNewRow.current) return;
    focusNewRow.current = false;
    const last = fields[fields.length - 1];
    if (last) focusRowTarget(last.id);
  }, [fields, focusRowTarget]);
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
      if (following) focusRowTarget(following.id);
      else addRow();
    },
    [focusRowTarget, addRow],
  );
  const removeRow = useCallback(
    (index: number) => {
      const rows = latest.current.fields;
      const neighbour = rows[index + 1] ?? rows[index - 1];
      if (neighbour) focusRowTarget(neighbour.id);
      latest.current.remove(index);
    },
    [focusRowTarget],
  );

  const prefix = currencyPrefix(currency);

  return (
    <div
      className={isPos ? "line-editor pos-line-editor" : "line-editor"}
      data-tax={tax ? "" : undefined}
    >
      {/* Column headings for the wide layout; every control still carries its own full name. */}
      <div className="line-head" aria-hidden="true">
        {isPos && <span className="line-head-index">#</span>}
        {isPos && <span className="line-head-code">Code</span>}
        <span className="line-head-item">Item</span>
        <span className="line-head-qty line-num">
          {isPos ? "Qty & UOM" : "Qty"}
        </span>
        <span className="line-head-price line-num">
          {isPos
            ? `Rate (${prefix})${tax?.inclusive ? " (incl.)" : ""}`
            : `Price${tax?.inclusive ? " (incl. tax)" : ""}`}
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
            variant={variant}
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
