import { useId, useState, type ComponentProps, type ReactNode } from "react";
import {
  Controller,
  type Control,
  type FieldPath,
  type FieldValues,
} from "react-hook-form";
import { FormField } from "./controls";
import { cn } from "./utils";
import { parseMoneyInput } from "../domain/decimal-text";
import {
  decimalMoney,
  exponentForCurrency,
  normalizeCurrency,
} from "../domain/money";

export type MoneyInputProps = Omit<
  ComponentProps<"input">,
  | "value"
  | "defaultValue"
  | "onChange"
  | "type"
  | "inputMode"
  | "min"
  | "max"
  | "step"
> & {
  /** Amount in minor units (cents, paise, ...), or null when empty. */
  value: number | null;
  onChange: (minor: number | null) => void;
  /** ISO code or recognised symbol; decides the number of fraction digits. */
  currency: string;
  invalid?: boolean;
  /** Permit a leading minus sign (credits, adjustments). */
  allowNegative?: boolean;
  currencyPosition?: "prefix" | "suffix" | "none";
  /** Override the rendered currency label (e.g. "₹" instead of "INR"). */
  currencyLabel?: string;
};

/** Group the integer digits with commas; the amount input always uses "." for decimals. */
function group(integer: string): string {
  return integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** Exact text for a minor amount, e.g. 123450 -> "1,234.50" (JPY: "1,235"). */
export function formatMinorText(
  minor: number | null,
  exponent: number,
  grouped: boolean,
): string {
  if (minor === null || !Number.isSafeInteger(minor)) return "";
  const plain = decimalMoney(minor, exponent);
  if (!grouped) return plain;
  const negative = plain.startsWith("-");
  const [integer = "0", fraction] = (negative ? plain.slice(1) : plain).split(
    ".",
  );
  return `${negative ? "-" : ""}${group(integer)}${fraction === undefined ? "" : `.${fraction}`}`;
}

export type ParsedMoneyText =
  { ok: true; minor: number | null; text: string } | { ok: false };

/**
 * Parse what the user typed without floating point. "." is the decimal separator and "," groups thousands (1,234,567 or
 * 12,34,567); a lone comma that cannot be a thousands separator is a decimal comma ("12,50" is 12.50); digits of other
 * scripts are read as ASCII. More fraction digits than the exponent, or an ambiguous text such as "12,500" in a
 * three-decimal currency, is `{ ok: false }`. The input itself uses `parseMoneyInput`, which also says why.
 */
export function parseMoneyText(
  raw: string,
  exponent: number,
  allowNegative: boolean,
): ParsedMoneyText {
  const result = parseMoneyInput(raw, exponent, allowNegative);
  if (!result.ok || "ambiguous" in result) return { ok: false };
  return { ok: true, minor: result.minor, text: result.text };
}

/**
 * Text field for money that edits a minor-unit integer. It keeps the raw text while typing
 * and groups digits on blur. Never type=number, never floating point.
 */
export function MoneyInput({
  value,
  onChange,
  currency,
  invalid,
  allowNegative = false,
  currencyPosition = "suffix",
  currencyLabel,
  disabled,
  className,
  onFocus,
  onBlur,
  "aria-describedby": describedBy,
  "aria-invalid": ariaInvalid,
  ...inputProps
}: MoneyInputProps) {
  const currencyId = useId();
  const hintId = useId();
  const exponent = exponentForCurrency(currency);
  const code = currencyLabel ?? normalizeCurrency(currency) ?? currency;
  // null means "not editing": show the grouped, fully padded amount.
  const [draft, setDraft] = useState<string | null>(null);
  // Why the last keystroke was refused: announced politely and shown under the field until the next valid one.
  const [refused, setRefused] = useState("");
  const isInvalid = invalid || ariaInvalid === true || ariaInvalid === "true";

  const draftResult =
    draft === null ? null : parseMoneyInput(draft, exponent, allowNegative);
  // An ambiguous text ("12,500") keeps no value; it stays on screen with its hint so nothing is guessed.
  const ambiguous =
    draftResult?.ok === true && "ambiguous" in draftResult
      ? draftResult.hint
      : "";
  // An external change to the value (form reset, server data) wins over stale draft text.
  const draftIsCurrent =
    draft !== null && draftResult?.ok === true && draftResult.minor === value;
  const shown = draftIsCurrent ? draft : formatMinorText(value, exponent, true);
  const hint = refused || ambiguous;

  return (
    <div
      className={cn("money-input", className)}
      data-currency-position={currencyPosition}
      data-invalid={isInvalid || undefined}
      data-disabled={disabled || undefined}
    >
      <input
        {...inputProps}
        type="text"
        inputMode={exponent === 0 ? "numeric" : "decimal"}
        autoComplete="off"
        spellCheck={false}
        className="input money-input-field"
        disabled={disabled}
        value={shown}
        aria-invalid={isInvalid ? true : undefined}
        aria-describedby={[
          describedBy,
          currencyPosition !== "none" ? currencyId : undefined,
          hint ? hintId : undefined,
        ]
          .filter(Boolean)
          .join(" ")}
        onFocus={(event) => {
          setDraft(formatMinorText(value, exponent, false));
          onFocus?.(event);
        }}
        onChange={(event) => {
          const result = parseMoneyInput(
            event.target.value,
            exponent,
            allowNegative,
          );
          // Reject keystrokes that exceed the currency exponent or the safe-integer range, and say why.
          if (!result.ok) {
            setRefused(result.hint);
            return;
          }
          setRefused("");
          setDraft(event.target.value);
          if (result.minor !== value) onChange(result.minor);
        }}
        onBlur={(event) => {
          setRefused("");
          // An ambiguous text stays visible with its hint instead of silently turning into an empty field.
          if (!ambiguous) setDraft(null);
          onBlur?.(event);
        }}
      />
      {currencyPosition !== "none" && (
        <span id={currencyId} className="money-input-currency">
          {code}
        </span>
      )}
      <span id={hintId} className="money-input-hint" role="status">
        {hint}
      </span>
    </div>
  );
}

export type RHFMoneyInputProps<T extends FieldValues> = {
  control: Control<T>;
  name: FieldPath<T>;
  label: string;
  currency: string;
  currencyPosition?: "prefix" | "suffix" | "none";
  currencyLabel?: string;
  hint?: string;
  required?: boolean;
  disabled?: boolean;
  allowNegative?: boolean;
  /** Shown at the end of the label row, see FormField. */
  labelAction?: ReactNode;
  placeholder?: string;
  onValueChange?: (minor: number | null) => void;
};

/** Minor-unit money field bound to a `number | null` form value. */
export function RHFMoneyInput<T extends FieldValues>({
  control,
  name,
  label,
  currency,
  currencyPosition,
  currencyLabel,
  hint,
  required,
  disabled,
  allowNegative,
  labelAction,
  placeholder,
  onValueChange,
}: RHFMoneyInputProps<T>) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <FormField
          label={label}
          hint={hint}
          required={required}
          labelAction={labelAction}
          error={fieldState.error?.message}
        >
          <MoneyInput
            name={field.name}
            placeholder={placeholder}
            ref={field.ref}
            onBlur={field.onBlur}
            currency={currency}
            currencyPosition={currencyPosition}
            currencyLabel={currencyLabel}
            allowNegative={allowNegative}
            disabled={disabled ?? field.disabled}
            value={typeof field.value === "number" ? field.value : null}
            onChange={(minor) => {
              field.onChange(minor);
              onValueChange?.(minor);
            }}
          />
        </FormField>
      )}
    />
  );
}
