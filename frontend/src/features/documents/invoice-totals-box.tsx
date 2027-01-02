import type { ReactNode } from "react";
import { formatMoney } from "../../domain/money";
import type { MoneyBreakdown } from "../../domain/document";

type Tone = "danger" | "warning";

function Row({
  label,
  value,
  tone,
}: {
  label: ReactNode;
  value: ReactNode;
  tone?: Tone;
}) {
  return (
    <div className="document-editor-totals-row" data-tone={tone}>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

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
  kind = "invoice",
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
  kind?: "quote" | "invoice";
}) {
  const safeCurrency = currency || "USD";

  function money(minor: number): string {
    try {
      return formatMoney(minor, safeCurrency);
    } catch {
      return "Amount unavailable";
    }
  }

  const signedMoney = (minor: number) => `${minor > 0 ? "+" : ""}${money(minor)}`;
  const hasDiscount = breakdown.discount !== 0 || discountValue > 0;
  const hasTax = breakdown.tax !== 0 || taxPercent > 0;
  const hasShipping = breakdown.shipping !== 0 || shippingCharges !== 0;
  const hasAdjustment = breakdown.adjustment !== 0 || adjustment !== 0;
  const hasRoundOff = breakdown.roundOff !== 0 || roundOff !== 0;
  const hasRetention = breakdown.retention !== 0 || retentionPercent > 0;

  return (
    <dl className="document-editor-totals-box">
      <Row label="Subtotal" value={money(breakdown.subtotal)} />

      {hasDiscount && (
        <Row
          tone="danger"
          label={
            <>
              Discount (
              {discountIsPercent
                ? `${discountValue}%`
                : money(breakdown.discount)}
              )
            </>
          }
          value={signedMoney(-breakdown.discount)}
        />
      )}

      {hasTax && (
        <Row
          label={<>Tax {taxPercent > 0 ? `(${taxPercent}%)` : ""}</>}
          value={signedMoney(breakdown.tax)}
        />
      )}

      {breakdown.postTaxAdjustments?.map((row, index) => (
        <Row key={`${index}-${row.label}`} label={row.label} value={signedMoney(row.amountMinor)} />
      ))}

      {hasShipping && (
        <Row
          label="Shipping charges"
          value={signedMoney(breakdown.shipping)}
        />
      )}

      {hasAdjustment && (
        <Row
          label="Adjustment"
          value={
            <>
              {breakdown.adjustment > 0 ? "+" : ""}
              {money(breakdown.adjustment)}
            </>
          }
        />
      )}

      {hasRoundOff && (
        <Row
          label="Round off"
          value={
            <>
              {breakdown.roundOff > 0 ? "+" : ""}
              {money(breakdown.roundOff)}
            </>
          }
        />
      )}

      <div className="document-editor-totals-row document-editor-totals-grand">
        <dt>Grand total</dt>
        <dd>{money(breakdown.total)}</dd>
      </div>

      {hasRetention && (
        <>
          <Row
            tone="warning"
            label={
              <>
                Retention held{" "}
                {retentionPercent > 0 ? `(${retentionPercent}%)` : ""}
              </>
            }
            value={signedMoney(-breakdown.retention)}
          />
          <div className="document-editor-totals-row document-editor-totals-payable">
            <dt>{kind === "quote" ? "Total after retention" : "Payable now"}</dt>
            <dd>{money(breakdown.balance)}</dd>
          </div>
        </>
      )}
    </dl>
  );
}
