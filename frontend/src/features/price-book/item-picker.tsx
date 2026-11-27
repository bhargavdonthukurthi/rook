import {
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
} from "react";
import { Input, MoneyText, usePopupPlacement } from "../../design-system";
import { itemsApi, useItemSearch, type Item } from "../../api/items";
import { usePriceLists } from "../../api/price-lists";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { formatQuantity } from "../../domain/quantity";
import { useDebounced } from "./use-debounced";
import "./item-picker.css";

/** What a sale line or invoice line needs from a picked price-book item. */
export type PickedItem = {
  id: number;
  name: string;
  sku: string | null;
  barcode: string | null;
  unit: string;
  /** The price to sell at: the price list's or customer's price when one applies, else the base price. */
  price_minor: number;
  /** `list` when a price list set `price_minor`, `base` when it fell back to the base price, null when no list applied. */
  price_source: "list" | "base" | null;
  price_list_id: number | null;
  track_stock: boolean;
  /** Only present when the inventory module is on and the item is stock-tracked. */
  stock_on_hand_milli: number | null;
  /** The item's own sales tax rate (a percent), or null/absent when it has none. */
  tax_rate?: number | null;
  /** Indian GST HSN or SAC code if configured on the item. */
  hsn_code?: string | null;
  /** Custom metadata from the item catalog. */
  meta_json?: Record<string, unknown> | null;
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
  /** Price the items through this price list (wins over `clientId`). Without either, items show their base price. */
  priceListId?: number | null;
  /** Price the items through this customer's default price list. */
  clientId?: number | null;
  /**
   * Identity of the row this picker belongs to. A barcode answer that arrives after the row's key changed (or after the
   * picker left the screen) is dropped, so a scan never lands on another row.
   */
  rowKey?: string | number;
  /** Optional passthrough for the text field. Key handling here runs after the picker's own Enter/Arrow handling. */
  inputProps?: PickerInputProps;
  /** Exact SKU / barcode lookup on Enter without fuzzy search dropdowns. */
  exactCode?: boolean;
};

const SEARCH_DELAY_MS = 250;
/** Scanner-like text: one token with at least one digit. Only these trigger the exact barcode lookup on Enter. */
const BARCODE_LIKE = /^(?=.*\d)[A-Za-z0-9-]{4,}$/;
/** Price lists offered by name (the server's page maximum; a shop has a handful). */
const LIST_NAMES_LIMIT = 200;

function toPicked(item: Item): PickedItem {
  const meta = (item.meta_json && typeof item.meta_json === "object") ? item.meta_json : null;
  const hsn = meta && typeof meta.hsn_code === "string" ? meta.hsn_code : null;
  return {
    id: item.id,
    name: item.name,
    sku: item.sku,
    barcode: item.barcode,
    unit: item.unit,
    price_minor: item.effective_price_minor ?? item.price_minor,
    price_source: item.price_source ?? null,
    price_list_id: item.price_list_id ?? null,
    track_stock: item.track_stock,
    stock_on_hand_milli: item.stock_on_hand_milli,
    tax_rate: item.tax_rate,
    hsn_code: hsn,
    meta_json: meta,
  };
}

/**
 * Description field backed by the price book. Typing searches the items by name and SKU on the server; picking one
 * hands it to `onPick`. Free text always stays valid. Keyboard: with the list open Enter picks the highlighted item, else
 * the only or first match, else keeps the typed text as it is (it never submits the form around it). Enter on a scanned
 * barcode picks the exact match. Without the `price_book` module it is a plain text field and makes no requests.
 */
export function ItemPicker(props: ItemPickerProps) {
  const { modules } = useWorkspace();
  if (!modules.includes("price_book")) {
    return (
      <Input
        {...props.inputProps}
        aria-label={props.label}
        value={props.value}
        disabled={props.disabled}
        onChange={(event) => props.onTextChange(event.target.value)}
      />
    );
  }
  return props.exactCode ? (
    <ExactCodePicker {...props} />
  ) : (
    <PriceBookPicker {...props} />
  );
}

function ExactCodePicker({
  label,
  value,
  onTextChange,
  onPick,
  disabled,
  priceListId = null,
  clientId = null,
  rowKey,
  inputProps,
}: ItemPickerProps) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const [notice, setNotice] = useState("");
  const [checking, setChecking] = useState(false);
  const text = value.trim();
  const { onKeyDown, ...passthrough } = inputProps ?? {};

  const latest = useRef({ onPick, rowKey, text });
  useEffect(() => {
    latest.current = { onPick, rowKey, text };
  });
  const lookup = useRef<AbortController | null>(null);
  useEffect(() => () => lookup.current?.abort(), []);

  async function lookUpCode(code: string) {
    lookup.current?.abort();
    const controller = new AbortController();
    lookup.current = controller;
    const key = latest.current.rowKey;
    const stillHere = () =>
      !controller.signal.aborted &&
      store.isCurrent(context) &&
      latest.current.rowKey === key &&
      latest.current.text === code;
    setChecking(true);
    try {
      // Rust combines `sku` and `barcode` with AND, so run separate exact lookups.
      const [barcodeRes, skuRes] = await Promise.allSettled([
        itemsApi.exact(
          store.api,
          context,
          { barcode: code, priceListId, clientId },
          controller.signal,
        ),
        itemsApi.exact(
          store.api,
          context,
          { sku: code, priceListId, clientId },
          controller.signal,
        ),
      ]);
      if (!stillHere()) return;
      const barcodeMatch =
        barcodeRes.status === "fulfilled"
          ? barcodeRes.value.data.find((item) => item.barcode === code)
          : undefined;
      const lowered = code.toLowerCase();
      const skuMatch =
        skuRes.status === "fulfilled"
          ? skuRes.value.data.find(
              (item) => item.sku?.toLowerCase() === lowered,
            )
          : undefined;
      const match = barcodeMatch ?? skuMatch;
      if (match) {
        setNotice("");
        latest.current.onPick(toPicked(match));
      } else if (
        barcodeRes.status === "rejected" &&
        skuRes.status === "rejected"
      ) {
        setNotice("Code could not be checked.");
      } else {
        setNotice(`No item matches code ${code}.`);
      }
    } finally {
      if (!controller.signal.aborted && store.isCurrent(context)) {
        setChecking(false);
      }
    }
  }

  return (
    <div className="exact-code-picker" data-disabled={disabled || undefined}>
      <Input
        {...passthrough}
        autoComplete="off"
        spellCheck={false}
        aria-label={label}
        aria-busy={checking || undefined}
        value={value}
        disabled={disabled}
        onChange={(event) => {
          lookup.current?.abort();
          setChecking(false);
          setNotice("");
          onTextChange(event.target.value);
        }}
        onKeyDown={(event) => {
          if (
            !disabled &&
            !event.nativeEvent.isComposing &&
            event.key === "Enter" &&
            !event.ctrlKey &&
            !event.metaKey &&
            text !== ""
          ) {
            event.preventDefault();
            void lookUpCode(text);
            return;
          }
          onKeyDown?.(event);
        }}
      />
      <div className="sr-only" role="status" aria-live="polite">
        {checking ? "Checking code..." : notice}
      </div>
      {notice && <p className="field-hint">{notice}</p>}
    </div>
  );
}

function PriceBookPicker({
  label,
  value,
  onTextChange,
  onPick,
  disabled,
  priceListId = null,
  clientId = null,
  rowKey,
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
  const wrapperRef = useRef<HTMLDivElement>(null);
  const text = value.trim();
  const settled = useDebounced(text, SEARCH_DELAY_MS);
  const search = useItemSearch(settled, open && !disabled, {
    priceListId,
    clientId,
  });
  // Results belong to the settled text; while the user is still typing they are stale for Enter.
  const fresh = settled === text;
  const results = search.data?.data ?? [];
  const isSearching = open && text !== "" && (search.isPending || !fresh);
  const showList = open && text !== "" && results.length > 0;
  const noMatch =
    open && text !== "" && fresh && search.isSuccess && results.length === 0;
  const hasListPrice =
    showList && results.some((r) => r.price_source === "list");
  const lists = usePriceLists({ limit: LIST_NAMES_LIMIT }, hasListPrice);
  const listName = (id: number | null) =>
    lists.data?.data.find((list) => list.id === id)?.name ?? "Price list";
  const { onKeyDown, onBlur, onFocus, ...passthrough } = inputProps ?? {};
  // Placed against the viewport like every dropdown list, so the dialog or grid it sits in never clips it.
  const placement = usePopupPlacement(wrapperRef, showList);

  // What an answer that arrives later must still match: the same row, the same typed text, the picker still on screen.
  const latest = useRef({ onPick, rowKey, text });
  useEffect(() => {
    latest.current = { onPick, rowKey, text };
  });
  const lookup = useRef<AbortController | null>(null);
  useEffect(() => () => lookup.current?.abort(), []);

  function pick(item: Item) {
    onPick(toPicked(item));
    setOpen(false);
    setActiveIndex(-1);
    setNotice("");
  }

  async function lookUpBarcode(code: string) {
    lookup.current?.abort();
    const controller = new AbortController();
    lookup.current = controller;
    const key = latest.current.rowKey;
    const stillHere = () =>
      !controller.signal.aborted &&
      store.isCurrent(context) &&
      latest.current.rowKey === key &&
      latest.current.text === code;
    try {
      const page = await itemsApi.exact(
        store.api,
        context,
        { barcode: code, priceListId, clientId },
        controller.signal,
      );
      if (!stillHere()) return;
      const match = page.data.find((item) => item.barcode === code);
      if (match) {
        latest.current.onPick(toPicked(match));
        setOpen(false);
        setActiveIndex(-1);
        setNotice("");
      } else setNotice(`No item has the barcode ${code}.`);
    } catch {
      if (stillHere()) setNotice("The barcode could not be checked.");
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
      if (event.key === "Enter" && open && text !== "") {
        const exact = fresh
          ? results.find((item) => item.barcode === text)
          : undefined;
        // The highlighted option, else an exact barcode, else the only or first match of the current text.
        const chosen =
          exact ??
          (showList && activeIndex >= 0 ? results[activeIndex] : undefined) ??
          (showList && fresh ? results[0] : undefined);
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
        // Nothing to pick: the text stays as typed. Enter never submits the form around the field; the caller's own
        // key handling (move to the next cell) still runs.
        event.preventDefault();
        if (fresh && search.isSuccess)
          setNotice("No match, will be added as typed");
        setOpen(false);
        setActiveIndex(-1);
      }
    }
    onKeyDown?.(event);
  }

  return (
    <div
      ref={wrapperRef}
      className="combobox"
      data-combobox-open={open ? "true" : undefined}
      data-disabled={disabled || undefined}
    >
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
          lookup.current?.abort();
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
        {isSearching
          ? "Searching items..."
          : notice ||
            (noMatch ? "No match, will be added as typed" : "") ||
            (showList
              ? `${results.length} ${results.length === 1 ? "item" : "items"} found`
              : "")}
      </div>
      {(notice || noMatch) && (
        <p className="field-hint">
          {notice || "No match, will be added as typed"}
        </p>
      )}
      {showList && (
        <div className="combobox-popup item-picker-popup" style={placement}>
          <ul
            id={listboxId}
            role="listbox"
            // Same as the Combobox list: the scrolling listbox must be keyboard reachable, and a click inside must not
            // blur the input.
            tabIndex={0}
            onMouseDown={(event) => event.preventDefault()}
            aria-label={`${label} suggestions`}
            className="combobox-list"
          >
            {results.map((item, index) => (
              <li
                key={item.id}
                id={optionId(index)}
                role="option"
                aria-selected={index === activeIndex}
                className="combobox-option item-option"
                data-active={index === activeIndex || undefined}
                // Pick on mousedown so the input keeps focus and blur does not close the list first.
                onMouseDown={(event) => {
                  event.preventDefault();
                  pick(item);
                }}
                onMouseMove={() => setActiveIndex(index)}
              >
                <span className="item-option-main">
                  <span className="combobox-option-label item-option-name">
                    {item.name}
                  </span>
                  <span className="combobox-option-description item-option-meta">
                    {[
                      item.sku,
                      item.stock_on_hand_milli !== null
                        ? `${formatQuantity(item.stock_on_hand_milli, item.unit)} on hand`
                        : item.unit,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                  {item.price_source === "list" && (
                    <span className="item-option-tag">
                      {listName(item.price_list_id ?? null)}
                    </span>
                  )}
                </span>
                <MoneyText
                  className="item-option-price"
                  minor={item.effective_price_minor ?? item.price_minor}
                  currency={organization.currency}
                />
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
