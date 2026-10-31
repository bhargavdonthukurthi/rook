import {
  useId,
  useState,
  type ComponentProps,
  type KeyboardEvent,
} from "react";
import { Input, MoneyText } from "../../design-system";
import { itemsApi, useItemSearch, type Item } from "../../api/items";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { formatQuantity } from "../../domain/quantity";
import { useDebounced } from "./use-debounced";

/** What a sale line or invoice line needs from a picked price-book item. */
export type PickedItem = {
  id: number;
  name: string;
  sku: string | null;
  barcode: string | null;
  unit: string;
  price_minor: number;
  track_stock: boolean;
  /** Only present when the inventory module is on and the item is stock-tracked. */
  stock_on_hand_milli: number | null;
};

/** Extra attributes for the text field (data-* hooks, validation state, placeholder, key handling). */
type PickerInputProps = Omit<
  ComponentProps<"input">,
  "value" | "defaultValue" | "onChange" | "disabled" | "role" | "aria-label"
> &
  Partial<Record<`data-${string}`, string | number | undefined>>;

export type ItemPickerProps = {
  /** Accessible name, for example "Item description". */
  label: string;
  /** The line description text (free text is always allowed). */
  value: string;
  onTextChange: (text: string) => void;
  /** Called when the user picks (or scans) an item; the caller fills description, unit price and item_id. */
  onPick: (item: PickedItem) => void;
  disabled?: boolean;
  /** Optional passthrough for the text field. Key handling here runs after the picker's own Enter/Arrow handling. */
  inputProps?: PickerInputProps;
};

const SEARCH_DELAY_MS = 250;
/** Scanner-like text: one token with at least one digit. Only these trigger the exact barcode lookup on Enter. */
const BARCODE_LIKE = /^(?=.*\d)[A-Za-z0-9-]{4,}$/;

function toPicked(item: Item): PickedItem {
  return {
    id: item.id,
    name: item.name,
    sku: item.sku,
    barcode: item.barcode,
    unit: item.unit,
    price_minor: item.price_minor,
    track_stock: item.track_stock,
    stock_on_hand_milli: item.stock_on_hand_milli,
  };
}

/**
 * Description field backed by the price book. Typing searches the items by name and SKU on the server; picking one
 * hands it to `onPick`. Free text always stays valid. Enter on a scanned barcode picks the exact match immediately.
 * Without the `price_book` module it is a plain text field and makes no requests.
 */
export function ItemPicker(props: ItemPickerProps) {
  const { modules } = useWorkspace();
  return modules.includes("price_book") ? (
    <PriceBookPicker {...props} />
  ) : (
    <Input
      {...props.inputProps}
      aria-label={props.label}
      value={props.value}
      disabled={props.disabled}
      onChange={(event) => props.onTextChange(event.target.value)}
    />
  );
}

function PriceBookPicker({
  label,
  value,
  onTextChange,
  onPick,
  disabled,
  inputProps,
}: ItemPickerProps) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const baseId = useId();
  const listboxId = `${baseId}-listbox`;
  const optionId = (index: number) => `${baseId}-option-${index}`;
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [notice, setNotice] = useState("");
  const text = value.trim();
  const settled = useDebounced(text, SEARCH_DELAY_MS);
  const search = useItemSearch(settled, open && !disabled);
  // Results belong to the settled text; while the user is still typing they are stale for Enter.
  const fresh = settled === text;
  const results = search.data?.data ?? [];
  const showList = open && text !== "" && results.length > 0;
  const { onKeyDown, onBlur, onFocus, ...passthrough } = inputProps ?? {};

  function pick(item: Item) {
    onPick(toPicked(item));
    setOpen(false);
    setActiveIndex(-1);
    setNotice("");
  }

  async function lookUpBarcode(code: string) {
    try {
      const page = await itemsApi.exact(store.api, context, { barcode: code });
      if (!store.isCurrent(context)) return;
      const match = page.data.find((item) => item.barcode === code);
      if (match) pick(match);
      else setNotice(`No item has the barcode ${code}.`);
    } catch {
      if (store.isCurrent(context))
        setNotice("The barcode could not be checked.");
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (!disabled && !event.nativeEvent.isComposing) {
      if (event.key === "ArrowDown" && showList) {
        event.preventDefault();
        setActiveIndex((index) => (index + 1) % results.length);
        return;
      }
      if (event.key === "ArrowUp" && showList) {
        event.preventDefault();
        setActiveIndex((index) =>
          index <= 0 ? results.length - 1 : index - 1,
        );
        return;
      }
      if (event.key === "Escape" && open) {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        setActiveIndex(-1);
        return;
      }
      if (event.key === "Enter" && text !== "") {
        const exact = fresh
          ? results.find((item) => item.barcode === text)
          : undefined;
        const chosen = exact ?? (showList ? results[activeIndex] : undefined);
        if (chosen) {
          event.preventDefault();
          pick(chosen);
          return;
        }
        if (BARCODE_LIKE.test(text)) {
          event.preventDefault();
          void lookUpBarcode(text);
          return;
        }
      }
    }
    onKeyDown?.(event);
  }

  return (
    <div className="combobox" data-disabled={disabled || undefined}>
      <Input
        {...passthrough}
        role="combobox"
        className={`combobox-input ${passthrough.className ?? ""}`.trim()}
        autoComplete="off"
        aria-label={label}
        aria-autocomplete="list"
        aria-expanded={showList}
        aria-controls={showList ? listboxId : undefined}
        aria-activedescendant={
          showList && activeIndex >= 0 ? optionId(activeIndex) : undefined
        }
        value={value}
        disabled={disabled}
        onChange={(event) => {
          onTextChange(event.target.value);
          setOpen(true);
          setActiveIndex(-1);
          setNotice("");
        }}
        onFocus={(event) => {
          onFocus?.(event);
        }}
        onBlur={(event) => {
          setOpen(false);
          setActiveIndex(-1);
          onBlur?.(event);
        }}
        onKeyDown={handleKeyDown}
      />
      <div className="sr-only" role="status" aria-live="polite">
        {notice ||
          (showList
            ? `${results.length} ${results.length === 1 ? "item" : "items"} found`
            : "")}
      </div>
      {notice && <p className="field-hint">{notice}</p>}
      {showList && (
        <div className="combobox-popup">
          <ul
            id={listboxId}
            role="listbox"
            aria-label={`${label} suggestions`}
            className="combobox-list"
          >
            {results.map((item, index) => (
              <li
                key={item.id}
                id={optionId(index)}
                role="option"
                aria-selected={index === activeIndex}
                className="combobox-option"
                data-active={index === activeIndex || undefined}
                // Pick on mousedown so the input keeps focus and blur does not close the list first.
                onMouseDown={(event) => {
                  event.preventDefault();
                  pick(item);
                }}
                onMouseMove={() => setActiveIndex(index)}
              >
                <span className="combobox-option-label">{item.name}</span>
                <span className="combobox-option-description">
                  <MoneyText
                    minor={item.price_minor}
                    currency={organization.currency}
                  />
                  {item.sku ? ` · ${item.sku}` : ""}
                  {item.stock_on_hand_milli !== null
                    ? ` · ${formatQuantity(item.stock_on_hand_milli, item.unit)} on hand`
                    : ""}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
