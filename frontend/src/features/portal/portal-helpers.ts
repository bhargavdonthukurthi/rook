
import {
  computedAmountForRow,
  customTable,
  hasAutoAmount,
  isHeaderRow,
  subtotalMinor,
  visibleCustomTable,
  type CustomTable,
} from "../../domain/custom-table";
import {
  exponentForCurrency,
  formatMoney,
  toMinor,
} from "../../domain/money";
import { isRatesOnly, ratesOnlyTable } from "../../domain/quote-pricing";

import { discountedLineMinor } from "../../domain/document";

import { parseBankDetails, type BankDetailRow } from "../../design-system";

export type PortalLine = {
  id: string;
  description: string;
  quantity: number;
  unitPrice: number;
  unitPriceMinor: number;
  type: string;
  taxCategory?: string;
  taxRate?: number;
  discountPercent?: number;
  amountMinor: number;
};

export type PortalCustomTableRow = {
  id: string;
  cells: string[];
};

export type PortalCustomTable = {
  id: string;
  label?: string;
  headers: string[];
  rows: PortalCustomTableRow[];
  hideHeaders?: boolean;
  subtotalMinor: number | null;
};

export type ParsedPortalLines = {
  isCustomTable: boolean;
  standardLines: PortalLine[];
  customTables: PortalCustomTable[];
};

export type PortalDueUrgency = {
  label: string;
  tone: "danger" | "warning" | "success" | "neutral";
};

export type PortalTaxSlab = {
  label: string;
  rate: number;
  amountMinor: number;
};

export type PortalCustomField = {
  label: string;
  value: string;
};

export function strVal(
  obj: Record<string, unknown> | undefined,
  key: string,
  fallback = "",
): string {
  const v = obj?.[key];
  return typeof v === "string" ? v : fallback;
}

export function numVal(
  obj: Record<string, unknown> | undefined,
  key: string,
  fallback = 0,
): number {
  const v = obj?.[key];
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

export function parseJsonRecord(raw: unknown): Record<string, unknown> {
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

/** Saved customer-facing adjustment amounts; never recompute an issued document. */
export function portalPostTaxAdjustments(doc: Record<string, unknown>): { rows: { label: string; amountMinor: number }[]; invalid: boolean } {
  const value = parseJsonRecord(doc.meta_json).post_tax_adjustments;
  if (value == null) return { rows: [], invalid: false };
  if (!Array.isArray(value)) return { rows: [], invalid: true };
  const rows: { label: string; amountMinor: number }[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry) ||
        typeof entry.label !== "string" || !entry.label.trim() ||
        typeof entry.amount_minor !== "number" || !Number.isSafeInteger(entry.amount_minor)) {
      return { rows: [], invalid: true };
    }
    rows.push({ label: entry.label, amountMinor: entry.amount_minor });
  }
  return { rows, invalid: false };
}

export function safeBrandColor(raw: string): string | undefined {
  const trimmed = raw.trim();
  return /^#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?$/.test(trimmed)
    ? trimmed
    : undefined;
}

function parseColumnIndex(
  rawTable: Record<string, unknown>,
  camelKey: string,
  snakeKey: string,
  headersLength: number,
): number | null {
  const raw =
    camelKey in rawTable
      ? rawTable[camelKey]
      : snakeKey in rawTable
        ? rawTable[snakeKey]
        : null;
  if (
    typeof raw !== "number" ||
    !Number.isInteger(raw) ||
    raw < 0 ||
    raw >= headersLength
  ) {
    return null;
  }
  return raw;
}

function parseHiddenColumns(
  rawTable: Record<string, unknown>,
): number[] | undefined {
  const raw = rawTable.hiddenColumns ?? rawTable.hidden_columns;
  if (!Array.isArray(raw)) return undefined;
  const cols = raw.filter(
    (col): col is number =>
      typeof col === "number" && Number.isInteger(col) && col >= 0,
  );
  return cols.length > 0 ? cols : undefined;
}

function normalizeCustomTable(
  rawTable: Record<string, unknown>,
  index: number,
  options: { currency: string; ratesOnly: boolean; docShowSubtotal: boolean },
): PortalCustomTable | null {
  const headers = Array.isArray(rawTable.headers)
    ? rawTable.headers.map((h) => String(h ?? ""))
    : [];
  const rawRows = Array.isArray(rawTable.rows) ? rawTable.rows : [];
  if (headers.length === 0 && rawRows.length === 0) return null;

  const baseRows = rawRows.map((row) =>
    Array.isArray(row) ? row.map((cell) => String(cell ?? "")) : [],
  );
  const amountColumnIndex = parseColumnIndex(
    rawTable,
    "amountColumnIndex",
    "amount_column_index",
    headers.length,
  );
  const quantityColumnIndex = parseColumnIndex(
    rawTable,
    "quantityColumnIndex",
    "quantity_column_index",
    headers.length,
  );
  const rateColumnIndex = parseColumnIndex(
    rawTable,
    "rateColumnIndex",
    "rate_column_index",
    headers.length,
  );
  const hiddenColumns = parseHiddenColumns(rawTable);

  const tableShowSubtotal =
    rawTable.showSubtotal !== false && rawTable.show_subtotal !== false;
  const normalized: CustomTable = customTable({
    headers,
    rows: baseRows,
    amountColumnIndex,
    quantityColumnIndex,
    rateColumnIndex,
    hiddenColumns,
    label: typeof rawTable.label === "string" ? rawTable.label : null,
    hideHeaders: rawTable.hideHeaders === true,
    showSubtotal: tableShowSubtotal,
  });

  const visible = visibleCustomTable(normalized);
  const projected = options.ratesOnly ? ratesOnlyTable(visible) : visible;
  if (projected.headers.length === 0 && projected.rows.length === 0) {
    return null;
  }

  const exp = exponentForCurrency(options.currency);
  const amountIdx = projected.amountColumnIndex;
  const qtyIdx = projected.quantityColumnIndex;
  const rateIdx = projected.rateColumnIndex;
  const autoAmount =
    hasAutoAmount(projected) &&
    amountIdx !== null &&
    amountIdx >= 0 &&
    amountIdx < projected.headers.length;

  const rows: PortalCustomTableRow[] = projected.rows.map((row, rowIdx) => {
    const cells = [...row];
    if (autoAmount && !isHeaderRow(projected, rowIdx)) {
      const existing = (cells[amountIdx] ?? "").trim();
      if (existing !== "<<" && existing !== "^^") {
        const qtyRaw = qtyIdx !== null ? (cells[qtyIdx] ?? "").trim() : "";
        const rateRaw = rateIdx !== null ? (cells[rateIdx] ?? "").trim() : "";
        if (qtyRaw !== "" || rateRaw !== "") {
          const minor = toMinor(computedAmountForRow(projected, rowIdx), exp);
          cells[amountIdx] = formatMoney(minor, options.currency);
        }
      }
    }
    return {
      id: `custom-${index}-row-${rowIdx}`,
      cells,
    };
  });

  const hasValidAmountCol =
    amountIdx !== null &&
    amountIdx >= 0 &&
    amountIdx < projected.headers.length;
  const showTableSubtotal =
    !options.ratesOnly &&
    options.docShowSubtotal &&
    projected.showSubtotal &&
    hasValidAmountCol;

  return {
    id: `custom-table-${index}`,
    label: projected.label ?? undefined,
    headers: projected.headers,
    rows,
    hideHeaders: projected.hideHeaders,
    subtotalMinor: showTableSubtotal ? subtotalMinor(projected, exp) : null,
  };
}

export function parsePortalLineTables(
  doc: Record<string, unknown>,
  currency: string,
): ParsedPortalLines {
  const raw = doc.items_json;
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = [];
    }
  }

  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const tableObj = parsed as Record<string, unknown>;
    if (tableObj.isCustomTable === true || Array.isArray(tableObj.rows)) {
      const docKind = strVal(doc, "kind", "invoice");
      const meta = parseJsonRecord(doc.meta_json);
      const docShowSubtotal = meta.show_subtotal !== false;
      const tableOptions = {
        currency,
        ratesOnly: isRatesOnly(docKind, meta),
        docShowSubtotal,
      };
      const customTables: PortalCustomTable[] = [];
      const mainTable = normalizeCustomTable(tableObj, 0, tableOptions);
      if (mainTable) customTables.push(mainTable);
      const extraTables =
        tableObj.additionalTables ?? tableObj.additional_tables;
      if (Array.isArray(extraTables)) {
        extraTables.forEach((extra, idx) => {
          if (extra && typeof extra === "object" && !Array.isArray(extra)) {
            const parsedExtra = normalizeCustomTable(
              extra as Record<string, unknown>,
              idx + 1,
              tableOptions,
            );
            if (parsedExtra) customTables.push(parsedExtra);
          }
        });
      }
      return {
        isCustomTable: true,
        standardLines: [],
        customTables,
      };
    }
  }

  if (!Array.isArray(parsed)) {
    return { isCustomTable: false, standardLines: [], customTables: [] };
  }

  const exp = exponentForCurrency(currency);
  const scale = 10 ** exp;
  const standardLines = parsed.map((row, idx) => {
    const obj = (row ?? {}) as Record<string, unknown>;
    const desc = String(obj.description ?? obj.desc ?? "");
    const qty = Number(obj.quantity ?? obj.qty ?? 1) || 0;
    const rate = Number(obj.unitPrice ?? obj.unit_price ?? obj.rate ?? 0) || 0;
    const type = String(obj.type ?? "standard");
    const category = obj.taxCategory ?? obj.tax_category;
    const cat = typeof category === "string" ? category : undefined;
    const rawTaxRate = obj.taxRate ?? obj.tax_rate;
    const parsedTaxRate = rawTaxRate == null || rawTaxRate === "" ? undefined : Number(rawTaxRate);
    const taxRate = parsedTaxRate !== undefined && Number.isFinite(parsedTaxRate) && parsedTaxRate >= 0 && parsedTaxRate <= 100 ? parsedTaxRate : undefined;
    const rawDiscount = Number(obj.discountPercent ?? obj.discount_percent ?? 0);
    const discountPercent = Number.isFinite(rawDiscount) && rawDiscount >= 0 && rawDiscount <= 100 ? rawDiscount : 0;
    const amountMinor = discountedLineMinor({ type: type === "flatFee" || type === "descriptionOnly" ? type : "standard", quantity: qty, unitPrice: rate, discountPercent }, exp);
    return {
      id: `${idx}-${desc}`,
      description: desc,
      quantity: qty,
      unitPrice: rate,
      unitPriceMinor: Math.round(rate * scale),
      type,
      taxCategory: cat,
      taxRate,
      discountPercent,
      amountMinor,
    };
  });

  return { isCustomTable: false, standardLines, customTables: [] };
}

export function extractTaxSlabs(doc: Record<string, unknown>): PortalTaxSlab[] {
  const raw = doc.tax_summary_json;
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
  }
  const entries = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as Record<string, unknown>).categories)
      ? (parsed as { categories: unknown[] }).categories
      : [];
  const slabs: PortalTaxSlab[] = [];
  for (const item of entries) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const rate = Number(rec.rate ?? rec.tax_percent ?? 0);
    const amountMinor = Number(rec.tax_minor ?? rec.amount_minor ?? rec.tax_amount_minor ?? 0);
    const category = typeof rec.category === "string" ? rec.category : "standard";
    const label = typeof rec.label === "string" && rec.label.trim()
      ? rec.label.trim()
      : category === "standard" ? `Tax (${rate}%)` : formatVatCategory(category);
    if (Number.isSafeInteger(amountMinor) && amountMinor !== 0) {
      slabs.push({ label, rate: Number.isFinite(rate) ? rate : 0, amountMinor });
    }
  }
  // Never show an incomplete breakdown as if it explained the saved total tax.
  const savedTax = Number(doc.tax_amount_minor);
  return Number.isSafeInteger(savedTax) && slabs.reduce((sum, slab) => sum + slab.amountMinor, 0) === savedTax ? slabs : [];
}

export function extractDocumentMetadata(doc: Record<string, unknown>): {
  project: string;
  poNumber: string;
  hiddenColumns: Set<string>;
  customFields: PortalCustomField[];
} {
  const meta = parseJsonRecord(doc.meta_json);
  const hiddenRaw = meta.hidden_columns;
  const hiddenColumns = new Set(
    Array.isArray(hiddenRaw)
      ? hiddenRaw.filter((col): col is string => typeof col === "string")
      : [],
  );
  const customFieldsRaw = meta.custom_fields;
  const customFields: PortalCustomField[] = [];
  if (Array.isArray(customFieldsRaw)) {
    for (const item of customFieldsRaw) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const label = typeof rec.label === "string" ? rec.label.trim() : "";
      const value = typeof rec.value === "string" ? rec.value.trim() : "";
      if (label && value) customFields.push({ label, value });
    }
  } else if (customFieldsRaw && typeof customFieldsRaw === "object") {
    for (const [k, v] of Object.entries(customFieldsRaw)) {
      const value = typeof v === "string" ? v.trim() : String(v ?? "").trim();
      if (k.trim() && value) customFields.push({ label: k.trim(), value });
    }
  }
  return {
    project: strVal(doc, "project"),
    poNumber:
      typeof meta.po_number === "string"
        ? meta.po_number
        : typeof meta.poNumber === "string"
          ? meta.poNumber
          : "",
    hiddenColumns,
    customFields,
  };
}

export function formatDueUrgency(
  dueDate: string,
  status: string,
  kind: string,
  balanceDueMinor: number,
  nowDate: Date = new Date(),
): PortalDueUrgency | null {
  if (kind === "invoice" && (status === "paid" || balanceDueMinor <= 0)) {
    return { label: "Paid in full", tone: "success" };
  }
  if (kind === "quote") {
    if (status === "approved" || status === "accepted") {
      return { label: "Accepted", tone: "success" };
    }
    if (status === "rejected" || status === "declined") {
      return { label: "Declined", tone: "danger" };
    }
  }
  if (!dueDate) return null;
  const dueMs = Date.parse(`${dueDate.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(dueMs)) return null;
  const todayIso = nowDate.toISOString().slice(0, 10);
  const todayMs = Date.parse(`${todayIso}T00:00:00Z`);
  const diffDays = Math.round((dueMs - todayMs) / 86_400_000);
  if (diffDays < 0) {
    const overdue = Math.abs(diffDays);
    return {
      label:
        kind === "quote"
          ? `Expired ${overdue} ${overdue === 1 ? "day" : "days"} ago`
          : `Overdue by ${overdue} ${overdue === 1 ? "day" : "days"}`,
      tone: "danger",
    };
  }
  if (diffDays === 0) {
    return {
      label: kind === "quote" ? "Expires today" : "Due today",
      tone: "warning",
    };
  }
  if (diffDays <= 7) {
    return {
      label:
        kind === "quote"
          ? `Valid for ${diffDays} more ${diffDays === 1 ? "day" : "days"}`
          : `Due in ${diffDays} ${diffDays === 1 ? "day" : "days"}`,
      tone: "warning",
    };
  }
  return {
    label:
      kind === "quote"
        ? `Valid for ${diffDays} days`
        : `Due in ${diffDays} days`,
    tone: "neutral",
  };
}

export function formatVatCategory(cat?: string): string {
  switch (cat) {
    case "zero_rated":
      return "Zero-rated (0%)";
    case "exempt":
      return "Exempt";
    case "reverse_charge":
      return "Reverse charge";
    default:
      return "Standard";
  }
}

export function normalizePortalBankRows(raw: string): BankDetailRow[] {
  return parseBankDetails(raw);
}

export function isBankCopyable(label: string, value: string): boolean {
  const text = `${label} ${value}`.toLowerCase();
  if (/\b(?:iban|swift|bic|ifsc|account|a\/c|routing|sort|vpa|upi)\b/.test(text)) {
    return true;
  }
  return /\d{6,}/.test(value.replace(/\s+/g, ""));
}

export function mapDocumentStatusForBadge(
  status: string,
): "draft" | "open" | "approved" | "paid" | "partially_paid" | "overdue" | "rejected" | "void" {
  switch (status) {
    case "open":
    case "approved":
    case "paid":
    case "partially_paid":
    case "overdue":
    case "rejected":
    case "void":
      return status;
    default:
      return "draft";
  }
}
