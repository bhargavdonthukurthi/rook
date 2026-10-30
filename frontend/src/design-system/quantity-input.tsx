import { useId, useState, type ComponentProps } from "react";
import { cn } from "./utils";
import {
  formatQuantity,
  parseQuantityInput,
  quantityText,
} from "../domain/quantity";

export type QuantityInputProps = Omit<
  ComponentProps<"input">,
  "value" | "onChange" | "type"
> & {
  /** Quantity in thousandths, or null while empty. */
  value: number | null;
  onChange: (milli: number | null) => void;
  /** Unit shown after the number ("kg", "pcs"); also read by assistive tech. */
  unit?: string;
  invalid?: boolean;
  allowNegative?: boolean;
};

/**
 * Text field for stock and goods quantities that edits an integer count of thousandths. Same behaviour as MoneyInput:
 * it keeps the raw text while typing, groups digits on blur, rejects a fourth decimal and never uses type=number.
 */
export function QuantityInput({
  value,
  onChange,
  unit,
  invalid,
  allowNegative = false,
  disabled,
  className,
  onFocus,
  onBlur,
  "aria-describedby": describedBy,
  "aria-invalid": ariaInvalid,
  ...inputProps
}: QuantityInputProps) {
  const unitId = useId();
  const hintId = useId();
  const [draft, setDraft] = useState<string | null>(null);
  // Why the last keystroke was refused: announced politely and shown under the field until the next valid one.
  const [refused, setRefused] = useState("");
  const isInvalid = invalid || ariaInvalid === true || ariaInvalid === "true";
  const draftResult =
    draft === null ? null : parseQuantityInput(draft, allowNegative);
  // An ambiguous text ("1,500") keeps no value; it stays on screen with its hint so nothing is guessed.
  const ambiguous =
    draftResult?.ok === true && "ambiguous" in draftResult
      ? draftResult.hint
      : "";
  const hint = refused || ambiguous;
  // An external change (form reset, server data) wins over stale draft text.
  const draftIsCurrent =
    draft !== null && draftResult?.ok === true && draftResult.milli === value;
  const shown = draftIsCurrent
    ? draft
    : value === null
      ? ""
      : formatQuantity(value);
  return (
    <div
      className={cn("money-input", className)}
      data-currency-position="suffix"
      data-invalid={isInvalid || undefined}
      data-disabled={disabled || undefined}
    >
      <input
        {...inputProps}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        spellCheck={false}
        className="input money-input-field"
        disabled={disabled}
        value={shown}
        aria-invalid={isInvalid ? true : undefined}
        aria-describedby={
          [describedBy, unit ? unitId : undefined, hint ? hintId : undefined]
            .filter(Boolean)
            .join(" ") || undefined
        }
        onFocus={(event) => {
          setDraft(quantityText(value));
          onFocus?.(event);
        }}
        onChange={(event) => {
          const result = parseQuantityInput(event.target.value, allowNegative);
          if (!result.ok) {
            setRefused(result.hint);
            return;
          }
          setRefused("");
          setDraft(event.target.value);
          if (result.milli !== value) onChange(result.milli);
        }}
        onBlur={(event) => {
          setRefused("");
          // An ambiguous text stays visible with its hint instead of silently turning into an empty field.
          if (!ambiguous) setDraft(null);
          onBlur?.(event);
        }}
      />
      {unit && (
        <span id={unitId} className="money-input-currency">
          {unit}
        </span>
      )}
      <span id={hintId} className="money-input-hint" role="status">
        {hint}
      </span>
    </div>
  );
}
