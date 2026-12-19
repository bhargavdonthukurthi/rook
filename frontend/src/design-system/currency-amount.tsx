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

/** Keep the ISO currency code and full, locale-formatted amount together in a right-aligned table cell. */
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
        "currency-amount ml-auto max-w-[148px] text-right leading-tight tabular-nums",
        bold && "font-semibold",
        className,
      )}
      dir="ltr"
    >
      <span className="currency-amount-code mr-1 inline-block text-xs text-muted-foreground">
        {code}
      </span>{" "}
      <span className="currency-amount-value inline-block max-w-full [overflow-wrap:anywhere]">
        {formattedDigits}
      </span>
    </div>
  );
}
