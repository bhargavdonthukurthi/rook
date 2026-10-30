import {
  Controller,
  type Control,
  type FieldPath,
  type FieldValues,
} from "react-hook-form";
import { FormField, QuantityInput } from "../../design-system";

/** Quantity (thousandths) field bound to a `number | null` form value; mirrors RHFMoneyInput. */
export function RHFQuantityField<T extends FieldValues>({
  control,
  name,
  label,
  unit,
  hint,
  required,
  disabled,
  onValueChange,
}: {
  control: Control<T>;
  name: FieldPath<T>;
  label: string;
  unit?: string;
  hint?: string;
  required?: boolean;
  disabled?: boolean;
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
          <QuantityInput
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
