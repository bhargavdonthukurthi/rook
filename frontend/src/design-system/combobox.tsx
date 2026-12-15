import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  Controller,
  type Control,
  type FieldPath,
  type FieldValues,
} from "react-hook-form";
import { ChevronDown, X } from "lucide-react";
import { FormField } from "./controls";
import { usePopupPlacement } from "./popup-placement";
import { cn } from "./utils";

export type ComboboxOption = {
  value: string;
  label: string;
  description?: string;
  disabled?: boolean;
};

type Item =
  | { kind: "option"; option: ComboboxOption }
  | { kind: "create"; query: string };

export type ComboboxProps = Omit<
  ComponentProps<"input">,
  "value" | "defaultValue" | "onChange" | "type" | "role" | "list" | "children"
> & {
  options: readonly ComboboxOption[];
  /** Selected option value, or null when nothing is selected. */
  value: string | null;
  onValueChange: (value: string | null) => void;
  /** Adds a "Create ..." row when the typed text matches no option label exactly. */
  onCreate?: (query: string) => void;
  createLabel?: (query: string) => string;
  emptyText?: string;
  /** Most options rendered at once; a long list shows the first ones and asks the user to keep typing. */
  maxResults?: number;
  /** Shows a button that clears the selection. */
  clearable?: boolean;
  clearLabel?: string;
  invalid?: boolean;
  /** Called with the text being typed, and with "" when the list closes. For options that a server searches. */
  onQueryChange?: (query: string) => void;
  /** False when `options` are already filtered by the typed text (a server search): they are listed as they come. */
  filterOptions?: boolean;
  /** Shows "Searching..." under the list while a server search is running. */
  loading?: boolean;
  /** A line under the list while it is open, for example "Showing the first 50. Keep typing to narrow the list." */
  footerText?: string;
  /** Shown under the empty text (for example a link to add the first record); the list stays open while it is used. */
  emptyAction?: ReactNode;
  /** When true, the popup flows inline in normal document flow rather than using viewport-fixed coordinates. */
  inlinePopup?: boolean;
  /** When "close", Escape in an enclosing dialog closes the dialog directly rather than intercepting Escape. */
  "data-dialog-escape"?: "close" | string;
};

/** An option with its text lowered once, so typing does not lowercase every label on every keystroke. */
type Lowered = {
  option: ComboboxOption;
  label: string;
  description: string;
};
function lowerAll(options: readonly ComboboxOption[]): Lowered[] {
  return options.map((option) => ({
    option,
    label: option.label.toLowerCase(),
    description: option.description?.toLowerCase() ?? "",
  }));
}

/** The rows for the typed text (null: not editing, everything), and how many options matched in all. */
function buildView(
  entries: readonly Lowered[],
  text: string | null,
  {
    maxResults,
    canCreate,
    filter,
  }: { maxResults: number; canCreate: boolean; filter: boolean },
): { items: Item[]; matchCount: number } {
  const needle = text === null || !filter ? "" : text.trim().toLowerCase();
  const matching = needle
    ? entries.filter(
        (entry) =>
          entry.label.includes(needle) || entry.description.includes(needle),
      )
    : entries;
  const items = matching
    .slice(0, maxResults)
    .map((entry): Item => ({ kind: "option", option: entry.option }));
  const trimmed = text?.trim() ?? "";
  if (
    canCreate &&
    trimmed &&
    !entries.some((entry) => entry.label === trimmed.toLowerCase())
  )
    items.push({ kind: "create", query: trimmed });
  return { items, matchCount: matching.length };
}
const NO_VIEW = { items: [] as Item[], matchCount: 0 };

function isSelectable(item: Item | undefined): boolean {
  return (
    item !== undefined && !(item.kind === "option" && item.option.disabled)
  );
}

/**
 * Searchable single select following the WAI-ARIA editable combobox (list autocomplete) pattern.
 * Focus stays in the input; the listbox is addressed with aria-activedescendant.
 * Home/End move the active option only while the list is open; otherwise they move the caret.
 */
export function Combobox({
  options,
  value,
  onValueChange,
  onCreate,
  createLabel = (query) => `Create "${query}"`,
  emptyText = "No results",
  maxResults = 200,
  clearable = false,
  clearLabel = "Clear selection",
  invalid,
  onQueryChange,
  filterOptions = true,
  loading = false,
  footerText,
  emptyAction,
  inlinePopup = false,
  disabled,
  className,
  onBlur,
  onClick,
  onMouseDown,
  onKeyDown,
  "aria-describedby": describedBy,
  "aria-invalid": ariaInvalid,
  "data-dialog-escape": dataDialogEscape,
  ...inputProps
}: ComboboxProps) {
  const baseId = useId();
  const listboxId = `${baseId}-listbox`;
  const statusId = `${baseId}-status`;
  const optionId = (index: number) => `${baseId}-option-${index}`;
  const [open, setOpen] = useState(false);
  // null means "not editing": the input shows the selected label and the list is unfiltered.
  const [query, setQuery] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(-1);
  const wrapperRef = useRef<HTMLDivElement>(null);
  // The list is positioned against the viewport, so a scrolling parent (a table grid, a dialog body) never clips it.
  const placement = usePopupPlacement(wrapperRef, open && !inlinePopup);

  const selected = useMemo(
    () => options.find((option) => option.value === value),
    [options, value],
  );
  const selectedLabel = selected?.label ?? "";
  const isInvalid = invalid || ariaInvalid === true || ariaInvalid === "true";

  // Nothing is lowercased, filtered or sliced while the list is closed; open, it is done once per options/text change.
  const canCreate = onCreate !== undefined;
  const lowered = useMemo(
    () => (open ? lowerAll(options) : null),
    [options, open],
  );
  const { items, matchCount } = useMemo(
    () =>
      lowered
        ? buildView(lowered, query, {
            maxResults,
            canCreate,
            filter: filterOptions,
          })
        : NO_VIEW,
    [lowered, query, maxResults, canCreate, filterOptions],
  );
  const truncated = filterOptions && matchCount > maxResults;

  const optionCount = items.filter((item) => item.kind === "option").length;
  const showEmpty =
    open && optionCount === 0 && !items.some((i) => i.kind === "create");
  // ARIA 1.2: an expanded combobox must point at a popup that exists. With nothing to list ("No results") there is no
  // listbox, so the input reports itself collapsed (the empty text is announced through the status region instead).
  const listShown = open && items.length > 0;

  useEffect(() => {
    if (!open || activeIndex < 0) return;
    document
      .getElementById(`${baseId}-option-${activeIndex}`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [open, activeIndex, baseId]);

  const firstSelectable = (from: number, step: 1 | -1): number => {
    for (let count = 0; count < items.length; count += 1) {
      const index = (from + step * count + items.length * 2) % items.length;
      if (isSelectable(items[index])) return index;
    }
    return -1;
  };
  const openList = () => {
    // Opened with the whole list (not editing), so the first rows are the first options.
    const visible = options.slice(0, maxResults);
    const selectedIndex = visible.findIndex((option) => option.value === value);
    setOpen(true);
    setActiveIndex(
      selectedIndex >= 0 && !visible[selectedIndex]?.disabled
        ? selectedIndex
        : visible.findIndex((option) => !option.disabled),
    );
  };
  const close = () => {
    setOpen(false);
    setQuery(null);
    setActiveIndex(-1);
    onQueryChange?.("");
  };
  const choose = (item: Item | undefined) => {
    if (!item || !isSelectable(item)) return;
    if (item.kind === "create") onCreate?.(item.query);
    else onValueChange(item.option.value);
    close();
  };
  const move = (target: number) => {
    if (target >= 0) setActiveIndex(target);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    onKeyDown?.(event);
    // Escape closes the open list even when an enclosing dialog already marked the event as handled.
    // If the input is inside a dialog configured to close on Escape (data-dialog-escape="close"), let the event bubble.
    if (
      event.key === "Escape" &&
      open &&
      !disabled &&
      dataDialogEscape !== "close"
    ) {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.defaultPrevented || disabled) return;
    if (
      query === null &&
      event.key.length === 1 &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      // First keystroke replaces the selected label with the typed character without needing
      // event.currentTarget.select(), preventing unwanted text selection and clipboard pollution.
      setQuery(event.key);
      setOpen(true);
      onQueryChange?.(event.key);
      setActiveIndex(
        buildView(lowered ?? lowerAll(options), event.key, {
          maxResults,
          canCreate,
          filter: filterOptions,
        }).items.findIndex((item) => isSelectable(item)),
      );
      event.preventDefault();
      return;
    }
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        if (!open) openList();
        else move(firstSelectable(activeIndex + 1, 1));
        break;
      case "ArrowUp":
        event.preventDefault();
        if (!open) openList();
        else move(firstSelectable(activeIndex < 0 ? -1 : activeIndex - 1, -1));
        break;
      case "Home":
        if (!open) return;
        event.preventDefault();
        move(firstSelectable(0, 1));
        break;
      case "End":
        if (!open) return;
        event.preventDefault();
        move(firstSelectable(items.length - 1, -1));
        break;
      case "Enter":
        if (open && activeIndex >= 0) {
          event.preventDefault();
          choose(items[activeIndex]);
        }
        break;
      case "Escape":
        if (open) {
          // Keep an enclosing Dialog from also closing.
          event.preventDefault();
          event.stopPropagation();
          close();
        }
        break;
      case "Tab":
        close();
        break;
    }
  };

  return (
    <div
      ref={wrapperRef}
      className={cn("combobox", className)}
      data-combobox-open={open ? "true" : undefined}
      data-combobox-editing={query !== null ? "true" : undefined}
      data-invalid={isInvalid || undefined}
      data-disabled={disabled || undefined}
    >
      <input
        {...inputProps}
        data-dialog-escape={dataDialogEscape}
        type="text"
        role="combobox"
        className="input combobox-input"
        autoComplete="off"
        aria-autocomplete="list"
        aria-expanded={listShown}
        aria-controls={listShown ? listboxId : undefined}
        aria-activedescendant={
          // Never an option that is not rendered: a server search can empty the list while the old active index is kept.
          listShown && activeIndex >= 0 && activeIndex < items.length
            ? optionId(activeIndex)
            : undefined
        }
        aria-invalid={isInvalid ? true : undefined}
        aria-describedby={
          [describedBy, open ? statusId : undefined]
            .filter(Boolean)
            .join(" ") || undefined
        }
        disabled={disabled}
        value={query ?? selectedLabel}
        onChange={(event) => {
          const next = event.target.value;
          setQuery(next);
          setOpen(true);
          onQueryChange?.(next);
          setActiveIndex(
            buildView(lowered ?? lowerAll(options), next, {
              maxResults,
              canCreate,
              filter: filterOptions,
            }).items.findIndex((item) => isSelectable(item)),
          );
        }}
        onMouseDown={(event) => {
          onMouseDown?.(event);
          if (event.defaultPrevented || disabled) return;
          // While displaying the selected label (before typing starts), keep pointer clicks from creating
          // a text selection or caret inside the trigger (especially drag/double-click selection in Firefox).
          if (query === null) {
            event.preventDefault();
            event.currentTarget.focus();
          }
        }}
        onClick={(event) => {
          onClick?.(event);
          if (!disabled && !open) openList();
        }}
        onKeyDown={handleKeyDown}
        onBlur={(event) => {
          close();
          onBlur?.(event);
        }}
      />
      {clearable && value !== null && !disabled && (
        <button
          type="button"
          className="combobox-clear"
          aria-label={clearLabel}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            onValueChange(null);
            close();
          }}
        >
          <X aria-hidden="true" />
        </button>
      )}
      <ChevronDown className="combobox-chevron" aria-hidden="true" />
      <div id={statusId} className="sr-only" role="status" aria-live="polite">
        {open
          ? optionCount === 0
            ? emptyText
            : `${optionCount} ${optionCount === 1 ? "result" : "results"} available`
          : ""}
      </div>
      {open && (
        <div
          className={cn("combobox-popup", inlinePopup && "combobox-popup-inline")}
          style={inlinePopup ? undefined : placement}
        >
          {items.length > 0 && (
            <ul
              id={listboxId}
              role="listbox"
              // The listbox is what scrolls, and a scrollable region must be keyboard reachable (axe
              // scrollable-region-focusable). Focus stays in the input (Tab closes the list before it can land here).
              tabIndex={0}
              // Clicking the list (its scrollbar, padding) must not blur the input, which would close the list.
              onMouseDown={(event) => event.preventDefault()}
              aria-label={
                inputProps["aria-labelledby"]
                  ? undefined
                  : (inputProps["aria-label"] ?? "Options")
              }
              aria-labelledby={inputProps["aria-labelledby"]}
              className="combobox-list"
            >
              {items.map((item, index) => {
                const disabledItem =
                  item.kind === "option" && item.option.disabled;
                return (
                  <li
                    key={
                      item.kind === "create" ? "__create__" : item.option.value
                    }
                    id={optionId(index)}
                    role="option"
                    className="combobox-option"
                    data-active={index === activeIndex || undefined}
                    data-create={item.kind === "create" || undefined}
                    aria-selected={
                      item.kind === "option" && item.option.value === value
                    }
                    aria-disabled={disabledItem || undefined}
                    // Select on mousedown and keep focus in the input so blur does not close the list first.
                    onMouseDown={(event) => {
                      event.preventDefault();
                      choose(item);
                    }}
                    onMouseMove={() => {
                      if (isSelectable(item)) setActiveIndex(index);
                    }}
                  >
                    {item.kind === "create" ? (
                      <span className="combobox-option-label">
                        {createLabel(item.query)}
                      </span>
                    ) : (
                      <>
                        <span className="combobox-option-label">
                          {item.option.label}
                        </span>
                        {item.option.description && (
                          <span className="combobox-option-description">
                            {item.option.description}
                          </span>
                        )}
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {truncated && (
            <p className="combobox-empty">
              Showing the first {maxResults} of {matchCount}. Keep typing to
              narrow the list.
            </p>
          )}
          {footerText && <p className="combobox-empty">{footerText}</p>}
          {loading && <p className="combobox-empty">Searching…</p>}
          {showEmpty && !loading && (
            <p className="combobox-empty">{emptyText}</p>
          )}
          {showEmpty && !loading && emptyAction && (
            // Used with the pointer while the input keeps focus, so blur does not close the list before the click lands.
            <div
              role="presentation"
              className="combobox-empty-action"
              onMouseDown={(event) => event.preventDefault()}
            >
              {emptyAction}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export type RHFComboboxProps<T extends FieldValues> = {
  control: Control<T>;
  name: FieldPath<T>;
  label: string;
  options: readonly ComboboxOption[];
  placeholder?: string;
  disabled?: boolean;
  hint?: string;
  required?: boolean;
  emptyText?: string;
  clearable?: boolean;
  onCreate?: (query: string) => void;
  onValueChange?: (value: string | null) => void;
  onQueryChange?: (query: string) => void;
  filterOptions?: boolean;
  loading?: boolean;
};

/** Searchable select bound to a string field; an empty/absent form value means "nothing selected". */
export function RHFCombobox<T extends FieldValues>({
  control,
  name,
  label,
  options,
  placeholder,
  disabled,
  hint,
  required,
  emptyText,
  clearable,
  onCreate,
  onValueChange,
  onQueryChange,
  filterOptions,
  loading,
}: RHFComboboxProps<T>) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <FormField
          label={label}
          hint={hint}
          required={required}
          error={fieldState.error?.message}
        >
          <Combobox
            name={field.name}
            aria-label={label}
            ref={field.ref}
            onBlur={field.onBlur}
            options={options}
            value={
              typeof field.value === "string" && field.value
                ? field.value
                : null
            }
            placeholder={placeholder}
            disabled={disabled ?? field.disabled}
            emptyText={emptyText}
            clearable={clearable}
            onCreate={onCreate}
            onQueryChange={onQueryChange}
            filterOptions={filterOptions}
            loading={loading}
            onValueChange={(next) => {
              field.onChange(next ?? "");
              onValueChange?.(next);
            }}
          />
        </FormField>
      )}
    />
  );
}
