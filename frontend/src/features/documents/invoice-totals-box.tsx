import { formatMoney } from "../../domain/money";
import type { MoneyBreakdown } from "../../domain/document";

export function InvoiceTotalsBox({
  breakdown,
  currency,
  discountValue = 0,
  discountIsPercent = true,
  taxPercent = 0,
  shippingCharges = 0,
  adjustment = 0,
  roundOff = 0,
  retentionPercent = 0,
}: {
  breakdown: MoneyBreakdown;
  currency: string;
  discountValue?: number;
  discountIsPercent?: boolean;
  taxPercent?: number;
  shippingCharges?: number;
  adjustment?: number;
  roundOff?: number;
  retentionPercent?: number;
}) {
  const safeCurrency = currency || "USD";

  function money(minor: number): string {
    try {
      return formatMoney(minor, safeCurrency);
    } catch {
      return "Amount unavailable";
    }
  }

  const hasDiscount = breakdown.discount > 0 || discountValue > 0;
  const hasTax = breakdown.tax > 0 || taxPercent > 0;
  const hasShipping = breakdown.shipping > 0 || shippingCharges > 0;
  const hasAdjustment = breakdown.adjustment !== 0 || adjustment !== 0;
  const hasRoundOff = breakdown.roundOff !== 0 || roundOff !== 0;
  const hasRetention = breakdown.retention > 0 || retentionPercent > 0;

  return (
    <div className="w-full max-w-sm ml-auto bg-surface-subtle/50 rounded-xl border border-border/80 p-4 space-y-2.5 text-xs shadow-xs">
      {/* Subtotal */}
      <div className="flex items-center justify-between">
        <span className="text-secondary font-medium">Subtotal</span>
        <span className="font-mono tabular-nums font-semibold text-primary">
          {money(breakdown.subtotal)}
        </span>
      </div>

      {/* Discount */}
      {hasDiscount && (
        <div className="flex items-center justify-between text-danger">
          <span className="font-medium">
            Discount (
            {discountIsPercent
              ? `${discountValue}%`
              : money(breakdown.discount)}
            )
          </span>
          <span className="font-mono tabular-nums font-semibold">
            -{money(breakdown.discount)}
          </span>
        </div>
      )}

      {/* Tax */}
      {hasTax && (
        <div className="flex items-center justify-between text-secondary">
          <span className="font-medium">
            Tax {taxPercent > 0 ? `(${taxPercent}%)` : ""}
          </span>
          <span className="font-mono tabular-nums font-semibold text-primary">
            +{money(breakdown.tax)}
          </span>
        </div>
      )}

      {/* Shipping charges */}
      {hasShipping && (
        <div className="flex items-center justify-between text-secondary">
          <span className="font-medium">Shipping charges</span>
          <span className="font-mono tabular-nums font-semibold text-primary">
            +{money(breakdown.shipping)}
          </span>
        </div>
      )}

      {/* Adjustment */}
      {hasAdjustment && (
        <div className="flex items-center justify-between text-secondary">
          <span className="font-medium">Adjustment</span>
          <span className="font-mono tabular-nums font-semibold text-primary">
            {breakdown.adjustment > 0 ? "+" : ""}
            {money(breakdown.adjustment)}
          </span>
        </div>
      )}

      {/* Round off */}
      {hasRoundOff && (
        <div className="flex items-center justify-between text-secondary">
          <span className="font-medium">Round off</span>
          <span className="font-mono tabular-nums font-semibold text-primary">
            {breakdown.roundOff > 0 ? "+" : ""}
            {money(breakdown.roundOff)}
          </span>
        </div>
      )}

      <div className="border-t border-border/70 my-2" />

      {/* Grand total */}
      <div className="flex items-center justify-between p-2.5 rounded-lg bg-surface-subtle border border-border/80 text-sm font-bold text-foreground">
        <span>Grand total</span>
        <span className="font-mono tabular-nums text-base text-brand">
          {money(breakdown.total)}
        </span>
      </div>

      {/* Retention and Payable Now */}
      {hasRetention && (
        <div className="pt-2 border-t border-border/60 space-y-1.5">
          <div className="flex items-center justify-between text-warning font-medium">
            <span>
              Retention held {retentionPercent > 0 ? `(${retentionPercent}%)` : ""}
            </span>
            <span className="font-mono tabular-nums font-semibold">
              -{money(breakdown.retention)}
            </span>
          </div>

          <div className="flex items-center justify-between p-2 rounded-lg bg-success/10 border border-success/20 text-xs font-bold text-success ">
            <span>Payable now</span>
            <span className="font-mono tabular-nums text-sm">
              {money(breakdown.balance)}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
