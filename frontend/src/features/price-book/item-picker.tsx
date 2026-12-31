import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
} from "react";
import {
  AutoGrowTextarea,
  Input,
  MoneyText,
  usePopupPlacement,
} from "../../design-system";
import {
  itemsApi,
  useItemCatalog,
  useItemSearch,
  type Item,
} from "../../api/items";
import { usePriceLists } from "../../api/price-lists";
import { safeMessage } from "../../api/errors";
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
  | "value"
  | "defaultValue"
  | "onChange"
  | "disabled"
  | "role"
  | "aria-label"
  | "onKeyDown"
  | "onFocus"
  | "onBlur"
> & {
  onKeyDown?: (
    event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
  ) => void;
  onFocus?: (
    event: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>,
  ) => void;
  onBlur?: (
    event: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>,
  ) => void;
} & Partial<Record<`data-${string}`, string | number | undefined>>;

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
  /**
   * `"all"` matches item name, SKU, and barcode (default for the Item column);
   * `"code"` prioritizes SKU & barcode matches and enables instant Enter pick from Code.
   */
  searchMode?: "all" | "code";
  /** Alias for `searchMode="code"`. */
  exactCode?: boolean;
  /** Render an auto-growing multiline textarea instead of a single-line input. */
  multiline?: boolean;
};

const SEARCH_DELAY_MS = 120;
/** Scanner-like text: one token with at least one digit. Triggers exact barcode lookup on rapid Enter in `"all"` mode. */
const BARCODE_LIKE = /^(?=.*\d)[A-Za-z0-9-]{4,}$/;
/** Price lists offered by name (the server's page maximum; a shop has a handful). */
const LIST_NAMES_LIMIT = 200;
const LOCAL_RESULT_LIMIT = 10;

type IndexedItem = {
  item: Item;
  nameLower: string;
  skuLower: string;
  barcodeLower: string;
};

function toPicked(item: Item): PickedItem {
  const meta =
    item.meta_json && typeof item.meta_json === "object" ? item.meta_json : null;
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

function rankCodeItems(
  items: readonly IndexedItem[],
  queryLower: string,
): Item[] {
  if (!queryLower) return [];
  const exact: Item[] = [];
  const prefix: Item[] = [];
  const contains: Item[] = [];
  for (const entry of items) {
    const { item, skuLower, barcodeLower } = entry;
    if (!skuLower && !barcodeLower) continue;
    if (skuLower === queryLower || barcodeLower === queryLower) {
      exact.push(item);
    } else if (
      skuLower.startsWith(queryLower) ||
      barcodeLower.startsWith(queryLower)
    ) {
      prefix.push(item);
    } else if (
      skuLower.includes(queryLower) ||
      barcodeLower.includes(queryLower)
    ) {
      contains.push(item);
    }
  }
  return [...exact, ...prefix, ...contains].slice(0, LOCAL_RESULT_LIMIT);
}

function rankAllItems(
  items: readonly IndexedItem[],
  queryLower: string,
): Item[] {
  if (!queryLower) return [];
  const words = queryLower.split(/\s+/);
  const exact: Item[] = [];
  const prefix: Item[] = [];
  const contains: Item[] = [];
  for (const entry of items) {
    const { item, nameLower, skuLower, barcodeLower } = entry;
    const hsnLower = typeof item.meta_json?.hsn_code === "string" ? item.meta_json.hsn_code.toLowerCase() : "";
    if (
      barcodeLower === queryLower ||
      skuLower === queryLower ||
      nameLower === queryLower ||
      hsnLower === queryLower
    ) {
      exact.push(item);
    } else if (
      nameLower.startsWith(queryLower) ||
      skuLower.startsWith(queryLower) ||
      barcodeLower.startsWith(queryLower) ||
      hsnLower.startsWith(queryLower)
    ) {
      prefix.push(item);
    } else if (
      words.every((word) =>
        nameLower.includes(word) || skuLower.includes(word) || barcodeLower.includes(word) || hsnLower.includes(word),
      )
    ) {
      contains.push(item);
    }
  }
  return [...exact, ...prefix, ...contains].slice(0, LOCAL_RESULT_LIMIT);
}

/**
 * Description / Code field backed by the price book. Warms the catalog on focus for immediate
 * suggestions across both Item and Code (including numeric SKUs/barcodes) while keeping server fallback for
 * very large catalogs or dynamically added items. Without `price_book` it renders a plain text input.
 */
export function ItemPicker(props: ItemPickerProps) {
  const { modules } = useWorkspace();
  if (!modules.includes("price_book")) {
    if (props.multiline) {
      return (
        <AutoGrowTextarea
          {...(props.inputProps as Omit<
            ComponentProps<"textarea">,
            "value" | "defaultValue" | "onChange" | "disabled" | "role" | "aria-label"
          >)}
          aria-label={props.label}
          value={props.value}
          disabled={props.disabled}
          onChange={(event) => props.onTextChange(event.target.value)}
        />
      );
    }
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
  return <PriceBookPicker {...props} />;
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
  searchMode,
  exactCode,
  multiline = false,
}: ItemPickerProps) {
  const effectiveMode = searchMode ?? (exactCode ? "code" : "all");
  const isCodeMode = effectiveMode === "code";

  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const baseId = useId();
  const listboxId = `${baseId}-listbox`;
  const optionId = (index: number) => `${baseId}-option-${index}`;
  const [open, setOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [notice, setNotice] = useState("");
  const wrapperRef = useRef<HTMLDivElement>(null);
  const text = value.trim();
  const textLower = text.toLowerCase();

  // Only load the catalog once this picker is used; server search handles large catalogs.
  const catalog = useItemCatalog(focused && !disabled, { priceListId, clientId });
  const indexedCatalog = useMemo<IndexedItem[]>(
    () =>
      (catalog.data?.items ?? []).map((item) => ({
        item,
        nameLower: item.name.toLowerCase(),
        skuLower: (item.sku ?? "").toLowerCase(),
        barcodeLower: (item.barcode ?? "").toLowerCase(),
      })),
    [catalog.data?.items],
  );

  const localResults = useMemo(() => {
    if (!textLower) return [];
    return isCodeMode
      ? rankCodeItems(indexedCatalog, textLower)
      : rankAllItems(indexedCatalog, textLower);
  }, [indexedCatalog, isCodeMode, textLower]);

  const settled = useDebounced(text, SEARCH_DELAY_MS);
  const search = useItemSearch(settled, open && !disabled, {
    priceListId,
    clientId,
  });

  // While server search is catching up, show 0ms local matches; once settled, prefer fresh server ranking/updates.
  const fresh = settled === text;
  const serverResults = useMemo(() => {
    const raw = search.data?.data ?? [];
    if (!isCodeMode) return raw;
    const indexedServer: IndexedItem[] = raw.map((item) => ({
      item,
      nameLower: item.name.toLowerCase(),
      skuLower: (item.sku ?? "").toLowerCase(),
      barcodeLower: (item.barcode ?? "").toLowerCase(),
    }));
    const rankedServer = rankCodeItems(indexedServer, textLower);
    const seen = new Set(rankedServer.map((item) => item.id));
    return [
      ...rankedServer,
      ...localResults.filter((item) => !seen.has(item.id)),
    ].slice(0, LOCAL_RESULT_LIMIT);
  }, [isCodeMode, localResults, search.data?.data, textLower]);

  const results = useMemo(() => {
    if (text === "") return [];
    if (fresh && search.isSuccess) return serverResults;
    // While the debounced query catches up, old server results belong to a
    // different search term and must never be presented as a match.
    return localResults;
  }, [fresh, localResults, search.isSuccess, serverResults, text]);

  const isSearching =
    open && text !== "" && results.length === 0 && (search.isPending || !fresh);
  const showList = open && text !== "" && results.length > 0;
  const searchFailed = open && text !== "" && fresh && search.isError && localResults.length === 0;
  const noMatch =
    open &&
    text !== "" &&
    fresh &&
    search.isSuccess &&
    results.length === 0;
  const hasListPrice =
    showList && results.some((r) => r.price_source === "list");
  const lists = usePriceLists({ limit: LIST_NAMES_LIMIT }, hasListPrice);
  const listName = (id: number | null) =>
    lists.data?.data.find((list) => list.id === id)?.name ?? "Price list";
  const { onKeyDown, onBlur, onFocus, ...passthrough } = inputProps ?? {};
  // Placed against the viewport like every dropdown list, so the dialog or grid it sits in never clips it.
  const placement = usePopupPlacement(wrapperRef, showList);

  // What an answer that arrives later must still match: the same row, the same typed text, the picker still on screen.
  const latest = useRef({ onPick, rowKey, text, priceListId, clientId });
  useLayoutEffect(() => {
    latest.current = { onPick, rowKey, text, priceListId, clientId };
  }, [onPick, rowKey, text, priceListId, clientId]);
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
      latest.current.text === code &&
      latest.current.priceListId === priceListId &&
      latest.current.clientId === clientId;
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

  async function lookUpExactCode(code: string) {
    lookup.current?.abort();
    const controller = new AbortController();
    lookup.current = controller;
    const key = latest.current.rowKey;
    const stillHere = () =>
      !controller.signal.aborted &&
      store.isCurrent(context) &&
      latest.current.rowKey === key &&
      latest.current.text === code &&
      latest.current.priceListId === priceListId &&
      latest.current.clientId === clientId;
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
        latest.current.onPick(toPicked(match));
        setOpen(false);
        setActiveIndex(-1);
        setNotice("");
      } else if (
        barcodeRes.status === "rejected" ||
        skuRes.status === "rejected"
      ) {
        setNotice("The code could not be fully checked. Try again.");
      } else {
        setNotice(`No item matches code ${code}.`);
      }
    } catch {
      if (stillHere()) setNotice("Code could not be checked.");
    }
  }

  function handleKeyDown(
    event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
  ) {
    if (multiline && event.key === "Enter" && event.shiftKey) {
      return;
    }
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
      if (event.key === "Enter" && !event.ctrlKey && !event.metaKey && text !== "") {
        if (isCodeMode) {
          event.preventDefault();
          const pool = results.length > 0 ? results : localResults;
          const exactMatch = pool.find(
            (item) =>
              item.barcode === text ||
              item.sku?.toLowerCase() === textLower,
          );
          const highlighted =
            showList && activeIndex >= 0 ? results[activeIndex] : undefined;
          const chosen = highlighted ?? exactMatch;
          if (chosen) {
            pick(chosen);
            return;
          }
          void lookUpExactCode(text);
          return;
        }
        if (open) {
          if (!fresh && BARCODE_LIKE.test(text)) {
            event.preventDefault();
            void lookUpBarcode(text);
            return;
          }
          const exactMatches = results.filter((item) =>
            item.barcode?.toLowerCase() === textLower ||
            item.sku?.toLowerCase() === textLower ||
            item.name.toLowerCase() === textLower,
          );
          // An unhighlighted partial suggestion must not replace the text the
          // owner entered, especially when several catalog items look alike.
          const chosen =
            (showList && activeIndex >= 0 ? results[activeIndex] : undefined) ??
            (exactMatches.length === 1 ? exactMatches[0] : undefined);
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
      {multiline ? (
        <AutoGrowTextarea
          {...(passthrough as Omit<
            ComponentProps<"textarea">,
            | "value"
            | "defaultValue"
            | "onChange"
            | "disabled"
            | "role"
            | "aria-label"
          >)}
          role="combobox"
          className={`combobox-input ${passthrough.className ?? ""}`.trim()}
          autoComplete="off"
          spellCheck={false}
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
            setFocused(true);
            onFocus?.(event);
          }}
          onBlur={(event) => {
            setFocused(false);
            setOpen(false);
            setActiveIndex(-1);
            onBlur?.(event);
          }}
          onKeyDown={handleKeyDown}
        />
      ) : (
        <Input
          {...passthrough}
          role="combobox"
          className={`combobox-input ${passthrough.className ?? ""}`.trim()}
          autoComplete="off"
          spellCheck={false}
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
            setFocused(true);
            onFocus?.(event);
          }}
          onBlur={(event) => {
            setFocused(false);
            setOpen(false);
            setActiveIndex(-1);
            onBlur?.(event);
          }}
          onKeyDown={handleKeyDown}
        />
      )}
      <div className="sr-only" role="status" aria-live="polite">
        {isSearching
          ? "Searching items..."
          : searchFailed ? safeMessage(search.error) : notice ||
            (noMatch
              ? isCodeMode
                ? `No item matches code ${text}.`
                : "No match, will be added as typed"
              : "") ||
            (showList
              ? `${results.length} ${results.length === 1 ? "item" : "items"} found`
              : "")}
      </div>
      {searchFailed && <p className="field-hint">{safeMessage(search.error)} You can enter a description or try searching again.</p>}
      {(notice || (noMatch && !isCodeMode)) && (
        <p className="field-hint">
          {notice || "No match, will be added as typed"}
        </p>
      )}
      {noMatch && isCodeMode && !notice && (
        <p className="field-hint">{`No item matches code ${text}.`}</p>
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
            {results.map((item, index) => {
              const codeLabel = item.sku || item.barcode || "";
              const primaryLabel =
                isCodeMode && codeLabel ? `${codeLabel} — ${item.name}` : item.name;
              return (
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
                      {primaryLabel}
                    </span>
                    <span className="combobox-option-description item-option-meta">
                      {[
                        isCodeMode ? item.barcode : item.sku,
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
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
