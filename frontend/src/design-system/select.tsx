import {
  Children,
  Fragment,
  isValidElement,
  useMemo,
  useState,
  type ChangeEvent,
  type ComponentProps,
  type FocusEventHandler,
  type ReactNode,
} from "react";
import {
  Controller,
  type Control,
  type FieldPath,
  type FieldValues,
} from "react-hook-form";
import { Combobox, type ComboboxOption } from "./combobox";
import { FormField } from "./controls";

/**
 * Every dropdown in the app is searchable: opening it shows the whole list, typing narrows it as you type (a thousand
 * names is a search, not a scroll). It keeps the old `<select>` call shape: `<option>` children (and `<optgroup>`),
 * `value`, and `onChange(event)` where `event.target.value` is the chosen option's value.
 */
export type SelectProps = Omit<
  ComponentProps<"select">,
  "children" | "multiple" | "size" | "value" | "defaultValue"
> & {
  children?: ReactNode;
  value?: string | number | null;
  defaultValue?: string | number;
  /** What to show when the typed text matches nothing. */
  emptyText?: string;
};

function textOf(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement<{ children?: ReactNode }>(node))
    return textOf(node.props.children);
  return "";
}

/** Reads `<option>` / `<optgroup>` children into combobox options. A group's title is searchable as the description. */
export function optionsFromChildren(
  children: ReactNode,
  group?: string,
): ComboboxOption[] {
  const found: ComboboxOption[] = [];
  Children.forEach(children, (child) => {
    if (!isValidElement(child)) return;
    const props = child.props as {
      value?: string | number;
      label?: string;
      disabled?: boolean;
      children?: ReactNode;
    };
    if (child.type === Fragment) {
      found.push(...optionsFromChildren(props.children, group));
    } else if (child.type === "optgroup") {
      found.push(...optionsFromChildren(props.children, props.label));
    } else if (child.type === "option") {
      const label = textOf(props.children);
      found.push({
        value: props.value === undefined ? label : String(props.value),
        label: props.label ?? label,
        disabled: props.disabled,
        ...(group ? { description: group } : {}),
      });
    }
  });
  return found;
}

export function Select({
  children,
  value,
  defaultValue,
  onChange,
  emptyText = "No matches",
  name,
  disabled,
  className,
  ...inputProps
}: SelectProps) {
  const options = useMemo(() => optionsFromChildren(children), [children]);
  const [inner, setInner] = useState<string>(
    defaultValue !== undefined
      ? String(defaultValue)
      : (options[0]?.value ?? ""),
  );
  const current = value === undefined ? inner : value === null ? "" : String(value);
  const dataAttributes = Object.fromEntries(
    Object.entries(inputProps).filter(([key]) => key.startsWith("data-")),
  );
  const {
    title,
    id,
    required,
    onBlur,
    onFocus,
    ["aria-label"]: ariaLabel,
    ["aria-labelledby"]: ariaLabelledBy,
    ["aria-describedby"]: ariaDescribedBy,
    ["aria-invalid"]: ariaInvalid,
    ["aria-required"]: ariaRequired,
  } = inputProps;
  return (
    <Combobox
      {...dataAttributes}
      options={options}
      value={current}
      emptyText={emptyText}
      disabled={disabled}
      className={className}
      id={id}
      name={name}
      title={title}
      required={required}
      onBlur={onBlur as unknown as FocusEventHandler<HTMLInputElement> | undefined}
      // Select the shown label on focus and click, so the first keystroke starts a search instead of appending to it.
      onFocus={(event) => {
        event.currentTarget.select();
        (onFocus as unknown as FocusEventHandler<HTMLInputElement> | undefined)?.(event);
      }}
      onClick={(event) => event.currentTarget.select()}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      aria-describedby={ariaDescribedBy}
      aria-invalid={ariaInvalid}
      aria-required={ariaRequired}
      onValueChange={(next) => {
        const chosen = next ?? "";
        if (value === undefined) setInner(chosen);
        // Callers read `event.target.value` (and `name`), the same as with a native select.
        onChange?.({
          target: { value: chosen, name: name ?? "" },
          currentTarget: { value: chosen, name: name ?? "" },
          type: "change",
        } as unknown as ChangeEvent<HTMLSelectElement>);
      }}
    />
  );
}

/** Searchable select bound to a form field; the option list is data, not `<option>` children. */
export function RHFSelect<T extends FieldValues>({
  control,
  name,
  label,
  options,
  disabled,
  hint,
  required,
  onValueChange,
}: {
  control: Control<T>;
  name: FieldPath<T>;
  label: string;
  options: readonly { value: string; label: string }[];
  disabled?: boolean;
  hint?: string;
  required?: boolean;
  onValueChange?: (value: string) => void;
}) {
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
          <Select
            name={field.name}
            value={field.value ?? ""}
            disabled={disabled}
            onBlur={field.onBlur}
            onChange={(event) => {
              field.onChange(event);
              onValueChange?.(event.target.value);
            }}
          >
            {options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </FormField>
      )}
    />
  );
}
