import { formatMoneyParts } from "../domain/money";
import { cn } from "./utils";

export type CurrencyAmountProps = {
  minor: number;
  currency: string;
  locale?: string;
  /** Prepended to positive digits (e.g., "-" on deductions or "−" on ledger credits). */
  sign?: "-" | "−";
  bold?: boolean;
  className?: string;
};

/**
 * Right-aligned multi-line currency cell display: normal figures sit on one line (`AED 1,36,920.00`),
 * long figures break cleanly between the ISO currency code and full digits inside `max-w-[148px]`,
 * and extreme outliers wrap cleanly via `[overflow-wrap:anywhere]` without ellipsis truncation.
 */
export function CurrencyAmount({
  minor,
  currency,
  locale,
  sign,
  bold = false,
  className,
}: CurrencyAmountProps) {
  const { currency: code, digits } = formatMoneyParts(minor, currency, locale);
  const formattedDigits = sign && minor > 0 ? `${sign}${digits}` : digits;
  return (
    <div
      className={cn(
        "ml-auto max-w-[148px] text-right leading-tight tabular-nums",
        bold && "font-semibold",
        className,
      )}
    >
      <span className="mr-1 inline-block text-xs text-muted-foreground">
        {code}
      </span>{" "}
      <span className="inline-block max-w-full [overflow-wrap:anywhere]">
        {formattedDigits}
      </span>
    </div>
  );
}
