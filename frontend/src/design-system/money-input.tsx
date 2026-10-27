import { useId, useState, type ComponentProps } from "react";
import {
  Controller,
  type Control,
  type FieldPath,
  type FieldValues,
} from "react-hook-form";
import { FormField } from "./controls";
import { cn } from "./utils";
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
  currencyPosition?: "prefix" | "suffix";
};

const maxMinor = BigInt(Number.MAX_SAFE_INTEGER);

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
 * Parse what the user typed without floating point. Commas and spaces are ignored (paste-friendly),
 * "." is the decimal separator, and more fraction digits than the exponent are rejected.
 */
export function parseMoneyText(
  raw: string,
  exponent: number,
  allowNegative: boolean,
): ParsedMoneyText {
  const text = raw.replace(/[\s,]/g, "");
  const pattern = allowNegative ? /^-?\d*(?:\.\d*)?$/ : /^\d*(?:\.\d*)?$/;
  if (!pattern.test(text)) return { ok: false };
  const negative = text.startsWith("-");
  const [integer = "", fraction = ""] = (negative ? text.slice(1) : text).split(
    ".",
  );
  if (fraction.length > exponent) return { ok: false };
  if (text.includes(".") && exponent === 0) return { ok: false };
  if (integer === "" && fraction === "") return { ok: true, minor: null, text };
  const magnitude =
    BigInt(integer || "0") * 10n ** BigInt(exponent) +
    BigInt(fraction.padEnd(exponent, "0") || "0");
  if (magnitude > maxMinor) return { ok: false };
  const minor = Number(magnitude);
  return { ok: true, minor: negative && minor !== 0 ? -minor : minor, text };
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
  disabled,
  className,
  onFocus,
  onBlur,
  "aria-describedby": describedBy,
  "aria-invalid": ariaInvalid,
  ...inputProps
}: MoneyInputProps) {
  const currencyId = useId();
  const exponent = exponentForCurrency(currency);
  const code = normalizeCurrency(currency) ?? currency;
  // null means "not editing": show the grouped, fully padded amount.
  const [draft, setDraft] = useState<string | null>(null);
  const isInvalid = invalid || ariaInvalid === true || ariaInvalid === "true";

  const draftResult =
    draft === null ? null : parseMoneyText(draft, exponent, allowNegative);
  // An external change to the value (form reset, server data) wins over stale draft text.
  const draftIsCurrent =
    draft !== null && draftResult?.ok === true && draftResult.minor === value;
  const shown = draftIsCurrent ? draft : formatMinorText(value, exponent, true);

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
        aria-describedby={[describedBy, currencyId].filter(Boolean).join(" ")}
        onFocus={(event) => {
          setDraft(formatMinorText(value, exponent, false));
          onFocus?.(event);
        }}
        onChange={(event) => {
          const result = parseMoneyText(
            event.target.value,
            exponent,
            allowNegative,
          );
          // Reject keystrokes that exceed the currency exponent or the safe-integer range.
          if (!result.ok) return;
          setDraft(event.target.value);
          if (result.minor !== value) onChange(result.minor);
        }}
        onBlur={(event) => {
          setDraft(null);
          onBlur?.(event);
        }}
      />
      <span id={currencyId} className="money-input-currency">
        {code}
      </span>
    </div>
  );
}

export type RHFMoneyInputProps<T extends FieldValues> = {
  control: Control<T>;
  name: FieldPath<T>;
  label: string;
  currency: string;
  hint?: string;
  required?: boolean;
  disabled?: boolean;
  allowNegative?: boolean;
  onValueChange?: (minor: number | null) => void;
};

/** Minor-unit money field bound to a `number | null` form value. */
export function RHFMoneyInput<T extends FieldValues>({
  control,
  name,
  label,
  currency,
  hint,
  required,
  disabled,
  allowNegative,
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
          error={fieldState.error?.message}
        >
          <MoneyInput
            name={field.name}
            ref={field.ref}
            onBlur={field.onBlur}
            currency={currency}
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
