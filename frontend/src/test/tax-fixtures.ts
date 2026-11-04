import type { AccountEntry, AccountStatement } from "../api/accounts";
import { coreOrg } from "./core-fixtures";
import {
  cashSaleRow,
  salesSummary,
  type SalesServe,
} from "./sales-fixtures";

/**
 * Wire-format fixtures for the optional sales tax (docs/retail-api-contract.md, "Sales tax"): the shapes and the figures
 * are the contract's, taken from backend/tests/test_sale_tax.py. The organization is KWD (three decimals), so 1533 minor
 * units is "1.533". The sale is the backend's `mixed_lines`:
 *   1000 at the organization rate (18 %), 333 at 5 %, 3 at 0 %  ->  subtotal 1336, tax 197, total 1533 (tax on top)
 *   the same lines with prices that already contain the tax     ->  subtotal 1167, tax 169, total 1336
 */

/** Tax on, added on top of the prices, organization default 18 %, receipts say "GST". */
export const taxOrg = {
  ...coreOrg,
  business_type: "retail",
  tax_id: "29ABCDE1234F1Z5",
  account_sales_tax_enabled: true,
  account_sales_prices_include_tax: false,
  account_sales_tax_rate: 18,
  account_sales_tax_label: "GST",
  account_sales_default_tax_rate: 18,
};
/** Tax on, with the prices entered already containing it. */
export const taxOrgInclusive = {
  ...taxOrg,
  account_sales_prices_include_tax: true,
};
/** Tax switched off (the default), as the server answers for an organization that never enabled it. */
export const noTaxOrg = {
  ...coreOrg,
  business_type: "retail",
  tax_id: "29ABCDE1234F1Z5",
  account_sales_tax_enabled: false,
  account_sales_prices_include_tax: false,
  account_sales_tax_rate: null,
  account_sales_tax_label: "Tax",
  account_sales_default_tax_rate: null,
};
export const taxModules = [
  "dashboard",
  "clients",
  "customer_accounts",
  "sales",
];

export const taxReceipt = {
  enabled: true,
  label: "GST",
  registration_number: "29ABCDE1234F1Z5",
  prices_include_tax: false,
  default_rate: 18,
};

const base = {
  client_id: 4,
  currency: "KWD",
  due_date: "2026-09-15",
  method: null,
  note: "",
  related_entry_id: null,
  status: "active",
  void_reason: "",
  voided_at: null,
  created_at: "2026-09-01 08:00:00",
  created_by_user_id: 7,
  settles: [],
};

/** The exclusive mixed-rate sale of the backend test. */
export const exclusiveLines = [
  {
    description: "Rice",
    quantity: 2,
    unit_price_minor: 500,
    amount_minor: 1000,
    item_id: 11,
    covered_minor: 0,
    coverage: "open",
    tax_rate: 18,
    tax_minor: 180,
    total_minor: 1180,
  },
  {
    description: "B",
    quantity: 1,
    unit_price_minor: 333,
    amount_minor: 333,
    item_id: null,
    covered_minor: 0,
    coverage: "open",
    tax_rate: 5,
    tax_minor: 17,
    total_minor: 350,
  },
  {
    description: "C",
    quantity: 0.5,
    unit_price_minor: 5,
    amount_minor: 3,
    item_id: null,
    covered_minor: 0,
    coverage: "open",
    tax_rate: 0,
    tax_minor: 0,
    total_minor: 3,
  },
];
export const exclusiveBreakdown = [
  { rate: 0, taxable_minor: 3, tax_minor: 0 },
  { rate: 5, taxable_minor: 333, tax_minor: 17 },
  { rate: 18, taxable_minor: 1000, tax_minor: 180 },
];
export const taxedSale = {
  ...base,
  id: 21,
  entry_type: "SALE",
  direction: "DEBIT",
  amount_minor: 1533,
  entry_date: "2026-09-01",
  reference_no: "S-000021",
  running_balance_minor: 1533,
  settled_minor: 0,
  remaining_minor: 1533,
  settlement: "open",
  overdue: false,
  lines: exclusiveLines,
  tax_minor: 197,
  subtotal_minor: 1336,
  tax_rate: null,
  prices_include_tax: false,
  tax_breakdown: exclusiveBreakdown,
};
/** The same sale paid in full when it was recorded: a cash sale with its linked payment. */
export const taxedCashSale = {
  ...taxedSale,
  id: 22,
  reference_no: "S-000022",
  related_entry_id: 23,
  settled_minor: 1533,
  remaining_minor: 0,
  settlement: "settled",
  running_balance_minor: 1533,
  lines: exclusiveLines.map((line) => ({
    ...line,
    covered_minor: line.total_minor,
    coverage: "covered",
  })),
};
export const taxedCashPayment = {
  ...base,
  id: 23,
  entry_type: "PAYMENT",
  direction: "CREDIT",
  amount_minor: 1533,
  entry_date: "2026-09-01",
  reference_no: "R-000023",
  method: "cash",
  related_entry_id: 22,
  running_balance_minor: 0,
  settles: [
    {
      entry_id: 22,
      reference_no: "S-000022",
      entry_date: "2026-09-01",
      amount_minor: 1533,
    },
  ],
  lines: [],
};
/** A plain-total sale with 18 % on top: 1000 -> tax 180, total 1180. */
export const taxedTotalSale = {
  ...base,
  id: 24,
  entry_type: "SALE",
  direction: "DEBIT",
  amount_minor: 1180,
  entry_date: "2026-09-02",
  reference_no: "S-000024",
  running_balance_minor: 2713,
  settled_minor: 0,
  remaining_minor: 1180,
  settlement: "open",
  overdue: false,
  lines: [],
  tax_minor: 180,
  subtotal_minor: 1000,
  tax_rate: 18,
  prices_include_tax: false,
  tax_breakdown: [{ rate: 18, taxable_minor: 1000, tax_minor: 180 }],
};
/** The inclusive mixed-rate sale: the total does not grow. */
export const inclusiveSale = {
  ...taxedSale,
  id: 25,
  reference_no: "S-000025",
  amount_minor: 1336,
  remaining_minor: 1336,
  running_balance_minor: 1336,
  tax_minor: 169,
  subtotal_minor: 1167,
  prices_include_tax: true,
  tax_breakdown: [
    { rate: 0, taxable_minor: 3, tax_minor: 0 },
    { rate: 5, taxable_minor: 317, tax_minor: 16 },
    { rate: 18, taxable_minor: 847, tax_minor: 153 },
  ],
  lines: exclusiveLines.map((line, index) => ({
    ...line,
    tax_minor: [153, 16, 0][index],
    total_minor: line.amount_minor,
  })),
};

export const taxStatement = {
  client: {
    id: 4,
    name: "Legal Client",
    phone: "+965 5555 1234",
    email: "client@example.test",
  },
  currency: "KWD",
  from: null,
  to: null,
  opening_balance_minor: 0,
  closing_balance_minor: 2713,
  entries: [taxedSale, taxedTotalSale],
  summary: {
    total_sales_minor: 2713,
    total_received_minor: 0,
    balance_due_minor: 2713,
    credit_balance_minor: 0,
    overdue_minor: 0,
    oldest_overdue_days: null,
    last_payment_date: null,
    total_tax_minor: 377,
  },
  tax: taxReceipt,
} as unknown as AccountStatement;
/** A cash sale statement: the sale and the payment that settled it. */
export const taxCashStatement = {
  ...taxStatement,
  closing_balance_minor: 0,
  entries: [taxedCashSale, taxedCashPayment],
  summary: {
    ...taxStatement.summary,
    total_sales_minor: 1533,
    total_received_minor: 1533,
    balance_due_minor: 0,
    total_tax_minor: 197,
  },
} as unknown as AccountStatement;

export const taxedEntries = [taxedSale, taxedTotalSale] as unknown as AccountEntry[];

/** `GET /sales` row and `GET /sales/{id}` detail of the cash sale above. */
export const taxSaleRow = {
  ...cashSaleRow,
  id: 22,
  reference_no: "S-000022",
  amount_minor: 1533,
  settled_minor: 1533,
  remaining_minor: 0,
  line_count: 3,
  items_summary: "Rice, B +1 more",
  tax_minor: 197,
  subtotal_minor: 1336,
};
export const taxSaleDetail = {
  ...taxSaleRow,
  lines: exclusiveLines.map((line) => ({
    ...line,
    covered_minor: line.total_minor,
    coverage: "covered",
  })),
  settled_by: [
    {
      id: 23,
      reference_no: "R-000023",
      entry_date: "2026-10-30",
      method: "cash",
      amount_minor: 1533,
      payment_amount_minor: 1533,
      is_linked: true,
    },
  ],
  linked_payment: {
    id: 23,
    reference_no: "R-000023",
    entry_date: "2026-10-30",
    method: "cash",
    amount_minor: 1533,
    status: "active",
  },
  void: null,
  created_at: "2026-10-30 09:00:00",
  tax_rate: null,
  prices_include_tax: false,
  tax_breakdown: exclusiveBreakdown,
  tax: taxReceipt,
};

/** `GET /sales/summary` of a range with tax: the figures of the sale above, taxed at three rates. */
export const taxSummary = {
  ...salesSummary,
  tax_total_minor: 197,
  by_tax_rate: exclusiveBreakdown,
};
/** The summary of an organization that never enabled tax: the server still answers the two fields, empty. */
export const noTaxSummary = {
  ...salesSummary,
  tax_total_minor: 0,
  by_tax_rate: [],
};

export const serveTax: SalesServe = {
  summary: () => taxSummary,
  detail: (id) => (id === 22 ? taxSaleDetail : { detail: "Resource not found" }),
};
