import {
  Children,
  cloneElement,
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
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
import { Button as ShadcnButton } from "./primitives/button";

// Shared shadcn-style variant wrapper; native button keeps explicit submit semantics.
// Compose these existing shared styles with semantic navigation links as well as buttons.
export const buttonVariants = cva("button", {
  variants: {
    variant: {
      primary: "button-primary",
      secondary: "button-secondary",
      outline: "button-secondary",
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
  VariantProps<typeof buttonVariants> & { pending?: boolean; asChild?: boolean };

function mapVariantToShadcn(variant?: "primary" | "secondary" | "outline" | "ghost" | "destructive" | null) {
  switch (variant) {
    case "primary":
      return "default" as const;
    case "secondary":
      return "secondary" as const;
    case "outline":
      return "outline" as const;
    case "ghost":
      return "ghost" as const;
    case "destructive":
      return "destructive" as const;
    default:
      return "default" as const;
  }
}

function mapSizeToShadcn(size?: "xs" | "sm" | "md" | "lg" | "icon-sm" | null) {
  switch (size) {
    case "xs":
      return "xs" as const;
    case "sm":
      return "sm" as const;
    case "md":
      return "default" as const;
    case "lg":
      return "lg" as const;
    case "icon-sm":
      return "icon-sm" as const;
    default:
      return "default" as const;
  }
}

export function Button({
  className,
  variant,
  size,
  pending = false,
  disabled,
  children,
  type = "button",
  asChild,
  ...props
}: ButtonProps) {
  return (
    <ShadcnButton
      {...props}
      type={type}
      asChild={asChild}
      variant={mapVariantToShadcn(variant)}
      size={mapSizeToShadcn(size)}
      className={cn(buttonVariants({ variant, size }), className)}
      disabled={disabled || pending}
      aria-busy={pending || undefined}
    >
      {asChild ? (
        children
      ) : (
        <>
          <span className="button-label">{children}</span>
          {pending && <LoaderCircle className="pending-icon" aria-hidden="true" />}
        </>
      )}
    </ShadcnButton>
  );
}
export type IconButtonProps = Omit<ButtonProps, "children" | "aria-label"> & {
  label: string;
  children: ReactNode;
};
/**
 * The one tooltip of the app: `text` shows on hover and focus of the single child (a button). It describes the control; it is
 * never the only place something important is said.
 */
export function TextTooltip({
  text,
  side,
  align,
  sideOffset = 4,
  children,
}: {
  text: string;
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
  sideOffset?: number;
  children: ReactElement;
}) {
  return (
    <Tooltip.Provider delayDuration={200}>
      <Tooltip.Root>
        <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content
            className="tooltip"
            side={side}
            align={align}
            sideOffset={sideOffset}
          >
            {text}
            <Tooltip.Arrow />
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  );
}
export function IconButton({ label, children, ...props }: IconButtonProps) {
  return (
    <TextTooltip text={label}>
      <Button
        {...props}
        className={cn("icon-button", props.className)}
        aria-label={label}
      >
        {children}
      </Button>
    </TextTooltip>
  );
}
export function Input({ className, ...props }: ComponentProps<"input">) {
  return <input {...props} className={cn("input", className)} />;
}
export function Textarea({ className, ...props }: ComponentProps<"textarea">) {
  return <textarea {...props} className={cn("input textarea", className)} />;
}
export function AutoGrowTextarea({
  className,
  rows = 1,
  ref,
  onInput,
  value,
  ...props
}: ComponentProps<"textarea">) {
  const innerRef = useRef<HTMLTextAreaElement | null>(null);
  const syncHeight = useCallback(() => {
    const el = innerRef.current;
    if (!el) return;
    el.style.height = "auto";
    if (el.scrollHeight > 0) el.style.height = `${el.scrollHeight}px`;
  }, []);
  useLayoutEffect(() => {
    syncHeight();
  }, [value, syncHeight]);
  const assignRef = useCallback(
    (node: HTMLTextAreaElement | null) => {
      innerRef.current = node;
      if (typeof ref === "function") ref(node);
      else if (ref && typeof ref === "object") ref.current = node;
      if (node) syncHeight();
    },
    [ref, syncHeight],
  );
  return (
    <textarea
      {...props}
      ref={assignRef}
      rows={rows}
      value={value}
      onInput={(event) => {
        syncHeight();
        onInput?.(event);
      }}
      className={cn("input textarea resize-none overflow-hidden", className)}
    />
  );
}
export type FormFieldProps = {
  id?: string;
  label: string;
  altLabel?: string;
  hint?: string;
  error?: string;
  required?: boolean;
  /** A small action shown at the end of the label row (for example "Paid in full" next to "Paid now"). */
  labelAction?: ReactNode;
  children: ReactElement<ComponentProps<"input">>;
};
export function FormField({
  id: explicitId,
  label,
  altLabel,
  hint,
  error,
  required,
  labelAction,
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
      {labelAction ? (
        <div className="field-label-row">
          <Label.Root htmlFor={id} className="field-label">
            {label}
            {required && <span aria-hidden="true"> *</span>}
          </Label.Root>
          {labelAction}
        </div>
      ) : (
        <Label.Root htmlFor={id} className="field-label">
          {label}
          {required && <span aria-hidden="true"> *</span>}
        </Label.Root>
      )}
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
  placeholder?: string;
};
export function SearchBar({
  label,
  value,
  onValueChange,
  disabled,
  placeholder = "Search…",
}: SearchBarProps) {
  return (
    <label className="search-bar">
      <span className="sr-only">{label}</span>
      <Input
        type="search"
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
        disabled={disabled}
        placeholder={placeholder}
      />
    </label>
  );
}
export function FilterBar({
  children,
  onReset,
  disabled,
  inert,
}: {
  children?: ReactNode;
  onReset?: () => void;
  disabled?: boolean;
  inert?: boolean;
}) {
  return (
    <div className="filter-bar" inert={inert}>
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

export function RHFCheckbox<T extends FieldValues>({
  control,
  name,
  label,
  disabled,
  hint,
  onValueChange,
}: {
  control: Control<T>;
  name: FieldPath<T>;
  label: string;
  disabled?: boolean;
  hint?: string;
  onValueChange?: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => {
        const isDisabled = disabled || field.disabled;
        return (
          <div className="form-field checkbox-field">
            <label
              htmlFor={id}
              className={cn(
                "field-label inline-flex items-center gap-2.5 text-sm font-medium text-foreground cursor-pointer select-none",
                isDisabled && "opacity-60 cursor-not-allowed",
              )}
            >
              <input
                id={id}
                type="checkbox"
                name={field.name}
                ref={field.ref}
                onBlur={field.onBlur}
                checked={!!field.value}
                onChange={(e) => {
                  field.onChange(e.target.checked);
                  onValueChange?.(e.target.checked);
                }}
                disabled={isDisabled}
                aria-invalid={fieldState.error ? true : undefined}
                aria-describedby={
                  [hint ? `${id}-hint` : null, fieldState.error ? `${id}-error` : null]
                    .filter(Boolean)
                    .join(" ") || undefined
                }
                className={cn(
                  "h-4 w-4 rounded border-border text-primary accent-primary focus:ring-2 focus:ring-ring focus:ring-offset-1 transition-all",
                  isDisabled ? "cursor-not-allowed" : "cursor-pointer",
                )}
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
        );
      }}
    />
  );
}

export function Checkbox({
  checked,
  onCheckedChange,
  label,
  disabled,
  hint,
}: {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
  hint?: string;
}) {
  const id = useId();
  return (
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
          checked={checked}
          onChange={(e) => onCheckedChange(e.target.checked)}
          disabled={disabled}
          className="h-4 w-4 rounded border-border text-primary accent-primary focus:ring-2 focus:ring-ring focus:ring-offset-1 transition-all cursor-pointer disabled:cursor-not-allowed"
        />
        <span>{label}</span>
      </label>
      {hint && (
        <p id={`${id}-hint`} className="field-hint pl-6.5">
          {hint}
        </p>
      )}
    </div>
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
