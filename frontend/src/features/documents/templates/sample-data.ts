import {
  computeBreakdown,
  decimalMoney,
  exponentForCurrency,
  lineTotalMinor,
  toMinor,
  type MoneyBreakdown,
} from "../../../domain/money";

/**
 * The ONE sample document the template editor shows: the PDF preview (`sample.ts`, `previewDraft`) builds its draft from
 * these values and the editor canvas (`canvas/atomic-blocks.tsx`) reads the same ones, so a design shows the same lines,
 * numbers and totals on the canvas and in the PDF. Pure data and money maths, no React and no PDF library, so the canvas
 * can import it.
 */

export const SAMPLE_REFERENCE = "SAMPLE-001";

/** Whole major units, so a sample total is exact in any currency exponent (JPY 0, AED 2, KWD 3). */
export const SAMPLE_LINES = [
  { description: "Sample item 1", quantity: 2, unitPrice: 1500 },
  { description: "Sample item 2", quantity: 1, unitPrice: 800 },
  { description: "Sample item 3", quantity: 4, unitPrice: 250 },
] as const;

export const SAMPLE_TAX_PERCENT = 5;
export const SAMPLE_RETENTION_PERCENT = 5;

/** The heading row that opens the sample table of a design whose table prints section banners. */
export const SAMPLE_BANNER = "A. First section";

/** The sample text of the document blocks a design can hold; a block prints it where the design has the block. */
export const SAMPLE_NOTE = "Sample note for the customer.";
export const SAMPLE_TERMS = "Payment due within 30 days of invoice date.";
/** `Label: value` lines, which is how bank text reaches the bank box (`bankRowsOf`). */
export const SAMPLE_BANK_TEXT =
  "Bank name: Sample Bank\nAccount number: 0000000000";

/** One sample line as the canvas table reads it: keys sn, item_number, description, uom, quantity, rate, amount (money in major units). */
export type SampleTableRow = Record<string, string | number>;

/** The sample lines as table rows, serials 1..n. */
export function sampleTableRows(): SampleTableRow[] {
  return SAMPLE_LINES.map((line, index) => ({
    sn: String(index + 1),
    item_number: String(index + 1),
    description: line.description,
    uom: "Nos",
    quantity: line.quantity,
    rate: line.unitPrice,
    amount: line.quantity * line.unitPrice,
  }));
}

/** The sample subtotal in minor units of a currency with `exponent` decimals. */
export function sampleSubtotalMinor(exponent: number): number {
  return SAMPLE_LINES.reduce(
    (sum, line) =>
      sum + lineTotalMinor("standard", line.quantity, line.unitPrice, exponent),
    0,
  );
}

/**
 * The sample document's totals, by the same code a real document uses (`computeBreakdown`): no discount, shipping,
 * adjustment or round off, the sample tax and the sample retention.
 */
export function sampleBreakdown(
  exponent: number,
  retentionPercent: number = SAMPLE_RETENTION_PERCENT,
): MoneyBreakdown {
  return computeBreakdown(sampleSubtotalMinor(exponent), exponent, {
    discountValue: 0,
    discountIsPercent: true,
    taxPercent: SAMPLE_TAX_PERCENT,
    shippingCharges: 0,
    adjustment: 0,
    roundOff: 0,
    retentionPercent,
  });
}

/** A table cell amount as the PDF prints one: a plain decimal, no grouping, the currency's own decimals. */
export function sampleCellMoney(amount: number, currency: string): string {
  const exponent = exponentForCurrency(currency);
  return decimalMoney(toMinor(amount, exponent), exponent);
}

/** Transient worker row shaped for `roster_table` (never persisted inside templates or sample thumbnails). */
export interface RosterWorkerData {
  name?: string;
  designation?: string;
  department?: string;
  document_id?: string;
  eid_expiry?: string;
  joining_date?: string;
  nationality?: string;
  company_code?: string;
  notes?: string;
}

/** Synthetic non-PII worker rows shown in Studio canvas & thumbnails when no live worker list is supplied. */
export const SAMPLE_ROSTER_WORKERS: readonly RosterWorkerData[] = [
  {
    name: "Sample Worker One",
    designation: "Electrical Technician",
    department: "MEP",
    document_id: "X0000000 / 000-0000-0000000-0",
    eid_expiry: "2027-06-30",
    joining_date: "2024-01-15",
    nationality: "Sample",
    company_code: "SAMPLE",
    notes: "Certified",
  },
  {
    name: "Sample Worker Two",
    designation: "Site Fitter",
    department: "Civil",
    document_id: "X0000001 / 000-0000-0000000-1",
    eid_expiry: "2027-09-15",
    joining_date: "2024-05-01",
    nationality: "Sample",
    company_code: "SAMPLE",
    notes: "HSE inducted",
  },
];
