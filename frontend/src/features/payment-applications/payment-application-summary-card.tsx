import React from "react";
import { exponentForCurrency, fromMinor } from "../../domain/money";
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
  className?: string;
}

export function formatCurrency(minor: number, currency: string): string {
  const exp = exponentForCurrency(currency);
  const major = fromMinor(minor, exp);
  const formatted = new Intl.NumberFormat("en-US", {
    minimumFractionDigits: exp,
    maximumFractionDigits: exp,
  }).format(major);
  return `${currency} ${formatted}`;
}

export function PaymentApplicationSummaryCard({
  summary,
  currency,
  retentionPercent,
  taxPercent,
  className = "",
}: PaymentApplicationSummaryCardProps) {
  const retPct = summary.retention_percent ?? retentionPercent ?? 10;
  const vatPct = summary.tax_percent ?? taxPercent ?? 5;

  return (
    <div
      className={`payment-apps-summary-card ${className}`.trim()}
      data-testid="payment-application-summary-card"
    >
      <div className="payment-apps-summary-title">
        Payment Application Calculations
      </div>

      <div className="payment-apps-summary-row">
        <span>Contract Total</span>
        <span style={{ fontWeight: 600 }}>
          {formatCurrency(summary.contract_total_minor, currency)}
        </span>
      </div>

      <div className="payment-apps-summary-row">
        <span>A | Previous Work Done</span>
        <span style={{ fontWeight: 500 }}>
          {formatCurrency(summary.previous_work_minor, currency)}
        </span>
      </div>

      <div className="payment-apps-summary-row">
        <span>B | Current Work Done</span>
        <span className="payment-apps-text-brand" style={{ fontWeight: 600 }}>
          {formatCurrency(summary.current_work_minor, currency)}
        </span>
      </div>

      <div className="payment-apps-summary-row">
        <span>C | Cumulative Work Done (A + B)</span>
        <span style={{ fontWeight: 500 }}>
          {formatCurrency(summary.cumulative_work_minor, currency)}
        </span>
      </div>

      <div className="payment-apps-summary-row">
        <span>Less: Retention Withheld ({retPct}%)</span>
        <span className="payment-apps-text-danger" style={{ fontWeight: 500 }}>
          -{formatCurrency(summary.retention_amount_minor, currency)}
        </span>
      </div>

      <div className="payment-apps-summary-row">
        <span>Net Work Done (B - Retention)</span>
        <span style={{ fontWeight: 500 }}>
          {formatCurrency(summary.overall_current_minor, currency)}
        </span>
      </div>

      <div className="payment-apps-summary-row">
        <span>VAT / Tax ({vatPct}%)</span>
        <span className="payment-apps-text-success" style={{ fontWeight: 500 }}>
          +{formatCurrency(summary.tax_amount_minor, currency)}
        </span>
      </div>

      <div className="payment-apps-summary-row highlight">
        <span style={{ fontWeight: 700 }}>Total Claim Due</span>
        <span style={{ fontWeight: 700, fontSize: "1.05rem" }}>
          {formatCurrency(summary.total_amount_minor, currency)}
        </span>
      </div>
    </div>
  );
}
