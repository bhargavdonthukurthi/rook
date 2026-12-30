import { MoneyText } from "../../design-system";
import type { PaymentApplicationSummary } from "../../domain/payment-application";
import "./payment-applications.css";

export type PaymentApplicationSummaryData = PaymentApplicationSummary & {
  retention_percent?: number;
  tax_percent?: number;
};

export interface PaymentApplicationSummaryCardProps {
  summary: PaymentApplicationSummaryData;
  currency: string;
  retentionPercent?: number;
  taxPercent?: number;
  hideTitle?: boolean;
  className?: string;
}

export function PaymentApplicationSummaryCard({
  summary,
  currency,
  retentionPercent,
  taxPercent,
  hideTitle = false,
  className = "",
}: PaymentApplicationSummaryCardProps) {
  const retPct = summary.retention_percent ?? retentionPercent ?? 10;
  const vatPct = summary.tax_percent ?? taxPercent ?? 5;

  return (
    <div
      className={`payment-apps-summary-card ${className}`.trim()}
      data-testid="payment-application-summary-card"
    >
      {!hideTitle && (
        <div className="payment-apps-summary-title">
          Payment Application Calculations
        </div>
      )}

      <div className="payment-apps-summary-row">
        <span>Contract Total</span>
        <span className="payment-apps-summary-value">
          <MoneyText minor={summary.contract_total_minor} currency={currency} locale="en-US" />
        </span>
      </div>

      <div className="payment-apps-summary-row">
        <span>A | Previous Work Done</span>
        <span className="payment-apps-summary-value">
          <MoneyText minor={summary.previous_work_minor} currency={currency} locale="en-US" />
        </span>
      </div>

      <div className="payment-apps-summary-row">
        <span>B | Current Work Done</span>
        <span className="payment-apps-summary-value-strong">
          <MoneyText minor={summary.current_work_minor} currency={currency} locale="en-US" />
        </span>
      </div>

      <div className="payment-apps-summary-row">
        <span>C | Cumulative Work Done (A + B)</span>
        <span className="payment-apps-summary-value">
          <MoneyText minor={summary.cumulative_work_minor} currency={currency} locale="en-US" />
        </span>
      </div>

      {retPct > 0 && (
        <>
          <div className="payment-apps-summary-row">
            <span>Less: Retention Withheld ({retPct}%)</span>
            <span className="payment-apps-text-danger">
              -<MoneyText minor={summary.retention_amount_minor} currency={currency} locale="en-US" />
            </span>
          </div>

          <div className="payment-apps-summary-row">
            <span>Net Work Done (B - Retention)</span>
            <span className="payment-apps-summary-value">
              <MoneyText minor={summary.overall_current_minor} currency={currency} locale="en-US" />
            </span>
          </div>
        </>
      )}

      {vatPct > 0 && (
        <div className="payment-apps-summary-row">
          <span>VAT / Tax ({vatPct}%)</span>
          <span className="payment-apps-text-success">
            +<MoneyText minor={summary.tax_amount_minor} currency={currency} locale="en-US" />
          </span>
        </div>
      )}

      <div className="payment-apps-summary-row highlight">
        <span>Total Claim Due</span>
        <span className="payment-apps-summary-total">
          <MoneyText minor={summary.total_amount_minor} currency={currency} locale="en-US" />
        </span>
      </div>
    </div>
  );
}
