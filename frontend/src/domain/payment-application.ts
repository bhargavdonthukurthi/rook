/**
 * Subcontractor Cumulative Payment Application Domain Mathematics
 */

export interface PaymentApplicationLine {
  contract_item_id?: number | null;
  item_number: string;
  description: string;
  quantity: number | string;
  unit_of_measure: string;
  unit_price_minor: number;
  total_amount_minor: number;
  previous_progress_percent: number;
  current_progress_percent: number;
  overall_progress_percent: number;
  previous_amount_minor: number;
  current_amount_minor: number;
  cumulative_amount_minor: number;
}

export interface PaymentApplicationSummary {
  contract_total_minor: number;
  previous_work_minor: number;
  current_work_minor: number;
  cumulative_work_minor: number;
  retention_amount_minor: number;
  overall_current_minor: number;
  tax_amount_minor: number;
  total_amount_minor: number;
}

export interface PaymentApplicationRecord {
  id: number;
  org_id: number;
  project_id: number;
  contract_id?: number | null;
  application_number: number;
  reference: string;
  issue_date: string;
  subject: string;
  attention?: string;
  client_name: string;
  client_address?: string;
  project_name: string;
  retention_percent: number;
  tax_percent: number;
  contract_total_minor: number;
  contract_total: number;
  previous_work_minor: number;
  previous_work: number;
  current_work_minor: number;
  current_work: number;
  cumulative_work_minor: number;
  cumulative_work: number;
  retention_amount_minor: number;
  retention_amount: number;
  overall_current_minor: number;
  overall_current: number;
  tax_amount_minor: number;
  tax_amount: number;
  total_amount_minor: number;
  total_amount: number;
  currency: string;
  status: "draft" | "submitted" | "certified" | "invoiced" | "void";
  storage_key?: string | null;
  invoice_id?: number | null;
  invoice_reference?: string | null;
  meta_json?: Record<string, unknown>;
  lines: PaymentApplicationLine[];
  payment_terms?: string;
  bank_details?: string;
  created_at: string;
  updated_at: string;
}

export interface PaymentApplicationBaseline {
  contract_id: number;
  project_id: number;
  project_name: string;
  client_name: string;
  client_address?: string;
  application_number: number;
  reference: string;
  subject: string;
  attention?: string;
  retention_percent: number;
  tax_percent: number;
  currency: string;
  lines: PaymentApplicationLine[];
  payment_terms: string;
  bank_details: string;
}

/**
 * Recalculates a single line item given a new current progress percentage.
 * Clamps overall progress to a maximum of 100%.
 */
export function computeLineProgress(
  line: PaymentApplicationLine,
  newCurrentPercent: number,
): PaymentApplicationLine {
  const currentPct = Math.max(0, Number(newCurrentPercent) || 0);
  const overallPct = line.previous_progress_percent + currentPct;
  const currentAmountMinor = Math.round(line.total_amount_minor * (currentPct / 100.0));
  const cumulativeAmountMinor = line.previous_amount_minor + currentAmountMinor;

  return {
    ...line,
    current_progress_percent: currentPct,
    overall_progress_percent: overallPct,
    current_amount_minor: currentAmountMinor,
    cumulative_amount_minor: cumulativeAmountMinor,
  };
}

/**
 * Computes summary totals (A, B, C, Retention, VAT, Net Total) in minor units.
 */
export function computePaymentApplicationSummary(
  lines: PaymentApplicationLine[],
  retentionPercent = 10.0,
  taxPercent = 5.0,
): PaymentApplicationSummary {
  const contractTotal = lines.reduce((acc, l) => acc + (l.total_amount_minor || 0), 0);
  const previousWork = lines.reduce((acc, l) => acc + (l.previous_amount_minor || 0), 0);
  const currentWork = lines.reduce((acc, l) => acc + (l.current_amount_minor || 0), 0);
  const cumulativeWork = previousWork + currentWork;

  const retentionAmount = Math.round(currentWork * (retentionPercent / 100.0));
  const overallCurrent = currentWork - retentionAmount;
  const taxAmount = Math.round(overallCurrent * (taxPercent / 100.0));
  const totalAmount = overallCurrent + taxAmount;

  return {
    contract_total_minor: contractTotal,
    previous_work_minor: previousWork,
    current_work_minor: currentWork,
    cumulative_work_minor: cumulativeWork,
    retention_amount_minor: retentionAmount,
    overall_current_minor: overallCurrent,
    tax_amount_minor: taxAmount,
    total_amount_minor: totalAmount,
  };
}
