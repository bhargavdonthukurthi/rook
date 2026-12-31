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
  scope_type?: "base" | "additional";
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
  const currentPct = Math.round(Math.max(0, Number(newCurrentPercent) || 0) * 100) / 100;
  const overallPct = Math.round((line.previous_progress_percent + currentPct) * 100) / 100;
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

export interface NextApplicationDraft {
  application_number: number;
  reference: string;
  issue_date: string;
  lines: PaymentApplicationLine[];
  client_name: string;
  client_address?: string;
  attention?: string;
  project_id: number;
  project_name: string;
  contract_id?: number | null;
  currency: string;
  retention_percent: number;
  tax_percent: number;
  payment_terms?: string;
  bank_details?: string;
  subject: string;
}

/**
 * Recalculates total amount and previous/current/cumulative amounts
 * when quantity and/or unit price change.
 */
export function updateLineQuantityPrice(
  line: PaymentApplicationLine,
  quantity: number,
  unitPriceMinor: number,
): PaymentApplicationLine {
  const totalAmountMinor = Math.round(quantity * unitPriceMinor);
  const prevPct = line.previous_progress_percent || 0;
  const currPct = line.current_progress_percent || 0;
  const overallPct = prevPct + currPct;
  const previousAmountMinor = Math.round(totalAmountMinor * (prevPct / 100.0));
  const currentAmountMinor = Math.round(totalAmountMinor * (currPct / 100.0));
  const cumulativeAmountMinor = previousAmountMinor + currentAmountMinor;

  return {
    ...line,
    quantity,
    unit_price_minor: unitPriceMinor,
    total_amount_minor: totalAmountMinor,
    previous_amount_minor: previousAmountMinor,
    current_amount_minor: currentAmountMinor,
    cumulative_amount_minor: cumulativeAmountMinor,
    overall_progress_percent: overallPct,
  };
}

/**
 * Recalculates amounts based on existing progress percentages when the
 * scheduled total amount is edited directly (e.g. lump sum or lot items).
 */
export function updateLineScheduledTotal(
  line: PaymentApplicationLine,
  totalAmountMinor: number,
): PaymentApplicationLine {
  const total = Math.max(0, Math.round(totalAmountMinor) || 0);
  const prevPct = line.previous_progress_percent || 0;
  const currPct = line.current_progress_percent || 0;
  const overallPct = prevPct + currPct;
  const previousAmountMinor = Math.round(total * (prevPct / 100.0));
  const currentAmountMinor = Math.round(total * (currPct / 100.0));
  const cumulativeAmountMinor = previousAmountMinor + currentAmountMinor;

  return {
    ...line,
    total_amount_minor: total,
    previous_amount_minor: previousAmountMinor,
    current_amount_minor: currentAmountMinor,
    cumulative_amount_minor: cumulativeAmountMinor,
    overall_progress_percent: overallPct,
  };
}

/**
 * Recalculates baseline amount and cumulative amounts when previous progress percent changes.
 */
export function updateLinePreviousPercent(
  line: PaymentApplicationLine,
  previousPercent: number,
): PaymentApplicationLine {
  const prevPct = Math.max(0, Number(previousPercent) || 0);
  const overallPct = prevPct + (line.current_progress_percent || 0);
  const previousAmountMinor = Math.round(line.total_amount_minor * (prevPct / 100.0));
  const cumulativeAmountMinor = previousAmountMinor + (line.current_amount_minor || 0);

  return {
    ...line,
    previous_progress_percent: prevPct,
    overall_progress_percent: overallPct,
    previous_amount_minor: previousAmountMinor,
    cumulative_amount_minor: cumulativeAmountMinor,
  };
}

/**
 * Recalculates current amount and cumulative amounts given a new current progress percentage.
 * Alias for computeLineProgress.
 */
export function updateLineCurrentPercent(
  line: PaymentApplicationLine,
  currentPercent: number,
): PaymentApplicationLine {
  return computeLineProgress(line, currentPercent);
}

/**
 * Recalculates current progress percent and cumulative amounts when current amount is entered directly.
 */
export function updateLineCurrentAmount(
  line: PaymentApplicationLine,
  currentAmountMinor: number,
): PaymentApplicationLine {
  const currentAmt = Math.round(Number(currentAmountMinor) || 0);
  const currentPct =
    line.total_amount_minor > 0
      ? Math.round((currentAmt / line.total_amount_minor) * 100)
      : 0;
  const overallPct = (line.previous_progress_percent || 0) + currentPct;
  const cumulativeAmountMinor = (line.previous_amount_minor || 0) + currentAmt;

  return {
    ...line,
    current_progress_percent: currentPct,
    overall_progress_percent: overallPct,
    current_amount_minor: currentAmt,
    cumulative_amount_minor: cumulativeAmountMinor,
  };
}

/**
 * Creates a blank editable line for the schedule of values. Item numbers are assigned by
 * the caller as max(existing numeric item numbers) + 1 so locally added lines never
 * collide with baseline rows.
 */
export function newPaymentApplicationLine(
  itemNumber: string,
): PaymentApplicationLine {
  return {
    item_number: itemNumber,
    description: `New Scope Item #${itemNumber}`,
    quantity: 1,
    unit_of_measure: "NOS",
    unit_price_minor: 0,
    total_amount_minor: 0,
    previous_progress_percent: 0,
    current_progress_percent: 0,
    overall_progress_percent: 0,
    previous_amount_minor: 0,
    current_amount_minor: 0,
    cumulative_amount_minor: 0,
  };
}

/**
 * Increments reference code by finding numeric suffix after last '-', '/', or space.
 * If no numeric suffix is found, falls back to appending '-002'.
 */
export function incrementReference(ref: string): string {
  const trimmed = (ref || "").trim();
  const match = trimmed.match(/^(.*[-/\s])(\d+)$/);
  if (match && match[1] !== undefined && match[2] !== undefined) {
    const prefix = match[1];
    const numStr = match[2];
    const nextNum = parseInt(numStr, 10) + 1;
    const padded = String(nextNum).padStart(numStr.length, "0");
    return `${prefix}${padded}`;
  }
  return trimmed ? `${trimmed}-002` : "APP-002";
}

/**
 * Creates the next continuous application draft from a previously certified/invoiced application.
 * Rolls the previous cumulative progress and amounts into the new previous baseline,
 * zeroes current progress and amounts, and increments application number and reference.
 */
export function createNextApplicationDraft(
  previous: PaymentApplicationRecord,
  nextIssueDate?: string,
): NextApplicationDraft {
  const nextAppNum = (previous.application_number || 0) + 1;
  const nextRef = incrementReference(
    previous.reference || `APP-${String(nextAppNum).padStart(3, "0")}`,
  );
  const issueDate = nextIssueDate || new Date().toISOString().slice(0, 10);

  const lines: PaymentApplicationLine[] = (previous.lines || []).map((line) => ({
    ...line,
    previous_progress_percent: line.overall_progress_percent,
    previous_amount_minor: line.cumulative_amount_minor,
    current_progress_percent: 0,
    current_amount_minor: 0,
    overall_progress_percent: line.overall_progress_percent,
    cumulative_amount_minor: line.cumulative_amount_minor,
  }));

  return {
    application_number: nextAppNum,
    reference: nextRef,
    issue_date: issueDate,
    lines,
    client_name: previous.client_name,
    client_address: previous.client_address,
    attention: previous.attention,
    project_id: previous.project_id,
    project_name: previous.project_name,
    contract_id: previous.contract_id,
    currency: previous.currency,
    retention_percent: previous.retention_percent,
    tax_percent: previous.tax_percent,
    payment_terms: previous.payment_terms,
    bank_details: previous.bank_details,
    subject: previous.subject,
  };
}

export interface PaymentApplicationCustomField {
  label: string;
  value: string;
}

export type PaymentApplicationCustomColumnWidth =
  | "auto"
  | "narrow"
  | "medium"
  | "wide";

export interface PaymentApplicationCustomColumn {
  id: string;
  title: string;
  values: string[];
  width?: PaymentApplicationCustomColumnWidth;
}

export type PaymentApplicationColumnKey =
  | "sn"
  | "description"
  | "quantity"
  | "unit_price"
  | "total";

export type PaymentApplicationColumnLabels = Partial<
  Record<PaymentApplicationColumnKey, string>
>;

export interface PaymentApplicationWorkTable {
  title: string;
  count: number;
  custom_columns?: PaymentApplicationCustomColumn[];
  hide_total_in_pdf?: boolean;
  column_labels?: PaymentApplicationColumnLabels;
  auto_merge_columns?: string[];
}

function parseCustomColumns(raw: unknown): PaymentApplicationCustomColumn[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
    .map((item, idx) => {
      const width =
        item.width === "narrow" ||
        item.width === "medium" ||
        item.width === "wide" ||
        item.width === "auto"
          ? item.width
          : undefined;
      return {
        id: typeof item.id === "string" && item.id ? item.id : `col-${idx + 1}`,
        title: typeof item.title === "string" ? item.title : `Column ${idx + 1}`,
        values: Array.isArray(item.values)
          ? item.values.map((v) => (typeof v === "string" ? v : v == null ? "" : String(v)))
          : [],
        ...(width ? { width } : {}),
      };
    });
}

function parseColumnLabels(raw: unknown): PaymentApplicationColumnLabels {
  if (!raw || typeof raw !== "object") return {};
  const rec = raw as Record<string, unknown>;
  const out: PaymentApplicationColumnLabels = {};
  const keys: PaymentApplicationColumnKey[] = [
    "sn",
    "description",
    "quantity",
    "unit_price",
    "total",
  ];
  for (const key of keys) {
    if (typeof rec[key] === "string" && rec[key].trim()) {
      out[key] = rec[key].trim();
    }
  }
  return out;
}

function parseAutoMergeColumns(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((v): v is string => typeof v === "string" && v.trim().length > 0);
}

export function extractCustomFields(
  metaJson?: Record<string, unknown> | null,
): PaymentApplicationCustomField[] {
  const raw = metaJson?.custom_fields;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
    .map((item) => ({
      label: typeof item.label === "string" ? item.label : "",
      value: typeof item.value === "string" ? item.value : "",
    }));
}

export function extractWorkTables(
  lines: PaymentApplicationLine[],
  metaJson?: Record<string, unknown> | null,
): Array<{
  title: string;
  lines: PaymentApplicationLine[];
  customColumns: PaymentApplicationCustomColumn[];
  hideTotalInPdf: boolean;
  columnLabels: PaymentApplicationColumnLabels;
  autoMergeColumns: string[];
}> {
  const topCols = parseCustomColumns(metaJson?.custom_columns);
  const topHideTotal = Boolean(metaJson?.hide_table_totals_pdf);
  const topLabels = parseColumnLabels(metaJson?.column_labels);
  const topAutoMerge = parseAutoMergeColumns(metaJson?.auto_merge_columns);
  const raw = metaJson?.work_tables;
  if (!Array.isArray(raw) || raw.length === 0) {
    return [
      {
        title: "",
        lines,
        customColumns: topCols,
        hideTotalInPdf: topHideTotal,
        columnLabels: topLabels,
        autoMergeColumns: topAutoMerge,
      },
    ];
  }
  const tables: Array<{
    title: string;
    lines: PaymentApplicationLine[];
    customColumns: PaymentApplicationCustomColumn[];
    hideTotalInPdf: boolean;
    columnLabels: PaymentApplicationColumnLabels;
    autoMergeColumns: string[];
  }> = [];
  let offset = 0;
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const title = typeof rec.title === "string" ? rec.title : "";
    const count = Math.max(0, Math.floor(Number(rec.count) || 0));
    const slice = lines.slice(offset, offset + count);
    offset += count;
    const cols = parseCustomColumns(rec.custom_columns);
    tables.push({
      title,
      lines: slice,
      customColumns: cols,
      hideTotalInPdf: Boolean(rec.hide_total_in_pdf),
      columnLabels: parseColumnLabels(rec.column_labels),
      autoMergeColumns: parseAutoMergeColumns(rec.auto_merge_columns),
    });
  }
  if (tables.length === 0) {
    return [
      {
        title: "",
        lines,
        customColumns: topCols,
        hideTotalInPdf: topHideTotal,
        columnLabels: topLabels,
        autoMergeColumns: topAutoMerge,
      },
    ];
  }
  if (offset < lines.length) {
    const last = tables[tables.length - 1]!;
    last.lines = [...last.lines, ...lines.slice(offset)];
  }
  return tables;
}

