import {
  Controller,
  type Control,
  type FieldPath,
  type FieldValues,
} from "react-hook-form";
import type { ReactNode } from "react";
import {
  FormField,
  QuantityInput,
  type QuantityInputProps,
} from "../../design-system";

/** The quantity input with an action button on the same row (its hint and error stay underneath both). */
function QuantityWithAction({
  action,
  ...props
}: QuantityInputProps & { action?: ReactNode }) {
  if (!action) return <QuantityInput {...props} />;
  return (
    <div className="flex items-start gap-2">
      <QuantityInput {...props} className="min-w-0 flex-1" />
      {action}
    </div>
  );
}

/** Quantity (thousandths) field bound to a `number | null` form value; mirrors RHFMoneyInput. */
export function RHFQuantityField<T extends FieldValues>({
  control,
  name,
  label,
  unit,
  hint,
  required,
  disabled,
  action,
  onValueChange,
}: {
  control: Control<T>;
  name: FieldPath<T>;
  label: string;
  unit?: string;
  hint?: string;
  required?: boolean;
  disabled?: boolean;
  /** A button shown beside the input, on the input's row (for example "Release all"). */
  action?: ReactNode;
  onValueChange?: (milli: number | null) => void;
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
          <QuantityWithAction
            action={action}
            name={field.name}
            ref={field.ref}
            onBlur={field.onBlur}
            unit={unit}
            disabled={disabled ?? field.disabled}
            value={typeof field.value === "number" ? field.value : null}
            onChange={(milli) => {
              field.onChange(milli);
              onValueChange?.(milli);
            }}
          />
        </FormField>
      )}
    />
  );
}
