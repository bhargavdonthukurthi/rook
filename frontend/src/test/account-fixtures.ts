import type { AccountEntry, AccountStatement } from "../api/accounts";

/**
 * Wire-format fixtures for the customer accounts tests (docs/retail-api-contract.md). The organization is KWD
 * (three decimals), so 10000 minor units is "10.000".
 */
const base = {
  client_id: 4,
  currency: "KWD",
  due_date: null,
  method: null,
  note: "",
  lines: [],
  related_entry_id: null,
  status: "active",
  void_reason: "",
  voided_at: null,
  created_at: "2026-09-01 08:00:00",
  created_by_user_id: 7,
  settled_minor: 0,
  remaining_minor: 0,
  settlement: null,
  overdue: false,
  settles: [],
};

export const paidSale = {
  ...base,
  id: 1,
  entry_type: "SALE",
  direction: "DEBIT",
  amount_minor: 10000,
  entry_date: "2026-09-01",
  due_date: "2026-09-15",
  reference_no: "S-000001",
  running_balance_minor: 10000,
  settled_minor: 10000,
  remaining_minor: 0,
  settlement: "settled",
  lines: [
    {
      description: "Rice 5kg",
      quantity: 2,
      unit_price_minor: 3000,
      amount_minor: 6000,
      item_id: 11,
      covered_minor: 6000,
      coverage: "covered",
    },
    {
      description: "Oil 1L",
      quantity: 1,
      unit_price_minor: 4000,
      amount_minor: 4000,
      item_id: null,
      covered_minor: 4000,
      coverage: "covered",
    },
  ],
};

export const payment = {
  ...base,
  id: 2,
  entry_type: "PAYMENT",
  direction: "CREDIT",
  amount_minor: 18000,
  entry_date: "2026-09-10",
  reference_no: "R-000001",
  method: "upi",
  running_balance_minor: -8000,
  settles: [
    {
      entry_id: 1,
      reference_no: "S-000001",
      entry_date: "2026-09-01",
      amount_minor: 10000,
    },
    {
      entry_id: 3,
      reference_no: "S-000002",
      entry_date: "2026-09-12",
      amount_minor: 8000,
    },
  ],
};

export const partlyPaidSale = {
  ...base,
  id: 3,
  entry_type: "SALE",
  direction: "DEBIT",
  amount_minor: 20000,
  entry_date: "2026-09-12",
  due_date: "2026-09-20",
  reference_no: "S-000002",
  running_balance_minor: 12000,
  settled_minor: 8000,
  remaining_minor: 12000,
  settlement: "partly_settled",
  overdue: true,
  lines: [
    {
      description: "Sugar",
      quantity: 1,
      unit_price_minor: 5000,
      amount_minor: 5000,
      item_id: null,
      covered_minor: 5000,
      coverage: "covered",
    },
    {
      description: "Flour",
      quantity: 1.5,
      unit_price_minor: 4666,
      amount_minor: 7000,
      item_id: null,
      covered_minor: 3000,
      coverage: "partial",
    },
    {
      description: "Tea",
      quantity: 2,
      unit_price_minor: 4000,
      amount_minor: 8000,
      item_id: null,
      covered_minor: 0,
      coverage: "open",
    },
  ],
};

export const openSale = {
  ...base,
  id: 4,
  entry_type: "SALE",
  direction: "DEBIT",
  amount_minor: 5000,
  entry_date: "2026-10-01",
  due_date: "2026-10-15",
  reference_no: "S-000003",
  running_balance_minor: 17000,
  settled_minor: 0,
  remaining_minor: 5000,
  settlement: "open",
  overdue: true,
};

export const voidedSale = {
  ...base,
  id: 5,
  entry_type: "SALE",
  direction: "DEBIT",
  amount_minor: 3000,
  entry_date: "2026-10-02",
  reference_no: "S-000004",
  status: "void",
  void_reason: "Wrong customer",
  voided_at: "2026-10-02 10:00:00",
  running_balance_minor: null,
};

export const cashSale = {
  ...base,
  id: 6,
  entry_type: "SALE",
  direction: "DEBIT",
  amount_minor: 2500,
  entry_date: "2026-10-03",
  reference_no: "S-000005",
  related_entry_id: 7,
  running_balance_minor: 19500,
  settled_minor: 2500,
  remaining_minor: 0,
  settlement: "settled",
};
export const cashSalePayment = {
  ...base,
  id: 7,
  entry_type: "PAYMENT",
  direction: "CREDIT",
  amount_minor: 2500,
  entry_date: "2026-10-03",
  reference_no: "R-000002",
  method: "cash",
  related_entry_id: 6,
  running_balance_minor: 17000,
  settles: [
    {
      entry_id: 6,
      reference_no: "S-000005",
      entry_date: "2026-10-03",
      amount_minor: 2500,
    },
  ],
};

export const statementEntries = [
  paidSale,
  payment,
  partlyPaidSale,
  openSale,
  voidedSale,
  cashSale,
  cashSalePayment,
] as unknown as AccountEntry[];

export const statementResponse = {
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
  closing_balance_minor: 17000,
  entries: statementEntries,
  summary: {
    total_sales_minor: 37500,
    total_received_minor: 20500,
    balance_due_minor: 17000,
    credit_balance_minor: 0,
    overdue_minor: 17000,
    oldest_overdue_days: 40,
    last_payment_date: "2026-10-03",
  },
} as unknown as AccountStatement;

export const listResponse = {
  data: [
    {
      client_id: 4,
      name: "Short Client",
      phone: "+965 5555 1234",
      balance_minor: 17000,
      overdue_minor: 12000,
      oldest_overdue_days: 40,
      last_payment_date: "2026-10-03",
      last_entry_date: "2026-10-03",
    },
    {
      client_id: 8,
      name: "Credit Customer",
      phone: "",
      balance_minor: -2000,
      overdue_minor: 0,
      oldest_overdue_days: null,
      last_payment_date: null,
      last_entry_date: "2026-08-01",
    },
  ],
  total: 2,
  limit: 20,
  offset: 0,
  summary: {
    total_owed_minor: 17000,
    customers_owing: 1,
    overdue_minor: 12000,
  },
};

export const accountModules = ["clients", "customer_accounts"];
