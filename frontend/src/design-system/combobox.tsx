import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import {
  Controller,
  type Control,
  type FieldPath,
  type FieldValues,
} from "react-hook-form";
import { ChevronDown, X } from "lucide-react";
import { FormField } from "./controls";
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
};

function matches(option: ComboboxOption, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return (
    option.label.toLowerCase().includes(needle) ||
    (option.description?.toLowerCase().includes(needle) ?? false)
  );
}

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
  disabled,
  className,
  onBlur,
  onClick,
  onKeyDown,
  "aria-describedby": describedBy,
  "aria-invalid": ariaInvalid,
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
  const [placement, setPlacement] = useState<CSSProperties>();

  const selected = options.find((option) => option.value === value);
  const selectedLabel = selected?.label ?? "";
  const isInvalid = invalid || ariaInvalid === true || ariaInvalid === "true";

  const buildItems = (text: string | null): Item[] => {
    const filtered = options
      .filter((option) => text === null || matches(option, text))
      .slice(0, maxResults)
      .map((option): Item => ({ kind: "option", option }));
    const trimmed = text?.trim() ?? "";
    const exact = options.some(
      (option) => option.label.toLowerCase() === trimmed.toLowerCase(),
    );
    return onCreate && trimmed && !exact
      ? [...filtered, { kind: "create", query: trimmed }]
      : filtered;
  };
  const items = buildItems(query);
  const matchCount = options.filter(
    (option) => query === null || matches(option, query),
  ).length;
  const truncated = matchCount > maxResults;

  const optionCount = items.filter((item) => item.kind === "option").length;
  const showEmpty =
    open && optionCount === 0 && !items.some((i) => i.kind === "create");

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const box = wrapperRef.current?.getBoundingClientRect();
      if (!box) return;
      const gap = 4;
      const below = window.innerHeight - box.bottom - gap * 2;
      const above = box.top - gap * 2;
      const flip = below < 200 && above > below;
      // Open towards the left when the list would run off the right edge.
      const alignRight = box.left + Math.max(box.width, 280) > window.innerWidth - 8;
      setPlacement({
        position: "fixed",
        minWidth: box.width,
        maxHeight: Math.max(120, Math.min(flip ? above : below, 320)),
        ...(flip
          ? { bottom: window.innerHeight - box.top + gap }
          : { top: box.bottom + gap }),
        ...(alignRight
          ? { right: Math.max(8, window.innerWidth - box.right) }
          : { left: box.left }),
      });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);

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
    const selectedIndex = items.findIndex(
      (item) => item.kind === "option" && item.option.value === value,
    );
    setOpen(true);
    setActiveIndex(
      selectedIndex >= 0 && isSelectable(items[selectedIndex])
        ? selectedIndex
        : items.findIndex((item) => isSelectable(item)),
    );
  };
  const close = () => {
    setOpen(false);
    setQuery(null);
    setActiveIndex(-1);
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
    if (event.key === "Escape" && open && !disabled) {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.defaultPrevented || disabled) return;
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
      data-invalid={isInvalid || undefined}
      data-disabled={disabled || undefined}
    >
      <input
        {...inputProps}
        type="text"
        role="combobox"
        className="input combobox-input"
        autoComplete="off"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open && items.length > 0 ? listboxId : undefined}
        aria-activedescendant={
          open && activeIndex >= 0 ? optionId(activeIndex) : undefined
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
          setActiveIndex(
            buildItems(next).findIndex((item) => isSelectable(item)),
          );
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
        <div className="combobox-popup" style={placement}>
          {items.length > 0 && (
            <ul
              id={listboxId}
              role="listbox"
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
          {showEmpty && <p className="combobox-empty">{emptyText}</p>}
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
