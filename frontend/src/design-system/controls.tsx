import {
  Children,
  cloneElement,
  useId,
  type ReactElement,
  type ReactNode,
  type ComponentProps,
} from "react";
import { cva, type VariantProps } from "class-variance-authority";
import * as Tooltip from "@radix-ui/react-tooltip";
import * as Label from "@radix-ui/react-label";
import {
  Controller,
  type Control,
  type FieldValues,
  type FieldPath,
} from "react-hook-form";
import { LoaderCircle } from "lucide-react";
import { cn } from "./utils";

// Shared shadcn-style variant wrapper; native button keeps explicit submit semantics.
// Compose these existing shared styles with semantic navigation links as well as buttons.
export const buttonVariants = cva("button", {
  variants: {
    variant: {
      primary: "button-primary",
      secondary: "button-secondary",
      ghost: "button-ghost",
      destructive: "button-destructive",
    },
    size: {
      xs: "control-xs",
      sm: "control-sm",
      md: "control-md",
      lg: "control-lg",
      "icon-sm": "control-icon-sm",
    },
  },
  defaultVariants: { variant: "primary", size: "md" },
});
export type ButtonProps = ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & { pending?: boolean };
export function Button({
  className,
  variant,
  size,
  pending = false,
  disabled,
  children,
  type = "button",
  ...props
}: ButtonProps) {
  return (
    <button
      {...props}
      type={type}
      className={cn(buttonVariants({ variant, size }), className)}
      disabled={disabled || pending}
      aria-busy={pending || undefined}
    >
      <span className="button-label">{children}</span>
      {pending && <LoaderCircle className="pending-icon" aria-hidden="true" />}
    </button>
  );
}
export type IconButtonProps = Omit<ButtonProps, "children" | "aria-label"> & {
  label: string;
  children: ReactNode;
};
export function IconButton({ label, children, ...props }: IconButtonProps) {
  return (
    <Tooltip.Provider delayDuration={200}>
      <Tooltip.Root>
        <Tooltip.Trigger asChild>
          <Button
            {...props}
            className={cn("icon-button", props.className)}
            aria-label={label}
          >
            {children}
          </Button>
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content className="tooltip" sideOffset={4}>
            {label}
            <Tooltip.Arrow />
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  );
}
export function Input({ className, ...props }: ComponentProps<"input">) {
  return <input {...props} className={cn("input", className)} />;
}
export function Textarea({ className, ...props }: ComponentProps<"textarea">) {
  return <textarea {...props} className={cn("input textarea", className)} />;
}
export function Select({ className, ...props }: ComponentProps<"select">) {
  return <select {...props} className={cn("input", className)} />;
}
export type FormFieldProps = {
  id?: string;
  label: string;
  altLabel?: string;
  hint?: string;
  error?: string;
  required?: boolean;
  children: ReactElement<ComponentProps<"input">>;
};
export function FormField({
  id: explicitId,
  label,
  altLabel,
  hint,
  error,
  required,
  children,
}: FormFieldProps) {
  const generatedId = useId();
  const id = explicitId ?? generatedId;
  const describedBy =
    [
      hint && `${id}-hint`,
      error && `${id}-error`,
      children.props["aria-describedby"],
    ]
      .filter(Boolean)
      .join(" ") || undefined;
  return (
    <div className="form-field">
      <Label.Root htmlFor={id} className="field-label">
        {label}
        {required && <span aria-hidden="true"> *</span>}
      </Label.Root>
      {altLabel && (
        <label htmlFor={id} className="sr-only">
          {altLabel}
        </label>
      )}
      {cloneElement(Children.only(children), {
        id,
        required,
        "aria-required": required ? true : undefined,
        "aria-invalid": error ? true : undefined,
        "aria-describedby": describedBy,
      })}
      {hint && (
        <p id={`${id}-hint`} className="field-hint">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="field-error">
          {error}
        </p>
      )}
    </div>
  );
}
export type RHFFieldProps<T extends FieldValues> = {
  control: Control<T>;
  name: FieldPath<T>;
  label: string;
  altLabel?: string;
  hint?: string;
  required?: boolean;
  onValueChange?: (value: string) => void;
  inputProps?: Omit<
    ComponentProps<"input">,
    "value" | "name" | "onChange" | "onBlur"
  >;
};
export function RHFField<T extends FieldValues>({
  control,
  name,
  label,
  altLabel,
  hint,
  required,
  inputProps,
  onValueChange,
}: RHFFieldProps<T>) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <FormField
          label={label}
          altLabel={altLabel}
          hint={hint}
          required={required}
          error={fieldState.error?.message}
        >
          <Input
            {...inputProps}
            {...field}
            value={field.value ?? ""}
            onChange={(event) => {
              field.onChange(event);
              onValueChange?.(event.target.value);
            }}
          />
        </FormField>
      )}
    />
  );
}
export type DateFieldProps = Omit<
  ComponentProps<"input">,
  "type" | "value" | "onChange"
> & { value: string; onValueChange: (value: string) => void };
export function DateField({ value, onValueChange, ...props }: DateFieldProps) {
  return (
    <Input
      {...props}
      type="date"
      value={value}
      onChange={(event) => onValueChange(event.target.value)}
    />
  );
}
export type SearchBarProps = {
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  disabled?: boolean;
};
export function SearchBar({
  label,
  value,
  onValueChange,
  disabled,
}: SearchBarProps) {
  return (
    <label className="search-bar">
      <span className="sr-only">{label}</span>
      <Input
        type="search"
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
        disabled={disabled}
        placeholder="Search…"
      />
    </label>
  );
}
export function FilterBar({
  children,
  onReset,
  disabled,
}: {
  children?: ReactNode;
  onReset?: () => void;
  disabled?: boolean;
}) {
  return (
    <div className="filter-bar">
      {children}
      {onReset && (
        <Button variant="ghost" onClick={onReset} disabled={disabled}>
          Reset filters
        </Button>
      )}
    </div>
  );
}

/**
 * One labelled filter control for list toolbars: visible label to the left of the control (the pattern
 * most lists already used). The label is the control's accessible name (wraps it), so pass a bare Select/Input.
 */
export function FilterField({
  label,
  children,
  className,
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <label className={cn("filter-field", className)}>
      <span className="filter-field-label">{label}</span>
      {children}
    </label>
  );
}

/** Native select consumer: settings templates, client/project status and tenant entity choices. */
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
            {...field}
            value={field.value ?? ""}
            disabled={disabled}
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
export function RHFCheckbox<T extends FieldValues>({
  control,
  name,
  label,
  disabled,
  hint,
}: {
  control: Control<T>;
  name: FieldPath<T>;
  label: string;
  disabled?: boolean;
  hint?: string;
}) {
  const id = useId();
  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <div className="form-field checkbox-field">
          <label
            htmlFor={id}
            className={cn(
              "field-label inline-flex items-center gap-2.5 text-sm font-medium text-foreground cursor-pointer select-none",
              disabled && "opacity-60 cursor-not-allowed",
            )}
          >
            <input
              id={id}
              type="checkbox"
              name={field.name}
              ref={field.ref}
              onBlur={field.onBlur}
              checked={!!field.value}
              onChange={(e) => field.onChange(e.target.checked)}
              disabled={disabled}
              aria-invalid={fieldState.error ? true : undefined}
              aria-describedby={
                [hint ? `${id}-hint` : null, fieldState.error ? `${id}-error` : null]
                  .filter(Boolean)
                  .join(" ") || undefined
              }
              className="h-4 w-4 rounded border-border text-primary accent-primary focus:ring-2 focus:ring-ring focus:ring-offset-1 cursor-pointer transition-all"
            />
            <span>{label}</span>
          </label>
          {hint && (
            <p id={`${id}-hint`} className="field-hint pl-6.5">
              {hint}
            </p>
          )}
          {fieldState.error && (
            <p id={`${id}-error`} className="field-error pl-6.5">
              {fieldState.error.message}
            </p>
          )}
        </div>
      )}
    />
  );
}

/** Multiline business text: profile addresses, client notes and stored bank details. */
export function RHFTextarea<T extends FieldValues>({
  control,
  name,
  label,
  hint,
  required,
  inputProps,
}: {
  control: Control<T>;
  name: FieldPath<T>;
  label: string;
  hint?: string;
  required?: boolean;
  inputProps?: ComponentProps<"textarea">;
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
          <Textarea {...inputProps} {...field} value={field.value ?? ""} />
        </FormField>
      )}
    />
  );
}
