// Test-only HTTP fixtures for looking at the retail screens in a real browser. Never imported by production.
//
// One retail organization (id 21, INR) with the dashboard, clients, invoices, payments, team, price book, customer
// accounts, sales, inventory and goods ledger modules. Everything is read from memory; POSTs answer with fixtures and nothing
// is persisted, so a reload shows the original data again.
//
//   node e2e/retail-server.mjs                                   # listens on http://127.0.0.1:4192
//   VITE_API_BASE_URL=http://127.0.0.1:4192 npx pnpm@12.14.0 exec vite build --outDir <dir>
//   npx pnpm@12.14.0 exec vite preview --outDir <dir> --port 4179 # then open http://127.0.0.1:4179 and sign in as owner / password
//
// The browser specs (e2e/retail-*.spec.ts, `playwright test --config playwright.retail.config.ts`) start this server and the
// build above themselves. Creating an item, tracking stock, recording a sale or payment and editing price list prices are
// kept in memory while the server runs; POST /testing/retail-reset (the specs call it before each test) restores the data.
//
// RETAIL_TAX=1 switches on the optional sales tax (docs/retail-api-contract.md, "Sales tax") for this organization: GST,
// exclusive prices, default rate 18 % (the one default tax rate), registration number on the organization. The sales
// register, its summary, the customer statements and the Record sale response then carry the contract's tax fields, and
// PUT /organizations/21 keeps the four tax settings in memory so Settings > Taxes & VAT can be exercised. Without it
// the organization has no tax setting at all (an older server), exactly as before.
//
// RETAIL_CREDIT_POLICY=off|warn|block switches on customer credit terms and bill number prefixes (docs/retail-api-contract.md,
// "Credit terms and limits", "Bill numbers"): the organization carries the policy and the three prefixes (kept in memory by
// PUT /organizations/21), Ravi Kumar (customer 1, owes 412.97) has a 500.00 limit and Mohammed Imran Khan (customer 4, owes
// 150.00, 30 credit days) a 100.00 limit that he is already over. Customer rows and statements then carry the credit fields,
// GET .../credit-check and PUT .../credit-terms work, and Record sale answers like the server: `block` refuses a sale over
// the limit with 409 unless the signed-in role is owner / admin and `override_credit_limit` is sent, `warn` adds
// `credit_warning`. Without the variable none of this exists (an older server), exactly as before.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { Buffer } from "node:buffer";
const { URL, structuredClone } = globalThis;

const PORT = Number(globalThis.process?.env?.RETAIL_SERVER_PORT ?? 4192);
const TAX = globalThis.process?.env?.RETAIL_TAX === "1";
const CREDIT_POLICY = ["off", "warn", "block"].includes(globalThis.process?.env?.RETAIL_CREDIT_POLICY ?? "")
  ? globalThis.process.env.RETAIL_CREDIT_POLICY
  : "";
const CREDIT_OVER = "This sale would take the customer over their credit limit";
const wire = (name) =>
  JSON.parse(
    readFileSync(
      new URL(`../src/test/retail-wire/${name}.json`, import.meta.url),
      "utf8",
    ),
  );

const identity = {
  user: {
    id: 7,
    username: "owner",
    display_name: "Counter Owner",
    email: null,
    is_super_admin: 0,
  },
  organizations: [
    {
      id: 21,
      name: "Corner Mart",
      slug: "corner-mart",
      // RETAIL_ROLE=cashier signs the fixture user in as that role (default owner).
      role: globalThis.process?.env?.RETAIL_ROLE ?? "owner",
    },
  ],
};
const tokens = {
  access_token: "browser-owner",
  session_id: "browser-session",
  token_type: "bearer",
  expires_in: 900,
};
const organization = {
  id: 21,
  name: "Corner Mart",
  slug: "corner-mart",
  currency: "INR",
  business_type: "retail",
  plan_id: "trial",
  // IANA zone of the shop (docs/retail-api-contract.md, "Timezone"); PUT /organizations/21 keeps a changed one in memory.
  timezone: "UTC",
  default_due_days: 15,
  fiscal_year_start_month: 4,
  brand_color: "12467F",
  meta_json: {},
  ...(CREDIT_POLICY
    ? {
        credit_limit_policy: CREDIT_POLICY,
        account_sale_prefix: "S-",
        account_receipt_prefix: "R-",
        account_return_prefix: "RT-",
      }
    : {}),
  ...(TAX
    ? {
        tax_id: "29ABCDE1234F1Z5",
        account_sales_tax_enabled: true,
        account_sales_prices_include_tax: false,
        account_sales_tax_rate: null,
        account_sales_tax_label: "GST",
        account_sales_default_tax_rate: 18,
      }
    : {}),
};
// ---- sales tax arithmetic (the contract's rules, integer minor units; see backend/app/sale_tax.py) ----------------------
const taxRates = [{ id: 1, name: "GST 18%", percent: 18, is_default: true }];
const half = (value) => Math.floor(value + 0.5 + 1e-9);
const rateMilli = (percent) => half(percent * 1000);
function taxOf(amount, percent, inclusive) {
  const milli = rateMilli(percent);
  if (milli <= 0 || amount <= 0) return 0;
  if (!inclusive) return Math.floor((amount * milli + 50000) / 100000);
  return amount - Math.floor((2 * amount * 100000 + (100000 + milli)) / (2 * (100000 + milli)));
}
/** The per-rate breakdown of taxed lines (`{ amount_minor, tax_rate, tax_minor }`), ascending by rate. */
function breakdownOf(lines, inclusive) {
  const rows = new Map();
  for (const line of lines) {
    const row = rows.get(line.tax_rate) ?? { rate: line.tax_rate, taxable_minor: 0, tax_minor: 0 };
    row.taxable_minor += inclusive ? line.amount_minor - line.tax_minor : line.amount_minor;
    row.tax_minor += line.tax_minor;
    rows.set(line.tax_rate, row);
  }
  return [...rows.values()].sort((a, b) => a.rate - b.rate);
}
/** Tax fields for lines priced without it: each line takes its own rate, else its item's, else the default. */
function taxLines(lines, inclusive, explicit = []) {
  return lines.map((line, index) => {
    const item = items.find((i) => i.id === line.item_id);
    const rate = explicit[index] ?? item?.tax_rate ?? 18;
    const tax = taxOf(line.amount_minor, rate, inclusive);
    return {
      ...line,
      tax_rate: rate,
      tax_minor: tax,
      total_minor: inclusive ? line.amount_minor : line.amount_minor + tax,
    };
  });
}
const modules = [
  "dashboard",
  "clients",
  "invoices",
  "payments",
  "team",
  "price_book",
  "customer_accounts",
  "sales",
  "inventory",
  "goods_ledger",
];

// ---- clients (customers), including long names -------------------------------------------------------------------
const names = [
  ["Ravi Kumar", "+919800000001", 41297, 22400, 29],
  ["Lakshmi Narayanan Textiles and General Merchants Private Limited", "+919800000002", 1824500, 912000, 61],
  ["Anita Sharma", "+919800000003", 0, 0, null],
  ["Mohammed Imran Khan", "+919800000004", 15000, 0, null],
  ["Sri Venkateswara Provision Stores, Gandhi Road Branch", "+919800000005", 366050, 120000, 12],
  ["Priya", "+919800000006", 8900, 0, null],
  ["Deepak Singh", "+919800000007", 220000, 220000, 44],
  ["Fatima Begum", "+919800000008", 0, 0, null],
  ["Harish & Sons Wholesale Traders", "+919800000009", 540025, 0, null],
  ["Kavitha Subramaniam", "+919800000010", 12750, 12750, 8],
  ["Joseph Thomas", "+919800000011", 99900, 0, null],
  ["Gurpreet Singh Bhatia", "+919800000012", 0, 0, null],
];
const clients = names.map(([name, phone], index) => ({
  id: index + 1,
  name,
  contact_name: "",
  email: `customer${index + 1}@example.test`,
  phone,
  address: "",
  industry: "",
  website: "",
  notes: "",
  status: "Active",
  meta_json: index === 3 ? { credit_days: 30 } : {},
  created_at: "2026-03-01T00:00:00Z",
  updated_at: "2026-03-01T00:00:00Z",
}));
const walkIn = {
  ...clients[0],
  id: 99,
  name: "Walk-in customer",
  email: "",
  phone: "",
  meta_json: { walk_in: true },
};
clients.push(walkIn);

// ---- items (price book) -------------------------------------------------------------------------------------------
const itemRows = [
  ["Basmati rice 5 kg", "RICE-5", "bag", "Groceries", 130000, true, 65000],
  ["Sona masoori rice 25 kg", "RICE-25", "bag", "Groceries", 118000, true, 12000],
  ["Toor dal 1 kg", "DAL-T1", "kg", "Groceries", 16500, true, 48000],
  ["Moong dal 500 g", "DAL-M5", "pack", "Groceries", 8900, true, 30000],
  ["Sunflower oil 1 L pouch", "OIL-S1", "pouch", "Groceries", 14500, true, 0],
  ["Groundnut oil 5 L can", "OIL-G5", "can", "Groceries", 78000, true, 4000],
  ["Sugar, loose", "SUG-L", "kg", "Groceries", 4400, true, 120500],
  ["Iodised salt 1 kg", "SALT-1", "pack", "Groceries", 2200, true, 80000],
  ["Tea powder 250 g", "TEA-250", "pack", "Beverages", 12500, true, 24000],
  ["Filter coffee 500 g", "COF-500", "pack", "Beverages", 32000, true, 9000],
  ["Mineral water 1 L", "WAT-1", "bottle", "Beverages", 2000, true, 240000],
  ["Orange juice 1 L carton", "JUI-O1", "carton", "Beverages", 11000, true, 18000],
  ["Biscuits, family pack", "BIS-F", "pack", "Snacks", 3000, true, 60000],
  ["Potato chips 90 g", "CHP-90", "pack", "Snacks", 2000, true, 100000],
  ["Roasted peanuts 200 g", "NUT-R2", "pack", "Snacks", 4500, true, 22000],
  ["Laundry detergent 2 kg", "DET-2", "pack", "Household", 38000, true, 14000],
  ["Dish wash liquid 750 ml", "DSH-75", "bottle", "Household", 15500, true, 21000],
  ["Floor cleaner 1 L", "FLR-1", "bottle", "Household", 20500, true, 5000],
  ["Toilet roll, 4 pack", "TIS-4", "pack", "Household", 18000, true, 17000],
  ["Bath soap", "SOP-B", "each", "Personal care", 4500, true, 90000],
  ["Toothpaste 150 g", "TPT-150", "each", "Personal care", 9500, true, 40000],
  ["Shampoo sachet", "SHM-S", "each", "Personal care", 200, false, null],
  ["Carry bag, large", "BAG-L", "each", "Other", 500, false, null],
  ["Home delivery", "SVC-DEL", "each", "Other", 4000, false, null],
  ["Gift wrapping", "SVC-GFT", "each", "Other", 3000, false, null],
];
const items = itemRows.map(([name, sku, unit, category, price, track, stock], index) => ({
  id: index + 1,
  name,
  sku,
  barcode: `8901234${String(100000 + index * 37).padStart(6, "0")}`,
  unit,
  category,
  price_minor: price,
  cost_price_minor: Math.round(price * 0.78),
  tax_rate: category === "Groceries" ? 5 : 12,
  track_stock: track,
  reorder_level_milli: track ? 5000 : null,
  archived_at: null,
  stock_on_hand_milli: stock,
  meta_json: {},
  created_at: "2026-03-01T00:00:00Z",
  updated_at: "2026-03-01T00:00:00Z",
}));

// ---- customer accounts --------------------------------------------------------------------------------------------
const accountRows = names.map(([name, phone, balance, overdue, days], index) => ({
  client_id: index + 1,
  name,
  phone,
  balance_minor: balance,
  overdue_minor: overdue,
  oldest_overdue_days: days,
  last_payment_date: balance === 0 ? null : "2026-10-12",
  last_entry_date: "2026-10-28",
}));
function accountList(query) {
  const q = (query.get("q") ?? "").toLowerCase();
  let rows = accountRows.filter((row) => !q || row.name.toLowerCase().includes(q));
  if (query.get("only_owing") === "true") rows = rows.filter((row) => row.balance_minor > 0);
  if (query.get("overdue") === "true") rows = rows.filter((row) => row.overdue_minor > 0);
  if (query.get("over_limit") === "true") rows = rows.filter((row) => creditFields(row.client_id).over_limit === true);
  const limit = Number(query.get("limit") ?? 50);
  const offset = Number(query.get("offset") ?? 0);
  return {
    data: rows.slice(offset, offset + limit).map((row) => ({ ...row, ...creditFields(row.client_id) })),
    total: rows.length,
    limit,
    offset,
    summary: {
      total_owed_minor: accountRows.reduce((sum, row) => sum + row.balance_minor, 0),
      customers_owing: accountRows.filter((row) => row.balance_minor > 0).length,
      overdue_minor: accountRows.reduce((sum, row) => sum + row.overdue_minor, 0),
      // Present once some customer has a limit.
      ...(creditTerms.size > 0
        ? { customers_over_limit: accountRows.filter((row) => creditFields(row.client_id).over_limit === true).length }
        : {}),
    },
  };
}
// ---- credit terms (RETAIL_CREDIT_POLICY) ---------------------------------------------------------------------------
const creditTerms = new Map();
function seedCreditTerms() {
  creditTerms.clear();
  if (!CREDIT_POLICY) return;
  creditTerms.set(1, { credit_days: null, credit_limit_minor: 50000 });
  creditTerms.set(4, { credit_days: 30, credit_limit_minor: 10000 });
}
seedCreditTerms();
const balanceOf = (clientId) => accountRows.find((row) => row.client_id === clientId)?.balance_minor ?? 0;
/** The terms object the server returns from PUT credit-terms: always every key. */
function creditView(clientId) {
  const terms = creditTerms.get(clientId) ?? { credit_days: null, credit_limit_minor: null };
  const balance = balanceOf(clientId);
  const limit = terms.credit_limit_minor;
  return {
    client_id: clientId,
    credit_days: terms.credit_days,
    credit_limit_minor: limit,
    credit_used_minor: Math.max(0, balance),
    credit_available_minor: limit === null ? null : Math.max(0, limit - balance),
    over_limit: limit !== null && balance > limit,
  };
}
/** The additive keys of a customer row / statement client: nothing for a customer with no terms set. */
function creditFields(clientId) {
  const terms = creditTerms.get(clientId);
  if (!terms || (terms.credit_days === null && terms.credit_limit_minor === null)) return {};
  const fields = { ...creditView(clientId) };
  delete fields.client_id;
  return fields;
}
function creditCheck(clientId, amount) {
  const limit = creditTerms.get(clientId)?.credit_limit_minor ?? null;
  const balance = balanceOf(clientId);
  const over = limit === null ? 0 : Math.max(0, balance + amount - limit);
  return {
    limit_minor: limit,
    balance_minor: balance,
    balance_after_minor: balance + amount,
    over_by_minor: over,
    policy: organization.credit_limit_policy,
    allowed: !(organization.credit_limit_policy === "block" && over > 0),
  };
}
/** Record sale under the policy: { blocked } when refused, { warning } under warn, else null. */
function creditGate(clientId, data) {
  if (!CREDIT_POLICY || organization.credit_limit_policy === "off") return null;
  const lines = Array.isArray(data.lines) ? data.lines.reduce((sum, l) => sum + Math.round(l.quantity * l.unit_price_minor), 0) : 0;
  const onCredit = (data.amount_minor ?? lines) - (data.paid_now_minor ?? 0);
  const check = creditCheck(clientId, onCredit);
  if (check.limit_minor === null || onCredit <= 0 || check.over_by_minor <= 0) return null;
  if (organization.credit_limit_policy === "warn")
    return { warning: { limit_minor: check.limit_minor, balance_after_minor: check.balance_after_minor, over_by_minor: check.over_by_minor } };
  const role = identity.organizations[0].role;
  if (data.override_credit_limit === true && (role === "owner" || role === "admin")) return null;
  return { blocked: true };
}
function statement(clientId) {
  const base = wire("accounts-statement-all");
  const row = accountRows.find((r) => r.client_id === clientId);
  const client = clients.find((c) => c.id === clientId);
  const entries = base.entries.map((entry) => ({ ...entry, client_id: clientId }));
  const result = {
    ...base,
    client: {
      id: clientId,
      name: client?.name ?? "Customer",
      phone: client?.phone ?? "",
      email: client?.email ?? "",
      ...creditFields(clientId),
    },
    entries,
    summary: {
      ...base.summary,
      balance_due_minor: row?.balance_minor ?? base.summary.balance_due_minor,
      overdue_minor: row?.overdue_minor ?? base.summary.overdue_minor,
    },
  };
  return TAX ? withStatementTax(result) : result;
}
/**
 * The wire statement has sales and returns whose lines add up to their amount. With tax on they are shown as entries
 * recorded with prices that include the tax (the total does not change), with the contract's tax fields; the statement
 * gains its `tax` receipt block and `summary.total_tax_minor` (tax of the sales minus tax of the returns made from lines).
 */
function withStatementTax(statement) {
  let total = 0;
  const entries = statement.entries.map((entry) => {
    const lined = ["SALE", "RETURN"].includes(entry.entry_type) && entry.lines.length > 0;
    if (!lined || entry.lines.reduce((sum, l) => sum + l.amount_minor, 0) !== entry.amount_minor) return entry;
    // taxLines keeps every line field (coverage included) and adds tax_rate, tax_minor and total_minor.
    const lines = taxLines(entry.lines, true);
    const tax = lines.reduce((sum, l) => sum + l.tax_minor, 0);
    if (entry.status !== "void") total += entry.entry_type === "SALE" ? tax : -tax;
    return {
      ...entry,
      lines,
      tax_minor: tax,
      subtotal_minor: entry.amount_minor - tax,
      tax_rate: null,
      prices_include_tax: true,
      tax_breakdown: breakdownOf(lines, true),
    };
  });
  return {
    ...statement,
    entries,
    summary: { ...statement.summary, total_tax_minor: total },
    tax: receiptTax(),
  };
}
function overview() {
  const today = new Date();
  const day = (offset) => {
    const d = new Date(today);
    d.setDate(d.getDate() - offset);
    return d.toISOString().slice(0, 10);
  };
  const trend = Array.from({ length: 30 }, (_, index) => {
    const wave = 40000 + ((index * 7919) % 55000);
    return {
      date: day(29 - index),
      sales_minor: wave,
      received_minor: Math.round(wave * (0.55 + ((index * 13) % 30) / 100)),
    };
  });
  const sum = (key) => trend.reduce((total, point) => total + point[key], 0);
  return {
    currency: "INR",
    as_of: day(0),
    totals: {
      owed_minor: accountRows.reduce((total, row) => total + row.balance_minor, 0),
      overdue_minor: accountRows.reduce((total, row) => total + row.overdue_minor, 0),
      customers_owing: accountRows.filter((row) => row.balance_minor > 0).length,
      sales_today_minor: trend.at(-1).sales_minor,
      sales_month_minor: sum("sales_minor"),
      sales_count_month: 212,
      received_today_minor: trend.at(-1).received_minor,
      received_month_minor: sum("received_minor"),
      payments_count_month: 148,
    },
    trend,
    top_debtors: [...accountRows]
      .filter((row) => row.balance_minor > 0)
      .sort((a, b) => b.balance_minor - a.balance_minor)
      .slice(0, 5),
    recent: [
      ["SALE", "DEBIT", 17998, "S-000041", 1],
      ["PAYMENT", "CREDIT", 7000, "R-000019", 1],
      ["SALE", "DEBIT", 245000, "S-000040", 2],
      ["RETURN", "CREDIT", 3990, "RT-000003", 7],
      ["PAYMENT", "CREDIT", 100000, "R-000018", 9],
    ].map(([type, direction, amount, ref, clientId], index) => ({
      id: 60 - index,
      client_id: clientId,
      client_name: names[clientId - 1][0],
      entry_type: type,
      direction,
      amount_minor: amount,
      entry_date: day(index),
      reference_no: ref,
      status: "active",
    })),
  };
}

// ---- sales register (module sales; docs/retail-api-contract.md, section Sales) ----------------------------------------
// 64 sales over the last 60 days, generated from the items above: every third one is a cash sale (paid at the counter by
// cash, UPI or card), the rest are credit sales that are unpaid, part paid or paid, older ones past their due date, plus
// one void sale. Settlement is made up per sale (no real payments behind it); the shapes are the contract's.
const isoDay = (offset) => {
  const d = new Date();
  d.setDate(d.getDate() - offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const todayIso = isoDay(0);
const salesFixture = Array.from({ length: 64 }, (_, index) => {
  const age = Math.floor(index * 0.95);
  const lineCount = index % 7 === 0 ? 0 : 1 + (index % 3);
  const lines = Array.from({ length: lineCount }, (_, line) => {
    const item = items[(index * 3 + line * 5) % items.length];
    const quantity = 1 + ((index + line) % 4);
    return {
      description: item.name,
      quantity,
      unit_price_minor: item.price_minor,
      amount_minor: quantity * item.price_minor,
      item_id: line === 2 ? null : item.id,
    };
  });
  // With tax on, a sale from lines carries each item's rate on top of its prices; a sale entered as a total is taxed at 18 %.
  const taxedLines = TAX && lineCount ? taxLines(lines, false) : lines;
  const plainTotal = 12500 + index * 130;
  const plainTax = TAX && !lineCount ? taxOf(plainTotal, 18, false) : 0;
  const lineTax = TAX && lineCount ? taxedLines.reduce((sum, l) => sum + l.tax_minor, 0) : 0;
  const amount = lineCount
    ? taxedLines.reduce((sum, l) => sum + (l.total_minor ?? l.amount_minor), 0)
    : plainTotal + plainTax;
  const cash = index % 3 === 0;
  const clientId = cash && index % 6 === 0 ? walkIn.id : (index * 5) % 12 + 1;
  const dueDate = isoDay(age - (cash ? 0 : 15));
  const voided = index === 9;
  let settled = cash ? amount : index % 4 === 1 ? Math.round(amount * 0.4) : index % 4 === 2 ? amount : 0;
  if (index === 4) settled = Math.round(amount * 0.5); // a part-paid cash sale
  const open = amount - settled;
  const status = voided ? "void" : settled >= amount ? "paid" : settled > 0 ? "partly_paid" : "unpaid";
  return {
    id: 100 + index,
    reference_no: `S-${String(index + 1).padStart(6, "0")}`,
    client_id: clientId,
    client_name: clients.find((c) => c.id === clientId).name,
    entry_date: isoDay(age),
    due_date: dueDate,
    amount_minor: amount,
    currency: "INR",
    settled_minor: voided ? 0 : settled,
    remaining_minor: voided ? 0 : open,
    status,
    overdue: !voided && open > 0 && dueDate < todayIso,
    is_cash_sale: cash,
    method: cash ? ["cash", "upi", "card"][index % 3 === 0 ? (index / 3) % 3 : 0] : null,
    line_count: lines.length,
    items_summary:
      lines.slice(0, 2).map((l) => l.description).join(", ") +
      (lines.length > 2 ? ` +${lines.length - 2} more` : ""),
    note: "",
    created_by_user_id: 7,
    ...(TAX ? { tax_minor: lineTax + plainTax, subtotal_minor: amount - lineTax - plainTax } : {}),
    _lines: taxedLines,
    _breakdown: !TAX
      ? []
      : lineCount
        ? breakdownOf(taxedLines, false)
        : [{ rate: 18, taxable_minor: plainTotal, tax_minor: plainTax }],
  };
});
const publicSale = (sale) => {
  const copy = { ...sale };
  delete copy._lines;
  delete copy._breakdown;
  return copy;
};
function salesList(query) {
  const q = (query.get("q") ?? "").toLowerCase();
  const status = query.get("status");
  let rows = salesFixture.filter((sale) => {
    if (status === "void") return sale.status === "void";
    if (sale.status === "void" && query.get("include_void") !== "true") return false;
    if (status && sale.status !== status) return false;
    if (query.get("overdue") === "true" && !sale.overdue) return false;
    if (query.get("client_id") && String(sale.client_id) !== query.get("client_id")) return false;
    if (query.get("payment_method") && sale.method !== query.get("payment_method")) return false;
    if (query.get("date_from") && sale.entry_date < query.get("date_from")) return false;
    if (query.get("date_to") && sale.entry_date > query.get("date_to")) return false;
    return !q || sale.client_name.toLowerCase().includes(q) || sale.reference_no.toLowerCase().includes(q);
  });
  const sort = query.get("sort") ?? "date_desc";
  const by = sort.startsWith("amount")
    ? (a, b) => a.amount_minor - b.amount_minor || b.id - a.id
    : (a, b) => a.entry_date.localeCompare(b.entry_date) || a.id - b.id;
  rows = [...rows].sort(by);
  if (sort.endsWith("desc")) rows.reverse();
  const limit = Number(query.get("limit") ?? 50);
  const offset = Number(query.get("offset") ?? 0);
  return {
    data: rows.slice(offset, offset + limit).map(publicSale),
    total: rows.length,
    limit,
    offset,
  };
}
function salesSummary(query) {
  const to = query.get("date_to") ?? todayIso;
  const from = query.get("date_from") ?? `${to.slice(0, 8)}01`;
  const live = salesFixture.filter(
    (s) => s.status !== "void" && s.entry_date >= from && s.entry_date <= to,
  );
  const total = live.reduce((sum, s) => sum + s.amount_minor, 0);
  const paid = live.reduce((sum, s) => sum + s.settled_minor, 0);
  const days = [];
  for (let day = new Date(`${from}T00:00:00Z`); day <= new Date(`${to}T00:00:00Z`); day.setUTCDate(day.getUTCDate() + 1)) {
    const date = day.toISOString().slice(0, 10);
    const rows = live.filter((s) => s.entry_date === date);
    days.push({ date, count: rows.length, total_minor: rows.reduce((sum, s) => sum + s.amount_minor, 0) });
  }
  const methods = new Map();
  for (const s of live.filter((s) => s.is_cash_sale)) {
    const row = methods.get(s.method) ?? { method: s.method, count: 0, total_minor: 0 };
    row.count += 1;
    row.total_minor += s.settled_minor;
    methods.set(s.method, row);
  }
  const itemTotals = new Map();
  let knownRevenue = 0;
  let knownCost = 0;
  for (const s of live)
    for (const line of s._lines) {
      const key = line.item_id ?? line.description;
      const row = itemTotals.get(key) ?? { item_id: line.item_id, name: line.description, quantity: 0, revenue_minor: 0 };
      row.quantity += line.quantity;
      row.revenue_minor += line.amount_minor;
      itemTotals.set(key, row);
      const item = items.find((i) => i.id === line.item_id);
      if (item?.cost_price_minor != null) {
        knownRevenue += line.amount_minor;
        knownCost += Math.round(line.quantity * item.cost_price_minor);
      }
    }
  const customers = new Map();
  for (const s of live) {
    const row = customers.get(s.client_id) ?? { client_id: s.client_id, name: s.client_name, sales_count: 0, sales_total_minor: 0 };
    row.sales_count += 1;
    row.sales_total_minor += s.amount_minor;
    customers.set(s.client_id, row);
  }
  const byRate = new Map();
  for (const s of live)
    for (const row of s._breakdown) {
      const entry = byRate.get(row.rate) ?? { rate: row.rate, taxable_minor: 0, tax_minor: 0 };
      entry.taxable_minor += row.taxable_minor;
      entry.tax_minor += row.tax_minor;
      byRate.set(row.rate, entry);
    }
  const todays = salesFixture.filter((s) => s.status !== "void" && s.entry_date === todayIso);
  const monthRows = salesFixture.filter(
    (s) => s.status !== "void" && s.entry_date >= `${todayIso.slice(0, 8)}01` && s.entry_date <= todayIso,
  );
  const top = (rows, key) => [...rows].sort((a, b) => b[key] - a[key] || a.name.localeCompare(b.name)).slice(0, 5);
  return {
    currency: "INR",
    as_of: todayIso,
    date_from: from,
    date_to: to,
    sales_count: live.length,
    sales_total_minor: total,
    average_sale_minor: live.length ? Math.round(total / live.length) : 0,
    paid_minor: paid,
    credit_minor: total - paid,
    cash_sales_total_minor: live.filter((s) => s.is_cash_sale).reduce((sum, s) => sum + s.amount_minor, 0),
    credit_sales_total_minor: live.filter((s) => !s.is_cash_sale).reduce((sum, s) => sum + s.amount_minor, 0),
    voided_count: salesFixture.filter((s) => s.status === "void" && s.entry_date >= from && s.entry_date <= to).length,
    other_currency_count: 0,
    by_day: days,
    by_method: [...methods.values()].sort((a, b) => b.total_minor - a.total_minor),
    top_items: {
      by_revenue: top(itemTotals.values(), "revenue_minor"),
      by_quantity: top(itemTotals.values(), "quantity"),
    },
    top_customers: top(customers.values(), "sales_total_minor"),
    // Always answered (docs/retail-api-contract.md, "Sales tax"): zero and empty while no sale carries tax.
    tax_total_minor: live.reduce((sum, s) => sum + (s.tax_minor ?? 0), 0),
    by_tax_rate: [...byRate.values()].sort((a, b) => a.rate - b.rate),
    margin: {
      known_cost_revenue_minor: knownRevenue,
      known_cost_cogs_minor: knownCost,
      margin_minor: knownRevenue - knownCost,
      coverage_percent: total ? Math.round((knownRevenue / total) * 1000) / 10 : 0,
    },
    today: {
      date: todayIso,
      sales_count: todays.length,
      sales_total_minor: todays.reduce((sum, s) => sum + s.amount_minor, 0),
    },
    month_to_date: {
      date_from: `${todayIso.slice(0, 8)}01`,
      date_to: todayIso,
      sales_count: monthRows.length,
      sales_total_minor: monthRows.reduce((sum, s) => sum + s.amount_minor, 0),
    },
  };
}
const receiptTax = () => ({
  enabled: organization.account_sales_tax_enabled,
  label: organization.account_sales_tax_label,
  registration_number: organization.tax_id,
  prices_include_tax: organization.account_sales_prices_include_tax,
  default_rate: organization.account_sales_tax_rate ?? organization.account_sales_default_tax_rate,
});
/**
 * What POST /customer-accounts/{id}/sales answers with tax on: the lines (or the plain total) priced and taxed by the
 * contract's rules from the request, so the receipt after saving shows what the server computed.
 */
function taxedSaleResponse(clientId, data) {
  const inclusive = organization.account_sales_prices_include_tax;
  const defaultRate = organization.account_sales_tax_rate ?? organization.account_sales_default_tax_rate;
  const template = wire("accounts-sale").sale;
  let lines = [];
  let amount;
  let tax;
  let breakdown;
  if (Array.isArray(data.lines) && data.lines.length) {
    const priced = data.lines.map((line) => ({
      description: line.description,
      quantity: line.quantity,
      unit_price_minor: line.unit_price_minor,
      amount_minor: half(line.quantity * line.unit_price_minor),
      item_id: line.item_id ?? null,
    }));
    lines = priced.map((line, index) => {
      const item = items.find((i) => i.id === line.item_id);
      const rate = data.lines[index].tax_rate ?? item?.tax_rate ?? defaultRate ?? 0;
      const lineTax = taxOf(line.amount_minor, rate, inclusive);
      return {
        ...line,
        tax_rate: rate,
        tax_minor: lineTax,
        total_minor: inclusive ? line.amount_minor : line.amount_minor + lineTax,
        covered_minor: 0,
        coverage: "open",
      };
    });
    tax = lines.reduce((sum, l) => sum + l.tax_minor, 0);
    amount = lines.reduce((sum, l) => sum + l.total_minor, 0);
    breakdown = breakdownOf(lines, inclusive);
  } else {
    const rate = data.tax_rate ?? defaultRate ?? 0;
    tax = taxOf(data.amount_minor, rate, inclusive);
    amount = inclusive ? data.amount_minor : data.amount_minor + tax;
    breakdown = [{ rate, taxable_minor: data.amount_minor - (inclusive ? tax : 0), tax_minor: tax }];
  }
  const paid = Math.min(data.paid_now_minor ?? 0, amount);
  const sale = {
    ...template,
    client_id: clientId,
    entry_date: data.entry_date,
    due_date: data.due_date ?? data.entry_date,
    reference_no: data.reference_no || `S-${String(salesFixture.length + 1).padStart(6, "0")}`,
    note: data.note ?? "",
    amount_minor: amount,
    currency: "INR",
    lines,
    related_entry_id: paid > 0 ? template.id + 1 : null,
    running_balance_minor: amount - paid,
    settled_minor: paid,
    remaining_minor: amount - paid,
    settlement: paid >= amount ? "settled" : paid > 0 ? "partly_settled" : "open",
    overdue: false,
    tax_minor: tax,
    subtotal_minor: amount - tax,
    tax_rate: lines.length ? null : (data.tax_rate ?? defaultRate ?? 0),
    prices_include_tax: inclusive,
    tax_breakdown: breakdown,
  };
  if (paid > 0)
    sale.lines = sale.lines.map((line) => ({ ...line, covered_minor: line.total_minor ?? line.amount_minor, coverage: "covered" }));
  const payment =
    paid > 0
      ? {
          ...wire("accounts-sale-cash").payment,
          client_id: clientId,
          amount_minor: paid,
          method: data.method ?? "cash",
          entry_date: data.entry_date,
          currency: "INR",
          related_entry_id: sale.id,
          running_balance_minor: amount - paid,
        }
      : null;
  return { sale, payment };
}
function saleDetail(id) {
  const sale = salesFixture.find((s) => s.id === id);
  if (!sale) return null;
  let covered = sale.settled_minor;
  const lines = sale._lines.map((line) => {
    // Coverage walks what is owed for the line, tax included.
    const owed = line.total_minor ?? line.amount_minor;
    const part = sale.status === "void" ? 0 : Math.min(owed, covered);
    covered -= part;
    return {
      ...line,
      covered_minor: part,
      coverage: part >= owed ? "covered" : part > 0 ? "partial" : "open",
    };
  });
  const payment = sale.settled_minor > 0 && sale.status !== "void";
  const settledBy = payment
    ? [
        {
          id: 400 + sale.id,
          reference_no: `R-${String(sale.id).padStart(6, "0")}`,
          entry_date: sale.is_cash_sale ? sale.entry_date : isoDay(1),
          method: sale.method ?? "upi",
          amount_minor: sale.settled_minor,
          payment_amount_minor: sale.is_cash_sale ? sale.settled_minor : sale.settled_minor + 5000,
          is_linked: sale.is_cash_sale,
        },
      ]
    : [];
  return {
    ...publicSale(sale),
    lines,
    settled_by: settledBy,
    linked_payment:
      sale.is_cash_sale && payment
        ? {
            id: settledBy[0].id,
            reference_no: settledBy[0].reference_no,
            entry_date: sale.entry_date,
            method: sale.method,
            amount_minor: sale.settled_minor,
            status: "active",
          }
        : null,
    void: sale.status === "void" ? { reason: "Entered for the wrong customer", voided_at: `${isoDay(0)} 10:00:00` } : null,
    created_at: `${sale.entry_date} 09:00:00`,
    ...(TAX
      ? {
          tax_rate: sale._lines.length ? null : 18,
          prices_include_tax: false,
          tax_breakdown: sale._breakdown,
          tax: receiptTax(),
        }
      : {}),
  };
}

// ---- items search ------------------------------------------------------------------------------------------------
function itemList(query) {
  const q = (query.get("q") ?? "").trim().toLowerCase();
  let rows = items;
  const sku = query.get("sku");
  const barcode = query.get("barcode");
  if (sku) rows = rows.filter((item) => item.sku === sku);
  else if (barcode) rows = rows.filter((item) => item.barcode === barcode);
  if (q)
    rows = rows.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        (item.sku ?? "").toLowerCase().includes(q),
    );
  const category = query.get("category");
  if (category) rows = rows.filter((item) => item.category === category);
  if (query.get("track_stock") === "true") rows = rows.filter((item) => item.track_stock);
  if (query.get("track_stock") === "false") rows = rows.filter((item) => !item.track_stock);
  if (query.get("stock") === "low")
    rows = rows.filter(
      (item) =>
        item.track_stock && item.stock_on_hand_milli <= item.reorder_level_milli,
    );
  const limit = Number(query.get("limit") ?? 50);
  const offset = Number(query.get("offset") ?? 0);
  return { data: rows.slice(offset, offset + limit).map((item) => resolvePrice(item, query)), total: rows.length, limit, offset };
}

// ---- price lists (module price_book; docs/retail-api-contract.md, section "Price lists") --------------------------------
// Three lists (Wholesale and Staff are active, Festival 2025 is archived) with prices over the items above. Unlike the other
// fixtures these writes are kept in memory while the server runs (renames, archive, bulk price updates, customer
// assignment) so the grid can be exercised end to end; restarting the server restores the original data.
const priceLists = [
  { id: 1, name: "Wholesale", description: "Trade customers and restaurants", archived_at: null },
  { id: 2, name: "Staff", description: "", archived_at: null },
  { id: 3, name: "Festival 2025", description: "Old offer prices", archived_at: "2026-01-15T00:00:00Z" },
].map((list) => ({ ...list, meta_json: {}, created_at: "2026-03-01T00:00:00Z", updated_at: "2026-03-01T00:00:00Z" }));
// list id -> item id -> the list's price in minor units
const listPrices = new Map([
  [1, new Map(items.filter((item) => item.id % 2 === 1).map((item) => [item.id, Math.round((item.price_minor * 0.9) / 100) * 100]))],
  [2, new Map(items.filter((item) => item.category === "Groceries").map((item) => [item.id, Math.round(item.price_minor * 0.95)]))],
  [3, new Map(items.slice(0, 4).map((item) => [item.id, Math.round(item.price_minor * 0.8)]))],
]);
// client id -> price list id (customers not named here are on the standard base prices)
const clientLists = new Map([[2, 1], [5, 1], [9, 1], [7, 3]]);
const withListCounts = (list) => ({
  ...list,
  item_count: items.filter((item) => !item.archived_at && listPrices.get(list.id)?.has(item.id)).length,
  assigned_customer_count: [...clientLists.values()].filter((id) => id === list.id).length,
});
const pageOf = (rows, query) => {
  const limit = Number(query.get("limit") ?? 50);
  const offset = Number(query.get("offset") ?? 0);
  return { data: rows.slice(offset, offset + limit), total: rows.length, limit, offset };
};
const assignmentRow = (clientId) => {
  const list = priceLists.find((candidate) => candidate.id === clientLists.get(clientId));
  return {
    client_id: clientId,
    client_name: clients.find((client) => client.id === clientId)?.name ?? "Customer",
    price_list_id: list?.id ?? null,
    price_list_name: list?.name ?? null,
    price_list_archived: Boolean(list?.archived_at),
  };
};
// Price resolution for GET /items (contract: "Price resolution"): only when price_list_id or client_id is given.
function resolvePrice(item, query) {
  if (!query.get("price_list_id") && !query.get("client_id")) return item;
  const listId = query.get("price_list_id")
    ? Number(query.get("price_list_id"))
    : clientLists.get(Number(query.get("client_id")));
  const list = priceLists.find((candidate) => candidate.id === listId);
  const own = list && !list.archived_at ? listPrices.get(list.id)?.get(item.id) : undefined;
  return {
    ...item,
    effective_price_minor: own ?? item.price_minor,
    price_source: own === undefined ? "base" : "list",
    price_list_id: own === undefined ? null : list.id,
  };
}
function priceListRoute(method, sub, query, data) {
  const get = method === "GET";
  if (sub === "/price-lists" && get) {
    const q = (query.get("q") ?? "").toLowerCase();
    const all = query.get("include_archived") === "true";
    return json(
      pageOf(
        priceLists
          .filter((list) => all || !list.archived_at)
          .filter((list) => !q || `${list.name} ${list.description}`.toLowerCase().includes(q))
          .sort((a, b) => Number(Boolean(a.archived_at)) - Number(Boolean(b.archived_at)) || a.name.localeCompare(b.name))
          .map(withListCounts),
        query,
      ),
    );
  }
  if (sub === "/price-lists" && method === "POST") {
    const name = String(data.name ?? "").trim();
    if (priceLists.some((list) => !list.archived_at && list.name.toLowerCase() === name.toLowerCase()))
      return json({ detail: "A price list with this name already exists" }, 409);
    const now = new Date().toISOString();
    const list = { id: 10 + priceLists.length, name, description: data.description ?? "", archived_at: null, meta_json: {}, created_at: now, updated_at: now };
    priceLists.push(list);
    listPrices.set(list.id, new Map());
    return json(withListCounts(list), 201);
  }
  if (sub === "/price-lists/assignments" && get) {
    const clientId = query.get("client_id");
    const listId = query.get("price_list_id");
    const ids = clientId ? [Number(clientId)] : [...clientLists.keys()].sort((a, b) => a - b);
    return json(pageOf(ids.map(assignmentRow).filter((row) => !listId || row.price_list_id === Number(listId)), query));
  }
  const assign = /^\/customer-accounts\/(\d+)\/price-list$/.exec(sub);
  if (assign && method === "PUT") {
    const target = data.price_list_id === null ? null : priceLists.find((list) => list.id === data.price_list_id);
    if (data.price_list_id !== null && !target) return json({ detail: "Resource not found" }, 404);
    if (target?.archived_at) return json({ detail: "An archived price list cannot be assigned to a customer" }, 409);
    if (target) clientLists.set(Number(assign[1]), target.id);
    else clientLists.delete(Number(assign[1]));
    return json(assignmentRow(Number(assign[1])));
  }
  const one = /^\/price-lists\/(\d+)(?:\/(items|archive|restore))?$/.exec(sub);
  if (!one) return null;
  const list = priceLists.find((candidate) => candidate.id === Number(one[1]));
  if (!list) return json({ detail: "Resource not found" }, 404);
  const prices = listPrices.get(list.id) ?? new Map();
  if (!one[2]) {
    if (get) return json(withListCounts(list));
    if (method === "PUT") {
      list.name = String(data.name ?? list.name).trim();
      list.description = data.description ?? "";
      return json(withListCounts(list));
    }
    if (method === "DELETE") {
      if ([...clientLists.values()].includes(list.id))
        return json({ detail: "This price list is assigned to customers; unassign them or archive it instead" }, 409);
      priceLists.splice(priceLists.indexOf(list), 1);
      return { status: 204 };
    }
  }
  if (one[2] === "archive" && method === "POST") {
    list.archived_at ??= new Date().toISOString();
    return json(withListCounts(list));
  }
  if (one[2] === "restore" && method === "POST") {
    list.archived_at = null;
    return json(withListCounts(list));
  }
  if (one[2] === "items" && get) {
    const q = (query.get("q") ?? "").toLowerCase();
    const rows = items
      .filter((item) => !item.archived_at)
      .filter((item) => !query.get("category") || item.category === query.get("category"))
      .filter((item) => query.get("only_overridden") !== "true" || prices.has(item.id))
      .filter((item) => !q || `${item.name} ${item.sku} ${item.barcode} ${item.category}`.toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((item) => {
        const own = prices.get(item.id) ?? null;
        return {
          item_id: item.id,
          name: item.name,
          sku: item.sku,
          barcode: item.barcode,
          unit: item.unit,
          category: item.category,
          archived_at: item.archived_at,
          base_price_minor: item.price_minor,
          price_minor: own,
          effective_price_minor: own ?? item.price_minor,
          source: own === null ? "base" : "list",
        };
      });
    return json(pageOf(rows, query));
  }
  if (one[2] === "items" && method === "PUT") {
    if (list.archived_at) return json({ detail: "This price list is archived; restore it to change its prices" }, 409);
    const dryRun = data.dry_run ?? true;
    const report = { dry_run: dryRun, created: 0, updated: 0, removed: 0, unchanged: 0, errors: [], results: [] };
    const writes = [];
    const seen = new Set();
    (data.rows ?? []).forEach((row, index) => {
      const item =
        row.item_id !== undefined
          ? items.find((candidate) => candidate.id === row.item_id)
          : items.find((candidate) => (candidate.sku ?? "").toLowerCase() === String(row.sku ?? "").trim().toLowerCase());
      const fail = (field, message) => {
        report.errors.push({ index, field, message });
        report.results.push({ index, action: "error", item_id: null });
      };
      if (!item) return fail(row.item_id !== undefined ? "item_id" : "sku", row.item_id !== undefined ? "Unknown item" : "Unknown SKU");
      if (seen.has(item.id)) return fail("item_id", "Duplicate row for this item");
      seen.add(item.id);
      const current = prices.get(item.id);
      let action;
      if (row.price_minor === null) action = current === undefined ? "unchanged" : "remove";
      else if (current === undefined) action = "create";
      else action = current === row.price_minor ? "unchanged" : "update";
      report[{ create: "created", update: "updated", remove: "removed", unchanged: "unchanged" }[action]] += 1;
      report.results.push({ index, action, item_id: item.id });
      writes.push([item.id, row.price_minor]);
    });
    if (!dryRun && report.errors.length) return json({ detail: report }, 422);
    if (!dryRun)
      for (const [id, price] of writes) {
        if (price === null) prices.delete(id);
        else prices.set(id, price);
      }
    return json(report);
  }
  return null;
}

// ---- state the browser specs change (e2e/retail-*.spec.ts) --------------------------------------------------------------
// Creating an item, starting to track one, recording a stock movement or recording a payment is kept in memory so the
// next screen shows it (Payments received lists the payment just recorded). POST /testing/retail-reset restores the
// original data, including the price list edits above, so a spec can start from the same fixtures every time.
const isoOffset = (days) => isoDay(days);
const initialAccountPayments = () => [
  [1, 41, 100000, "upi", "R-000018", 9],
  [7, 42, 220000, "cash", "R-000017", 20],
  [10, 43, 12750, "card", "R-000016", 33],
].map(([clientId, id, amount, method, ref, age]) => ({
  id,
  client_id: clientId,
  client_name: names[clientId - 1][0],
  amount_minor: amount,
  currency: "INR",
  entry_date: isoOffset(age),
  method,
  reference_no: ref,
  note: "",
  related_entry_id: null,
  settles: [],
}));
let accountPayments = initialAccountPayments();
let nextPaymentId = 500;
const initialClients = structuredClone(clients);
const initialAccountRows = structuredClone(accountRows);
const initialItems = structuredClone(items);
const initialPriceState = structuredClone({
  priceLists,
  prices: [...listPrices].map(([id, prices]) => [id, [...prices]]),
  clientLists: [...clientLists],
});
function resetState() {
  accountPayments = initialAccountPayments();
  nextPaymentId = 500;
  items.splice(0, items.length, ...structuredClone(initialItems));
  clients.splice(0, clients.length, ...structuredClone(initialClients));
  accountRows.splice(0, accountRows.length, ...structuredClone(initialAccountRows));
  customersWithOpening.clear();
  dayCloses.clear();
  seedCreditTerms();
  if (CREDIT_POLICY) {
    organization.credit_limit_policy = CREDIT_POLICY;
    Object.assign(organization, { account_sale_prefix: "S-", account_receipt_prefix: "R-", account_return_prefix: "RT-" });
  }
  const saved = structuredClone(initialPriceState);
  priceLists.splice(0, priceLists.length, ...saved.priceLists);
  listPrices.clear();
  for (const [id, prices] of saved.prices) listPrices.set(id, new Map(prices));
  clientLists.clear();
  for (const [id, listId] of saved.clientLists) clientLists.set(id, listId);
}
function recordAccountPayment(clientId, amount, method, date, note, relatedEntryId = null) {
  const id = nextPaymentId++;
  accountPayments.unshift({
    id,
    client_id: clientId,
    client_name: clients.find((c) => c.id === clientId)?.name ?? "Customer",
    amount_minor: amount,
    currency: "INR",
    entry_date: date ?? todayIso,
    method: method ?? "cash",
    reference_no: `R-${String(id).padStart(6, "0")}`,
    note: note ?? "",
    related_entry_id: relatedEntryId,
    settles: [],
  });
  return accountPayments[0];
}
function accountPaymentList(query) {
  const q = (query.get("q") ?? "").toLowerCase();
  const rows = accountPayments
    .filter((row) => !query.get("method") || row.method === query.get("method"))
    .filter((row) => !query.get("date_from") || row.entry_date >= query.get("date_from"))
    .filter((row) => !query.get("date_to") || row.entry_date <= query.get("date_to"))
    .filter((row) => !q || `${row.client_name} ${row.reference_no}`.toLowerCase().includes(q))
    .sort((a, b) => b.entry_date.localeCompare(a.entry_date) || b.id - a.id);
  return pageOf(rows, query);
}
// "GRO-0001": the first three letters of the category, then the next free number (ITM without a category).
function suggestSku(category) {
  const letters = (category ?? "").replace(/[^A-Za-z]/g, "").slice(0, 3);
  const prefix = letters ? letters.toUpperCase() : "ITM";
  const used = items
    .map((item) => new RegExp(`^${prefix}-(\\d+)$`).exec(item.sku ?? ""))
    .filter(Boolean)
    .map((found) => Number(found[1]));
  return `${prefix}-${String(Math.max(0, ...used) + 1).padStart(4, "0")}`;
}
function itemWriteRoute(method, sub, data) {
  const one = /^\/items\/(\d+)$/.exec(sub);
  if (sub === "/items" && method === "POST") {
    const sku = data.sku ? String(data.sku).trim() : null;
    if (sku && items.some((item) => (item.sku ?? "").toLowerCase() === sku.toLowerCase()))
      return json({ detail: `SKU '${sku}' is already used by another item` }, 409);
    const item = {
      cost_price_minor: null,
      tax_rate: null,
      reorder_level_milli: null,
      meta_json: {},
      ...data,
      id: Math.max(...items.map((i) => i.id)) + 1,
      sku,
      barcode: data.barcode || null,
      archived_at: null,
      stock_on_hand_milli: data.track_stock ? 0 : null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    items.push(item);
    return json(item, 201);
  }
  if (one && method === "PUT") {
    const item = items.find((candidate) => candidate.id === Number(one[1]));
    if (!item) return json({ detail: "Resource not found" }, 404);
    Object.assign(item, data, { sku: data.sku || null, barcode: data.barcode || null });
    if (item.track_stock && item.stock_on_hand_milli === null) item.stock_on_hand_milli = 0;
    return json(item);
  }
  return null;
}
// What the Inventory tiles and the dashboard show, worked out from the tracked items above (so they agree with the table).
function stockSummary() {
  const tracked = items.filter((item) => item.track_stock && !item.archived_at);
  const onHand = (item) => item.stock_on_hand_milli ?? 0;
  return {
    tracked_items: tracked.length,
    low_stock_count: tracked.filter(
      (item) => item.reorder_level_milli !== null && onHand(item) <= item.reorder_level_milli,
    ).length,
    negative_count: tracked.filter((item) => onHand(item) < 0).length,
    stock_value_minor: Math.round(
      tracked.reduce((sum, item) => sum + (Math.max(0, onHand(item)) * (item.cost_price_minor ?? 0)) / 1000, 0),
    ),
  };
}
function recordMovement(data) {
  const item = items.find((candidate) => candidate.id === data.item_id);
  if (!item) return json({ detail: "Resource not found" }, 404);
  item.stock_on_hand_milli = (item.stock_on_hand_milli ?? 0) + data.quantity_milli;
  return json(
    {
      id: 900 + nextPaymentId++,
      item_id: item.id,
      item_name: item.name,
      quantity_milli: data.quantity_milli,
      reason: data.reason,
      reference_type: null,
      reference_id: null,
      unit_cost_minor: data.unit_cost_minor ?? null,
      note: data.note ?? null,
      movement_date: data.movement_date ?? todayIso,
      created_by_user_id: 7,
      created_at: new Date().toISOString(),
    },
    201,
  );
}

// ---- imports (docs/retail-api-contract.md, "Customer import" and "Opening stock in item import") ---------------------
// Both answer like the server: a dry run reports what would happen and writes nothing; a committing request is refused
// with 422 and the report under `detail` when any row is invalid, otherwise it is applied in memory (reset restores it).
const customersWithOpening = new Set();
const digitsOf = (text) => String(text ?? "").replace(/\D/g, "");
const issue = (index, field, message) => ({ index, field, message });
function customerImport(data) {
  const rows = Array.isArray(data.rows) ? data.rows : [];
  const update = data.duplicates === "update";
  const real = clients.filter((c) => !c.meta_json?.walk_in);
  const errors = [];
  const warnings = [];
  const plan = [];
  const seenName = new Map();
  const seenPhone = new Map();
  const claimed = new Map();
  rows.forEach((row, index) => {
    const name = String(row.name ?? "").trim();
    const digits = digitsOf(row.phone);
    const before = errors.length;
    if (!name) errors.push(issue(index, "name", "String should have at least 1 character"));
    if (name && seenName.has(name.toLowerCase()))
      errors.push(issue(index, "name", `Duplicate name in this file (also row ${seenName.get(name.toLowerCase())})`));
    if (name) seenName.set(name.toLowerCase(), seenName.get(name.toLowerCase()) ?? index);
    if (digits && seenPhone.has(digits))
      errors.push(issue(index, "phone", `Duplicate phone number in this file (also row ${seenPhone.get(digits)})`));
    if (digits) seenPhone.set(digits, seenPhone.get(digits) ?? index);
    const match =
      (digits && real.find((c) => digitsOf(c.phone) === digits)) ||
      real.find((c) => c.name.toLowerCase() === name.toLowerCase()) ||
      null;
    if (match && claimed.has(match.id) && claimed.get(match.id) !== index)
      errors.push(issue(index, "name", `Matches the same existing customer as row ${claimed.get(match.id)}`));
    if (match && !claimed.has(match.id)) claimed.set(match.id, index);
    if (errors.length > before) return plan.push({ action: "error", match });
    const fills = match && update ? ["phone", "email", "address"].filter((f) => row[f] && !String(match[f] ?? "").trim()) : [];
    let balance = Number(row.opening_balance_minor ?? 0) > 0;
    if (balance && match && customersWithOpening.has(match.id)) {
      balance = false;
      warnings.push(
        issue(index, "opening_balance_minor", "This customer already has a previous balance; the balance in this row was not added"),
      );
    }
    // Credit terms (columns of the customer): a new customer gets what the row has; a matched one only with duplicates "update",
    // and only where its value is not set.
    const wanted = Object.fromEntries(["credit_days", "credit_limit_minor"].filter((k) => row[k] != null).map((k) => [k, row[k]]));
    const terms = !match ? wanted : update ? Object.fromEntries(Object.entries(wanted).filter(([k]) => match[k] == null)) : {};
    plan.push({ action: !match ? "create" : fills.length || Object.keys(terms).length ? "update" : "skip", match, fills, balance, row, terms });
  });
  const count = (action) => plan.filter((step) => step.action === action).length;
  const added = plan.filter((step) => step.balance);
  const report = {
    dry_run: data.dry_run !== false,
    created: count("create"),
    updated: count("update"),
    skipped: count("skip"),
    balances: added.length,
    ...(rows.some((r) => r.credit_days != null || r.credit_limit_minor != null)
      ? { terms_set: plan.filter((step) => Object.keys(step.terms ?? {}).length).length }
      : {}),
    balance_total_minor: added.reduce((sum, step) => sum + step.row.opening_balance_minor, 0),
    errors,
    warnings,
    results: plan.map((step, index) => ({
      index,
      action: step.action,
      client_id: step.match && step.action !== "create" ? step.match.id : null,
      balance_added: Boolean(step.balance),
    })),
  };
  if (report.dry_run) return json(report);
  if (errors.length) return json({ detail: { ...report, dry_run: false } }, 422);
  plan.forEach((step, index) => {
    let target = step.match;
    if (step.action === "create") {
      target = {
        ...structuredClone(clients[0]),
        id: Math.max(...clients.map((c) => c.id)) + 1,
        name: String(step.row.name).trim(),
        phone: step.row.phone ?? "",
        email: step.row.email ?? "",
        address: step.row.address ?? "",
        credit_days: null,
        credit_limit_minor: null,
        meta_json: {},
      };
      clients.splice(clients.length - 1, 0, target);
      accountRows.push({
        client_id: target.id,
        name: target.name,
        phone: target.phone,
        balance_minor: 0,
        overdue_minor: 0,
        oldest_overdue_days: null,
        last_payment_date: null,
        last_entry_date: todayIso,
      });
      report.results[index].client_id = target.id;
    }
    for (const field of step.fills ?? []) target[field] = step.row[field];
    for (const [key, value] of Object.entries(step.terms ?? {})) target[key] = value;
    if (step.balance) {
      accountRows.find((r) => r.client_id === target.id).balance_minor += step.row.opening_balance_minor;
      customersWithOpening.add(target.id);
    }
  });
  return json({ ...report, dry_run: false });
}
function itemImport(data) {
  const rows = Array.isArray(data.rows) ? data.rows : [];
  const skipDuplicates = data.on_duplicate === "skip";
  const carries = rows.some((row) => row.opening_stock !== undefined && row.opening_stock !== null);
  const errors = [];
  const warnings = [];
  const plan = rows.map((row, index) => {
    if (!String(row.name ?? "").trim()) errors.push(issue(index, "name", "String should have at least 1 character"));
    if (!Number.isInteger(row.price_minor)) errors.push(issue(index, "price_minor", "Field required"));
    const stock = Number(row.opening_stock ?? 0);
    if (stock < 0 || Math.round(stock * 1000) / 1000 !== stock)
      errors.push(issue(index, "opening_stock", "Decimal input should have no more than 3 decimal places"));
    const match = row.sku
      ? items.find((item) => (item.sku ?? "").toLowerCase() === String(row.sku).toLowerCase())
      : items.find((item) => item.name.toLowerCase() === String(row.name).toLowerCase());
    const action = errors.some((e) => e.index === index) ? "error" : !match ? "create" : skipDuplicates ? "skip" : "update";
    let records = false;
    if (action !== "error" && stock > 0) {
      if (action === "skip")
        warnings.push(issue(index, "opening_stock", "Opening stock was ignored: this item already exists and was skipped"));
      else if (row.track_stock === false)
        warnings.push(issue(index, "opening_stock", "Opening stock was ignored: this row says the item does not track stock"));
      else if (match && (match.stock_on_hand_milli ?? 0) !== 0)
        warnings.push(issue(index, "opening_stock", "Opening stock was ignored: this item already has stock movements"));
      else records = true;
    }
    return { action, match, row, stock, records };
  });
  const count = (action) => plan.filter((step) => step.action === action).length;
  const report = {
    dry_run: data.dry_run !== false,
    created: count("create"),
    updated: count("update"),
    skipped: count("skip"),
    errors,
    results: plan.map((step, index) => ({
      index,
      action: step.action,
      item_id: step.match && step.action !== "create" ? step.match.id : null,
    })),
    ...(carries ? { opening_stock_set: plan.filter((step) => step.records).length, warnings } : {}),
  };
  if (report.dry_run) return json(report);
  if (errors.length) return json({ detail: { ...report, dry_run: false } }, 422);
  plan.forEach((step, index) => {
    if (step.action === "create") {
      const created = {
        cost_price_minor: null,
        tax_rate: null,
        reorder_level_milli: null,
        meta_json: {},
        unit: "each",
        category: "",
        ...step.row,
        id: Math.max(...items.map((i) => i.id)) + 1,
        sku: step.row.sku ?? null,
        barcode: step.row.barcode ?? null,
        track_stock: Boolean(step.row.track_stock ?? step.records),
        archived_at: null,
        stock_on_hand_milli: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      delete created.opening_stock;
      items.push(created);
      step.match = created;
      report.results[index].item_id = created.id;
    } else if (step.action === "update") {
      const fields = { ...step.row };
      delete fields.opening_stock;
      Object.assign(step.match, fields, { sku: step.match.sku });
    }
    if (step.match && (step.action === "create" || step.action === "update")) {
      if (step.records) step.match.track_stock = true;
      step.match.stock_on_hand_milli = step.match.track_stock
        ? step.records
          ? Math.round(step.stock * 1000)
          : (step.match.stock_on_hand_milli ?? 0)
        : null;
    }
  });
  return json({ ...report, dry_run: false });
}

const json = (value, status = 200) => ({ status, value });

// CSV exports (docs/retail-api-contract.md, "Exports"): small fixed files, answered like the real server (UTF-8 with a byte-order
// mark, CRLF). A cashier is refused, as by the real server.
const EXPORTS = {
  "/customer-accounts/export": "Customer,Phone,Email,Price list,Currency,Balance,Overdue,Oldest overdue (days),Last payment,Last activity\r\nRavi Stores,555-0101,,Wholesale,INR,169.90,0.00,,2026-10-12,2026-10-12\r\n",
  "/customer-accounts/payments/export": "Date,Receipt no,Customer,Method,Currency,Amount,Settles,Note\r\n2026-10-12,R-000031,Ravi Stores,upi,INR,25.00,S-000011 25.00,\r\n",
  "/sales/export": "Date,Bill no,Customer,Items,Lines,Currency,Amount,Paid,Remaining,Status,Overdue,Due date,Type,Payment method,Note\r\n2026-10-12,S-000011,Ravi Stores,Rice,1,INR,25.00,25.00,0.00,Paid,No,,Cash sale,upi,\r\n",
  "/items/export": "Item,SKU,Barcode,Category,Unit,Currency,Price,Cost,Tax rate (%),Tracks stock,Stock on hand,Reorder level,Status\r\nRice,RICE-5,,Groceries,kg,INR,125.00,100.00,,Yes,12.5,5,Active\r\n",
  "/stock/export": "Item,SKU,Category,Unit,Stock on hand,Reorder level,Low stock,Status,Currency,Unit cost,Stock value\r\nRice,RICE-5,Groceries,kg,12.5,5,No,Active,INR,100.00,1250.00\r\n",
  "/goods-ledger/export": "Received,Customer,Description,Unit,Received qty,Released qty,Held qty,Status,Ticket,Note\r\n2026-10-01,Ravi Stores,Two suitcases,pcs,3,0,3,Held,T-100,\r\n",
};
function exportRoute(method, sub) {
  if (method !== "GET") return undefined;
  const statement = /^\/customer-accounts\/\d+\/statement\/export$/.test(sub);
  const priceList = /^\/price-lists\/\d+\/export$/.test(sub);
  const body = statement
    ? "Date,Reference,Type,Description,Method,Due date,Currency,Bill amount,Paid / returned,Running balance,Settled,Remaining,Settled by,Status,Overdue,Note\r\n2026-10-01,S-000011,Sale,Rice,,2026-10-15,INR,25.00,,25.00,25.00,0.00,R-000031 25.00,Active,No,\r\n"
    : priceList
      ? "Item,SKU,Category,Unit,Currency,Base price,List price,Effective price\r\nRice,RICE-5,Groceries,kg,INR,125.00,110.00,110.00\r\n"
      : EXPORTS[sub];
  if (body === undefined) return undefined;
  if (identity.organizations[0].role === "cashier")
    return json({ detail: "Your organization role cannot perform this action" }, 403);
  return { status: 200, csv: body };
}

// ---- reports and daily close (module sales; docs/retail-api-contract.md, "Reports and day close") -------------------------
// Aging comes from the customer rows (what is overdue sits in the bucket of the oldest overdue days, the rest is not yet due), the
// sales-by report groups the sales register, stock value is the tracked items at cost, and the tax summary reads the sales summary.
// The daily close is stateful: closing a day locks it (a sale or payment dated that day answers 409), reopening lifts the lock,
// and POST /testing/retail-reset forgets every close. Roles: a cashier gets 403 everywhere except today's daily-close totals.
const REPORT_METHODS = ["cash", "upi", "card", "bank"];
const DAY_LOCKED = "This day is closed; ask an owner or admin to reopen it";
const dayCloses = new Map();
const roleOf = () => identity.organizations[0].role;
const bucketOfDays = (days) =>
  days <= 0 ? "not_due" : days <= 30 ? "days_1_30" : days <= 60 ? "days_31_60" : days <= 90 ? "days_61_90" : "over_90";
function agingReport(query) {
  const asOf = query.get("as_of") || todayIso;
  const q = (query.get("q") ?? "").toLowerCase();
  const bucket = query.get("bucket");
  const rows = accountRows
    .filter((row) => row.balance_minor > 0)
    .map((row) => {
      const buckets = { not_due: 0, days_1_30: 0, days_31_60: 0, days_61_90: 0, over_90: 0 };
      const late = row.oldest_overdue_days ?? 0;
      buckets[bucketOfDays(late)] += row.overdue_minor;
      buckets.not_due += row.balance_minor - row.overdue_minor;
      return {
        client_id: row.client_id,
        name: row.name,
        phone: row.phone ?? "",
        buckets,
        total_minor: row.balance_minor,
        oldest_days_past_due: late > 0 ? late : null,
      };
    })
    .filter((row) => !q || row.name.toLowerCase().includes(q))
    .filter((row) => !bucket || row.buckets[bucket] > 0)
    .sort((a, b) => b.total_minor - a.total_minor);
  const totals = { not_due: 0, days_1_30: 0, days_31_60: 0, days_61_90: 0, over_90: 0, total_minor: 0, customers: rows.length };
  for (const row of rows) {
    for (const key of Object.keys(row.buckets)) totals[key] += row.buckets[key];
    totals.total_minor += row.total_minor;
  }
  return { currency: "INR", as_of: asOf, other_currency_count: 0, ...pageOf(rows, query), totals };
}
function salesByReport(query) {
  const group = query.get("group_by") || "item";
  const from = query.get("date_from") ?? `${todayIso.slice(0, 8)}01`;
  const to = query.get("date_to") ?? todayIso;
  const limit = Number(query.get("limit") ?? 50);
  const live = salesFixture.filter((s) => s.status !== "void" && s.entry_date >= from && s.entry_date <= to);
  const total = live.reduce((sum, s) => sum + s.amount_minor, 0);
  const groups = new Map();
  for (const sale of live) {
    const first = sale.items_summary.split(", ")[0] || "";
    const paidBy = sale.is_cash_sale && sale.method ? sale.method : "credit";
    const [key, label] =
      group === "customer" ? [String(sale.client_id), sale.client_name]
      : group === "day" ? [sale.entry_date, sale.entry_date]
      : group === "method" ? [paidBy, paidBy]
      : group === "category" ? ["", "Uncategorised"]
      : [`d:${first.toLowerCase()}`, first || "Sales without items"];
    const row = groups.get(key) ?? {
      key, label, count: 0, quantity: group === "item" ? 0 : null, revenue_minor: 0, tax_minor: 0, total_minor: 0,
      known_cost_revenue_minor: null, cost_minor: null, margin_minor: null, share_percent: 0,
    };
    row.count += 1;
    row.revenue_minor += sale.amount_minor;
    row.total_minor += sale.amount_minor;
    if (group === "item") row.quantity += 1;
    groups.set(key, row);
  }
  const rows = [...groups.values()]
    .map((row) => ({ ...row, share_percent: total > 0 ? Math.round((row.revenue_minor / total) * 1000) / 10 : 0 }))
    .sort((a, b) => (group === "day" ? a.key.localeCompare(b.key) : b.revenue_minor - a.revenue_minor));
  return {
    currency: "INR",
    group_by: group,
    date_from: from,
    date_to: to,
    other_currency_count: 0,
    data: group === "day" || group === "method" ? rows : rows.slice(0, limit),
    total: rows.length,
    limit,
    totals: {
      key: "total", label: "Total", count: live.length, quantity: null, revenue_minor: total, tax_minor: 0, total_minor: total,
      known_cost_revenue_minor: null, cost_minor: null, margin_minor: null, share_percent: total > 0 ? 100 : 0,
    },
  };
}
function stockValuationReport(query) {
  const group = query.get("group_by") || "item";
  const see = !["viewer", "cashier"].includes(roleOf());
  const tracked = items.filter((item) => item.track_stock && !item.archived_at);
  const valueOf = (item) =>
    (item.stock_on_hand_milli ?? 0) > 0 && item.cost_price_minor !== null
      ? Math.floor(((item.stock_on_hand_milli ?? 0) * item.cost_price_minor + 500) / 1000)
      : 0;
  const rows = tracked.map((item) => ({
    item_id: item.id,
    name: item.name,
    sku: item.sku ?? null,
    category: item.category ?? "",
    unit: item.unit ?? "",
    archived: false,
    on_hand_milli: item.stock_on_hand_milli ?? 0,
    unit_cost_minor: see ? item.cost_price_minor : null,
    value_minor: see ? valueOf(item) : null,
  }));
  const totals = {
    tracked_items: rows.length,
    stock_value_minor: see ? rows.reduce((sum, row) => sum + (row.value_minor ?? 0), 0) : null,
    archived_stock_value_minor: see ? 0 : null,
    archived_items_with_stock: 0,
    items_without_cost: tracked.filter((item) => (item.stock_on_hand_milli ?? 0) > 0 && item.cost_price_minor === null).length,
  };
  if (group === "category") {
    const by = new Map();
    for (const row of rows) {
      const entry = by.get(row.category) ?? {
        key: row.category, label: row.category || "Uncategorised", item_count: 0, archived_item_count: 0, value_minor: see ? 0 : null,
      };
      entry.item_count += 1;
      if (see) entry.value_minor += row.value_minor ?? 0;
      by.set(row.category, entry);
    }
    const data = [...by.values()].sort((a, b) => (b.value_minor ?? 0) - (a.value_minor ?? 0));
    return { currency: "INR", group_by: "category", ...pageOf(data, query), totals };
  }
  rows.sort((a, b) => (b.value_minor ?? 0) - (a.value_minor ?? 0) || a.name.localeCompare(b.name));
  return { currency: "INR", group_by: "item", ...pageOf(rows, query), totals };
}
function taxSummaryReport(query) {
  const summary = salesSummary(query);
  const slot = (taxable, tax) => ({
    sales_taxable_minor: taxable, sales_tax_minor: tax, returns_taxable_minor: 0, returns_tax_minor: 0, net_taxable_minor: taxable, net_tax_minor: tax,
  });
  const rates = TAX ? (summary.by_tax_rate ?? []) : [];
  const taxable = rates.reduce((sum, r) => sum + r.taxable_minor, 0);
  const tax = rates.reduce((sum, r) => sum + r.tax_minor, 0);
  return {
    currency: "INR",
    as_of: todayIso,
    date_from: summary.date_from,
    date_to: summary.date_to,
    tax: TAX ? receiptTax() : { enabled: false, label: "Tax", registration_number: "", prices_include_tax: false, default_rate: null },
    sales_count: TAX ? summary.sales_count : 0,
    returns_count: 0,
    totals: slot(taxable, tax),
    by_rate: rates.map((r) => ({ rate: r.rate, ...slot(r.taxable_minor, r.tax_minor) })),
    by_month: TAX ? [{ month: summary.date_to.slice(0, 7), ...slot(taxable, tax) }] : [],
  };
}
function dailyCloseFor(date) {
  const live = salesFixture.filter((s) => s.status !== "void" && s.entry_date === date);
  const methods = REPORT_METHODS.map((method) => {
    const paid = live.filter((s) => s.is_cash_sale && s.method === method);
    const received = paid.reduce((sum, s) => sum + s.amount_minor, 0);
    return {
      method, received_minor: received, from_sales_minor: received, from_payments_minor: 0, refunded_minor: 0,
      payments_count: paid.length, refunds_count: 0, expected_minor: received,
    };
  });
  const total = live.reduce((sum, s) => sum + s.amount_minor, 0);
  const cashSales = live.filter((s) => s.is_cash_sale).reduce((sum, s) => sum + s.amount_minor, 0);
  const close = dayCloses.get(date) ?? null;
  return {
    date,
    today: todayIso,
    is_today: date === todayIso,
    is_future: date > todayIso,
    currency: "INR",
    sales: { count: live.length, total_minor: total, cash_sales_minor: cashSales, credit_sales_minor: total - cashSales },
    returns: { count: 0, total_minor: 0 },
    voided: { count: 0, total_minor: 0 },
    methods,
    totals: { received_minor: cashSales, refunded_minor: 0, expected_minor: cashSales },
    expected_cash_minor: methods[0].expected_minor,
    locked: close?.status === "closed",
    close,
  };
}
const forbiddenRole = () => json({ detail: "Your organization role cannot perform this action" }, 403);
const csvOf = (header) => ({ status: 200, csv: `${header}\r\n` });
function reportsRoute(method, sub, query, data) {
  const role = roleOf();
  const get = method === "GET";
  const csv = query.get("format") === "csv";
  if (sub === "/reports/daily-close" && get) {
    const date = query.get("date") || todayIso;
    if (role === "cashier" && date !== todayIso) return json({ detail: "A cashier can only see today's totals" }, 403);
    return json(dailyCloseFor(date));
  }
  if (role === "cashier") return forbiddenRole();
  if (sub === "/reports/aging" && get) return csv ? csvOf("Customer,Phone,Total owed") : json(agingReport(query));
  if (sub === "/reports/sales-by" && get) return csv ? csvOf("Item,Sales") : json(salesByReport(query));
  if (sub === "/reports/stock-valuation" && get) return csv ? csvOf("Item,On hand") : json(stockValuationReport(query));
  if (sub === "/reports/tax-summary" && get) return csv ? csvOf("Section,Rate or month") : json(taxSummaryReport(query));
  if (sub === "/reports/daily-close/history" && get)
    return json(pageOf([...dayCloses.values()].sort((a, b) => b.close_date.localeCompare(a.close_date)), query));
  if (sub === "/reports/daily-close" && method === "POST") {
    if (!["owner", "admin"].includes(role)) return forbiddenRole();
    const date = data.date;
    if (dayCloses.get(date)?.status === "closed") return json({ detail: "This day is already closed" }, 409);
    if (date > todayIso) return json({ detail: "You can only close today or an earlier day" }, 422);
    const counted = data.counted ?? {};
    if (Object.keys(counted).length === 0) return json({ detail: "Enter the counted amount for at least one payment method" }, 422);
    const expected = Object.fromEntries(dailyCloseFor(date).methods.map((m) => [m.method, m.expected_minor]));
    const variance = Object.fromEntries(Object.entries(counted).map(([m, v]) => [m, v - (expected[m] ?? 0)]));
    dayCloses.set(date, {
      id: dayCloses.size + 1,
      close_date: date,
      status: "closed",
      expected,
      counted,
      variance,
      variance_total_minor: Object.values(variance).reduce((sum, v) => sum + v, 0),
      note: data.note ?? "",
      closed_by_user_id: identity.user.id,
      closed_by_name: identity.user.display_name,
      closed_at: `${date} 18:00:00`,
      reopened_by_user_id: null,
      reopened_by_name: "",
      reopened_at: null,
      reopen_reason: "",
    });
    return json(dailyCloseFor(date));
  }
  const reopen = /^\/reports\/daily-close\/(\d{4}-\d{2}-\d{2})\/reopen$/.exec(sub);
  if (reopen && method === "POST") {
    if (!["owner", "admin"].includes(role)) return forbiddenRole();
    const close = dayCloses.get(reopen[1]);
    if (!close) return json({ detail: "Resource not found" }, 404);
    if (close.status !== "closed") return json({ detail: "This day is not closed" }, 409);
    dayCloses.set(reopen[1], {
      ...close,
      status: "reopened",
      reopened_by_user_id: identity.user.id,
      reopened_by_name: identity.user.display_name,
      reopened_at: `${reopen[1]} 19:00:00`,
      reopen_reason: data.reason ?? "",
    });
    return json(dailyCloseFor(reopen[1]));
  }
  return undefined;
}
/** A write dated on a closed day is refused, like the server's day lock. */
function dayLockGate(entryDate) {
  return dayCloses.get(String(entryDate ?? "").slice(0, 10))?.status === "closed" ? json({ detail: DAY_LOCKED }, 409) : undefined;
}

// ---- document templates (ARCHITECTURE.md 10.8; backend/app/document_templates.py, routes_document_templates.py) ---------------
// The saved template library, kept in memory like the real table: `GET/POST /document-templates`, `GET/PUT/DELETE /{id}` with the
// optimistic `version`, `PUT /defaults/{kind}`, `GET /usage`, the version history (`/{id}/versions`, `/versions/{n}`, `POST
// .../restore`) and a customer's default templates (`/clients/{id}/template-defaults`). Answers and error strings are the real
// backend's. Reads need a READ role, writes owner or admin. Only a design check as strict as the app needs is made (version 2, a
// kind, a rows list, 1 to 6 columns per row); the real server's size and link checks are not repeated. POST /testing/retail-reset
// empties the library; POST /testing/template-role {role} signs the fixture user in as another role until the next reset.
// RETAIL_DOCUMENT_MODULES=1 also switches the quotes module on (invoices are on already), so the template gallery offers every kind.
const DOCUMENT_MODULES = globalThis.process?.env?.RETAIL_DOCUMENT_MODULES === "1";
if (DOCUMENT_MODULES && !modules.includes("quotes")) modules.push("quotes");
// RETAIL_LETTER_MODULES=1 switches the letters and employees modules on and serves saved letters (ARCHITECTURE.md 10.9) from
// memory: `GET/POST /letters` (multipart `metadata` + `file`), `GET/PUT/DELETE /letters/{id}` and `GET /employees`. Reads need a
// READ role, POST owner / admin / member, PUT and DELETE owner / admin. POST /testing/retail-reset forgets every letter.
const LETTER_MODULES = globalThis.process?.env?.RETAIL_LETTER_MODULES === "1";
if (LETTER_MODULES)
  for (const id of ["letters", "employees"]) if (!modules.includes(id)) modules.push(id);
const savedLetters = [];
let nextLetterId = 1;
const letterEmployees = [
  {
    id: 1,
    name: "Priya Nair",
    role: "Store manager",
    department: "Operations",
    joining_date: "2024-04-01",
    passport_number: "",
    status: "Active",
  },
];
const letterListRow = ({ body_html: body, ...row }) => ({ ...row, has_body: body ? 1 : 0 });
function lettersRoute(method, sub, query, data) {
  if (!LETTER_MODULES) return undefined;
  const role = roleOf();
  if (sub === "/employees" && method === "GET")
    return ["owner", "admin", "member", "viewer"].includes(role) ? json(letterEmployees) : forbiddenRole();
  const m = /^\/letters(?:\/(\d+))?$/.exec(sub);
  if (!m) return undefined;
  const id = m[1] ? Number(m[1]) : null;
  const readOk = ["owner", "admin", "member", "viewer"].includes(role);
  const writeOk = ["owner", "admin", "member"].includes(role);
  const manageOk = ["owner", "admin"].includes(role);
  const found = id === null ? null : savedLetters.find((row) => row.id === id);
  if (method === "GET") {
    if (!readOk) return forbiddenRole();
    if (id === null) {
      const q = String(query.get("q") ?? "").toLowerCase();
      return json(
        savedLetters
          .filter((row) => !query.get("employee_id") || String(row.employee_id) === query.get("employee_id"))
          .filter((row) => !query.get("client_id") || String(row.client_id) === query.get("client_id"))
          .filter((row) => !query.get("letter_type") || row.letter_type === query.get("letter_type"))
          .filter((row) => !q || `${row.subject} ${row.candidate_name}`.toLowerCase().includes(q))
          .map(letterListRow)
          .reverse(),
      );
    }
    return found ? json(found) : json({ detail: "Resource not found" }, 404);
  }
  if (method === "POST" && id === null) {
    if (!writeOk) return forbiddenRole();
    if (!data.__file) return json({ detail: "Letter PDF is empty" }, 422);
    const metadata = { ...data };
    delete metadata.__file;
    const row = {
      id: nextLetterId++,
      org_id: 21,
      employee_id: null,
      client_id: null,
      storage_key: `letters/${nextLetterId}.pdf`,
      created_at: new Date().toISOString(),
      updated_at: null,
      ...metadata,
    };
    savedLetters.push(row);
    return json(row, 200);
  }
  if (method === "PUT" && id !== null) {
    if (!manageOk) return forbiddenRole();
    if (!found) return json({ detail: "Resource not found" }, 404);
    const metadata = { ...data };
    delete metadata.__file;
    Object.assign(found, metadata, { updated_at: new Date().toISOString() });
    return json(found);
  }
  if (method === "DELETE" && id !== null) {
    if (!manageOk) return forbiddenRole();
    if (!found) return json({ detail: "Resource not found" }, 404);
    savedLetters.splice(savedLetters.indexOf(found), 1);
    return { status: 204 };
  }
  return json({ detail: "Method Not Allowed" }, 405);
}
const DEFAULT_ROLE = identity.organizations[0].role;
const TEMPLATE_KINDS = ["quote", "invoice", "receipt", "letter"];
const SCHEMA_KINDS = [
  "quote", "tax_invoice", "sales_receipt", "ipc_payment_app", "purchase_order", "delivery_note",
  "subcontract_agreement", "completion_certificate", "offer_letter", "noc_letter",
];
const BLOCK_TYPES = [
  "company_header", "document_title", "party_card", "key_value_grid", "rich_text_section", "dynamic_table", "waterfall_totals",
  "signature_matrix", "bank_details", "payment_terms", "text", "image", "divider", "spacer",
];
const TEMPLATE_STALE = "This template was changed elsewhere; reload it and try again";
const TEMPLATE_NAME_TAKEN = "A template with this name already exists";
const TEMPLATE_LIMIT = "You can keep up to 100 templates. Delete one to add another.";
const templates = []; // { row, versions: [{ version, name, schema, pdf_layout, size_bytes, created_at, created_by_user_id }] }
let clientTemplateDefaults = new Map(); // `${clientId}:${kind}` -> template id
const nowStamp = () => new Date().toISOString().slice(0, 19).replace("T", " ");
const templateRow = (entry) => ({
  id: entry.row.id,
  kind: entry.row.kind,
  name: entry.row.name,
  schema: entry.row.schema,
  legacy: null,
  pdf_layout: entry.row.pdf_layout,
  category: entry.row.category,
  is_default: entry.row.is_default,
  version: entry.row.version,
  created_at: entry.row.created_at,
  updated_at: entry.row.updated_at,
});
const templateList = () => {
  const rows = templates
    .map(templateRow)
    .sort((a, b) => a.kind.localeCompare(b.kind) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.id.localeCompare(b.id));
  return { data: rows, total: rows.length, limit: 100, offset: 0 };
};
const findTemplate = (id) => templates.find((entry) => entry.row.id === id);
const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();
const templateProblems = (schema) => {
  if (schema === null || typeof schema !== "object" || Array.isArray(schema)) return ["schema must be an object"];
  const problems = [];
  if (schema.version !== 2) problems.push("version must be 2");
  if (!SCHEMA_KINDS.includes(schema.kind)) problems.push(`kind must be one of ${SCHEMA_KINDS.join(", ")}`);
  if (!("rows" in schema)) problems.push("rows is required");
  else if (!Array.isArray(schema.rows)) problems.push("rows must be a list");
  else
    schema.rows.slice(0, 200).forEach((row, r) => {
      const columns = row?.columns;
      if (!Array.isArray(columns) || columns.length < 1 || columns.length > 6)
        return problems.push(`rows[${r}].columns must be a list of 1 to 6 columns`);
      columns.forEach((column, c) => {
        if (typeof column?.widthPct !== "number" || column.widthPct < 5 || column.widthPct > 100)
          problems.push(`rows[${r}].columns[${c}].widthPct must be a number from 5 to 100`);
        if (!column?.block || typeof column.block !== "object") problems.push(`rows[${r}].columns[${c}].block must be an object`);
        else if (!BLOCK_TYPES.includes(column.block.type)) problems.push(`rows[${r}].columns[${c}].block.type is not a known block type`);
      });
    });
  return problems.slice(0, 10);
};
const schemaBytes = (schema) => Buffer.byteLength(JSON.stringify(schema ?? {}));
const categoryPattern = /^[A-Za-z0-9_-]{1,40}$/;
const idPattern = /^[A-Za-z0-9_-]{1,64}$/;
/** Saves a revision of an entry (name, schema, layout) as the next version, like `_save_revision`. */
function saveRevision(entry, patch) {
  const row = entry.row;
  Object.assign(row, patch);
  row.version += 1;
  row.updated_at = nowStamp();
  entry.versions.push({
    version: row.version,
    name: row.name,
    schema: structuredClone(row.schema),
    pdf_layout: row.pdf_layout,
    size_bytes: schemaBytes(row.schema),
    created_at: row.updated_at,
    created_by_user_id: identity.user.id,
  });
  if (entry.versions.length > 50) entry.versions.splice(0, entry.versions.length - 50);
}
function clearDefault(kind, category, exceptId) {
  for (const entry of templates)
    if (entry.row.kind === kind && (entry.row.category ?? "") === (category ?? "") && entry.row.id !== exceptId) entry.row.is_default = false;
}
function templateRoute(method, sub, query, data) {
  const role = roleOf();
  const readOk = ["owner", "admin", "member", "viewer"].includes(role);
  const manageOk = ["owner", "admin"].includes(role);
  const get = method === "GET";
  const clientDefaults = /^\/clients\/(\d+)\/template-defaults$/.exec(sub);
  if (clientDefaults) {
    const clientId = Number(clientDefaults[1]);
    if (!(get ? readOk : manageOk)) return forbiddenRole();
    if (!clients.some((client) => client.id === clientId)) return json({ detail: "Resource not found" }, 404);
    if (method === "PUT") {
      if (!TEMPLATE_KINDS.includes(data?.kind)) return json({ detail: "kind must be quote, invoice or letter" }, 422);
      if (data.template_id === null) clientTemplateDefaults.delete(`${clientId}:${data.kind}`);
      else {
        const found = findTemplate(data.template_id);
        if (!found) return json({ detail: "Resource not found" }, 404);
        if (found.row.kind !== data.kind) return json({ detail: "This template is for the other document type" }, 422);
        clientTemplateDefaults.set(`${clientId}:${data.kind}`, data.template_id);
      }
    } else if (!get) return json({ detail: "Method Not Allowed" }, 405);
    return json({
      defaults: Object.fromEntries(
        TEMPLATE_KINDS.map((kind) => {
          const id = clientTemplateDefaults.get(`${clientId}:${kind}`);
          return [kind, id && findTemplate(id)?.row.kind === kind ? id : null];
        }),
      ),
    });
  }
  const m = /^\/document-templates(?:\/([^/]+))?(?:\/(versions)(?:\/(\d+))?(?:\/(restore))?)?$/.exec(sub);
  if (!m) return undefined;
  const [, id, versionsPart, versionNumber, restore] = m;
  if (get ? !readOk : !manageOk) return forbiddenRole();
  if (!id) {
    if (get) return json(templateList());
    if (method !== "POST") return json({ detail: "Method Not Allowed" }, 405);
    if (typeof data.name !== "string" || data.name.trim().length < 1 || data.name.trim().length > 60)
      return json({ detail: "name must be 1 to 60 characters" }, 422);
    if (!TEMPLATE_KINDS.includes(data.kind)) return json({ detail: "kind must be quote, invoice or letter" }, 422);
    if (data.id != null && !idPattern.test(data.id)) return json({ detail: "id is not valid" }, 422);
    if (data.category != null && !categoryPattern.test(data.category)) return json({ detail: "category is not valid" }, 422);
    const problems = templateProblems(data.schema);
    if (problems.length) return json({ detail: problems }, 422);
    if (templates.length >= 100) return json({ detail: TEMPLATE_LIMIT }, 409);
    const name = data.name.trim();
    if (templates.some((entry) => entry.row.kind === data.kind && sameName(entry.row.name, name)))
      return json({ detail: TEMPLATE_NAME_TAKEN }, 409);
    const newId = data.id || `tpl-${templates.length + 1}-${Date.now().toString(36)}`;
    if (findTemplate(newId)) return json({ detail: "A template with this id already exists" }, 409);
    const stamp = nowStamp();
    if (data.is_default) clearDefault(data.kind, data.category ?? null, newId);
    const entry = {
      row: {
        id: newId,
        kind: data.kind,
        name,
        schema: structuredClone(data.schema),
        pdf_layout: data.pdf_layout ?? null,
        category: data.category ?? null,
        is_default: Boolean(data.is_default),
        version: 1,
        created_at: stamp,
        updated_at: stamp,
      },
      versions: [],
    };
    entry.versions.push({
      version: 1,
      name,
      schema: structuredClone(entry.row.schema),
      pdf_layout: entry.row.pdf_layout,
      size_bytes: schemaBytes(entry.row.schema),
      created_at: stamp,
      created_by_user_id: identity.user.id,
    });
    templates.push(entry);
    return json(templateRow(entry));
  }
  if (id === "usage") return get ? json({ data: {} }) : json({ detail: "Method Not Allowed" }, 405);
  if (id === "defaults") return json({ detail: "Resource not found" }, 404); // `/defaults/{kind}` is answered by templateDefaultRoute
  const entry = findTemplate(id);
  if (versionsPart) {
    if (!entry) return json({ detail: "Resource not found" }, 404);
    if (!versionNumber && get)
      return json({
        data: [...entry.versions]
          .sort((a, b) => b.version - a.version)
          .map(({ version, name, pdf_layout, size_bytes, created_at, created_by_user_id }) => ({
            version,
            name,
            pdf_layout,
            size_bytes,
            created_at,
            created_by_user_id,
          })),
        total: entry.versions.length,
      });
    const target = entry.versions.find((candidate) => candidate.version === Number(versionNumber));
    if (!target) return json({ detail: "Resource not found" }, 404);
    if (get && !restore)
      return json({
        id: entry.row.id,
        kind: entry.row.kind,
        name: target.name,
        schema: target.schema,
        legacy: null,
        pdf_layout: target.pdf_layout,
        category: entry.row.category,
        is_default: entry.row.is_default,
        version: target.version,
        created_at: entry.row.created_at,
        updated_at: target.created_at,
        is_current: target.version === entry.row.version,
      });
    if (method === "POST" && restore) {
      if (data.version !== entry.row.version) return json({ detail: TEMPLATE_STALE }, 409);
      if (
        !sameName(target.name, entry.row.name) &&
        templates.some((other) => other !== entry && other.row.kind === entry.row.kind && sameName(other.row.name, target.name))
      )
        return json({ detail: TEMPLATE_NAME_TAKEN }, 409);
      saveRevision(entry, { name: target.name, schema: structuredClone(target.schema), pdf_layout: target.pdf_layout });
      return json(templateRow(entry));
    }
    return json({ detail: "Method Not Allowed" }, 405);
  }
  if (!entry) return json({ detail: "Resource not found" }, 404);
  if (get) return json(templateRow(entry));
  if (method === "DELETE") {
    const version = query.get("version");
    if (version !== null && Number(version) !== entry.row.version) return json({ detail: TEMPLATE_STALE }, 409);
    templates.splice(templates.indexOf(entry), 1);
    for (const key of [...clientTemplateDefaults.keys()]) if (clientTemplateDefaults.get(key) === id) clientTemplateDefaults.delete(key);
    return { status: 204 };
  }
  if (method === "PUT") {
    if (!Number.isInteger(data.version) || data.version < 1) return json({ detail: "version must be at least 1" }, 422);
    if (data.schema != null) {
      const problems = templateProblems(data.schema);
      if (problems.length) return json({ detail: problems }, 422);
    }
    if (data.name != null && (typeof data.name !== "string" || data.name.trim().length < 1 || data.name.trim().length > 60))
      return json({ detail: "name must be 1 to 60 characters" }, 422);
    if (entry.row.version !== data.version) return json({ detail: TEMPLATE_STALE }, 409);
    const name = data.name != null ? data.name.trim() : entry.row.name;
    if (
      !sameName(name, entry.row.name) &&
      templates.some((other) => other !== entry && other.row.kind === entry.row.kind && sameName(other.row.name, name))
    )
      return json({ detail: TEMPLATE_NAME_TAKEN }, 409);
    const patch = { name };
    if (data.schema != null) patch.schema = structuredClone(data.schema);
    if ("pdf_layout" in data) patch.pdf_layout = data.pdf_layout ?? null;
    if ("category" in data && (data.category ?? null) !== entry.row.category) {
      patch.category = data.category ?? null;
      if (entry.row.is_default) patch.is_default = false; // a default belongs to its category
    }
    saveRevision(entry, patch);
    return json(templateRow(entry));
  }
  return json({ detail: "Method Not Allowed" }, 405);
}
/** `PUT /document-templates/defaults/{kind}` with `{ template_id | null, category? }`: answers the whole library, like the server. */
function templateDefaultRoute(method, sub, data) {
  const m = /^\/document-templates\/defaults\/([^/]+)$/.exec(sub);
  if (!m || method !== "PUT") return undefined;
  if (!["owner", "admin"].includes(roleOf())) return forbiddenRole();
  const kind = m[1];
  if (!TEMPLATE_KINDS.includes(kind)) return json({ detail: "kind must be quote, invoice or letter" }, 422);
  if (data.template_id === null) clearDefault(kind, data.category ?? null);
  else {
    const entry = findTemplate(data.template_id);
    if (!entry) return json({ detail: "Resource not found" }, 404);
    if (entry.row.kind !== kind) return json({ detail: "This template is for the other document type" }, 422);
    if ("category" in data && (data.category ?? null) !== entry.row.category)
      return json({ detail: "This template is in another category" }, 422);
    clearDefault(kind, entry.row.category, entry.row.id);
    entry.row.is_default = true;
  }
  return json(templateList());
}

function route(method, path, query, data, req) {
  if (path.endsWith("/testing/retail-reset")) {
    resetState();
    templates.splice(0, templates.length);
    savedLetters.splice(0, savedLetters.length);
    clientTemplateDefaults = new Map();
    identity.organizations[0].role = DEFAULT_ROLE;
    return json({ ok: true });
  }
  if (path.endsWith("/testing/template-role") && method === "POST") {
    // Test-only: sign the fixture user in as another role (viewer, member, admin) until the next retail-reset.
    identity.organizations[0].role = String(data?.role ?? DEFAULT_ROLE);
    return json({ ok: true, role: identity.organizations[0].role });
  }
  const org = /^\/api\/v1\/organizations\/21(\/.*)?$/.exec(path);
  if (path.endsWith("/health")) return json({ ok: true });
  if (path.endsWith("/auth/login"))
    return {
      status: 200,
      headers: {
        "Set-Cookie":
          "solohq_refresh=browser-session.owner; Path=/api/v1/auth; HttpOnly; SameSite=Lax",
      },
      value: { ...identity, tokens },
    };
  if (path.endsWith("/auth/me")) return json(identity);
  if (path.endsWith("/auth/refresh")) {
    const cookie = req.headers.cookie ?? "";
    if (!cookie.includes("solohq_refresh=browser-session.owner")) {
      return json({ detail: "Invalid refresh token" }, 401);
    }
    return json({ tokens });
  }
  if (path.endsWith("/auth/logout"))
    return {
      status: 204,
      headers: {
        "Set-Cookie":
          "solohq_refresh=; Path=/api/v1/auth; HttpOnly; Max-Age=0; SameSite=Lax",
      },
    };
  if (path.endsWith("/deleted-organizations")) return json([]);
  if (!org) return json({ detail: "Missing fixture" }, 404);
  const sub = org[1] ?? "";
  const get = method === "GET";
  if (sub.startsWith("/reports/")) {
    const found = reportsRoute(method, sub, query, data);
    if (found) return found;
  }
  const templated = templateDefaultRoute(method, sub, data) ?? templateRoute(method, sub, query, data);
  if (templated) return templated;
  const lettered = lettersRoute(method, sub, query, data);
  if (lettered) return lettered;
  if (sub === "" && method === "PUT" && data?.meta_json && typeof data.meta_json === "object" && !Array.isArray(data.meta_json)) {
    // The document template library lives in meta_json (Settings > Branding > Document templates); kept until the server restarts.
    organization.meta_json = data.meta_json;
  }
  if (sub === "" && method === "PUT" && CREDIT_POLICY) {
    // The credit policy and the three bill number prefixes are kept in memory; a field not sent keeps its value.
    if (["off", "warn", "block"].includes(data?.credit_limit_policy)) organization.credit_limit_policy = data.credit_limit_policy;
    for (const key of ["account_sale_prefix", "account_receipt_prefix", "account_return_prefix"])
      if (typeof data?.[key] === "string" && data[key] !== "") organization[key] = data[key];
  }
  if (sub === "" && method === "PUT" && TAX) {
    // Only the four sales tax settings are kept (in memory, until the server restarts); a field not sent keeps its value.
    for (const key of [
      "account_sales_tax_enabled",
      "account_sales_prices_include_tax",
      "account_sales_tax_rate",
      "account_sales_tax_label",
    ])
      if (key in data && (data[key] !== null || key === "account_sales_tax_rate")) organization[key] = data[key];
    organization.account_sales_default_tax_rate = organization.account_sales_tax_rate ?? 18;
    return json(organization);
  }
  if (sub === "" && method === "PUT") {
    if (typeof data?.timezone === "string") organization.timezone = data.timezone;
    return json(organization);
  }
  if (sub === "") return json(organization);
  // Members of every role (the Team screen's role picker lists Cashier); changes are not persisted.
  if (sub === "/members" && get)
    return json(
      ["owner", "admin", "member", "cashier", "viewer"].map((role, index) => ({
        user_id: 7 + index,
        username: role,
        display_name: `${role[0].toUpperCase()}${role.slice(1)} Person`,
        email: `${role}@example.test`,
        role,
        joined_at: "2026-01-01T00:00:00Z",
      })),
    );
  if (sub === "/tax-rates" && get) return json(taxRates);
  if (sub === "/modules") return json(modules);
  // No invoices: the retail dashboard leaves its Invoices card out when there are none.
  if (sub === "/dashboard" && get)
    return json({
      stats: { employees: 0, quotes: 0, invoices: 0 },
      total_expenses_minor: 0,
      by_currency: [],
      projects_profitability: [],
      upcoming_retentions: [],
      recent_documents: [],
    });
  if (sub === "/clients/search" && get) {
    const q = (query.get("q") ?? "").trim().toLowerCase();
    const id = query.get("id");
    const exactName = query.get("exact_name")?.trim().toLowerCase();
    const ids = query.get("ids")?.split(",");
    const status = query.get("status");
    const includeArchived = query.get("include_archived") === "true";
    const archived = query.get("archived") === "true";
    const matching = clients.filter((client) =>
      (query.get("exclude_walk_in") !== "true" || client.meta_json?.walk_in !== true) &&
      (!id || String(client.id) === id) && (!ids || ids.includes(String(client.id))) &&
      (!exactName || [client.name, client.meta_json?.display_name].some((value) => String(value ?? "").trim().toLowerCase() === exactName)) &&
      (!status || client.status === status) && (includeArchived || !!client.archived_at === archived) &&
      (!q || [client.name, client.contact_name, client.email, client.phone, client.status, client.meta_json?.display_name].some((value) => String(value ?? "").toLowerCase().includes(q))),
    );
    const limit = Math.min(100, Math.max(1, Number(query.get("limit")) || 25));
    const offset = Math.max(0, Number(query.get("offset")) || 0);
    return json({ data: matching.slice(offset, offset + limit), total: matching.length, limit, offset });
  }
  if (sub === "/clients" && get) return json(clients);
  // One customer's overview (the statement and the sale dialog read credit days from it).
  const clientOverview = /^\/clients\/(\d+)\/overview$/.exec(sub);
  if (clientOverview && get) {
    const found = clients.find((c) => c.id === Number(clientOverview[1]));
    return found
      ? json({ client: found, projects: [], documents: [] })
      : json({ detail: "Resource not found" }, 404);
  }
  const exported = exportRoute(method, sub);
  if (exported) return exported;
  const priced = priceListRoute(method, sub, query, data);
  if (priced) return priced;
  if (sub === "/items/categories") return json([...new Set(items.map((i) => i.category))].sort());
  if (sub === "/items/suggest-sku" && get) return json({ sku: suggestSku(query.get("category")) });
  if (sub === "/items/import" && method === "POST") return itemImport(data);
  const written = itemWriteRoute(method, sub, data);
  if (written) return written;
  if (sub === "/items" && get) return json(itemList(query));
  const itemId = /^\/items\/(\d+)$/.exec(sub);
  if (itemId && get) {
    const found = items.find((item) => item.id === Number(itemId[1]));
    return found ? json(resolvePrice(found, query)) : json({ detail: "Not found" }, 404);
  }
  if (sub === "/stock/summary") return json(stockSummary());
  if (sub === "/stock-movements" && get) return json(wire("stock-movements"));
  if (sub === "/stock-movements" && method === "POST") return recordMovement(data);
  // Invoice payments: this organization has none, so Payments received lists customer account payments only.
  if (sub === "/payments" && get) return json([]);
  if (sub === "/customer-accounts/payments" && get) return json(accountPaymentList(query));
  if (sub === "/goods-ledger/summary") return json(wire("goods-summary"));
  if (sub === "/goods-ledger" && get) return json(wire("goods-list"));
  if (sub === "/sales/summary" && get) return json(salesSummary(query));
  if (sub === "/sales" && get) return json(salesList(query));
  const saleId = /^\/sales\/(\d+)$/.exec(sub);
  if (saleId && get) {
    const found = saleDetail(Number(saleId[1]));
    return found ? json(found) : json({ detail: "Resource not found" }, 404);
  }
  if (sub === "/customer-accounts/import" && method === "POST") return customerImport(data);
  if (sub === "/customer-accounts" && get) return json(accountList(query));
  if (/^\/customer-accounts\/entries\/\d+\/void$/.test(sub))
    return json(wire("accounts-void"));
  if (sub === "/customer-accounts/overview") return json(overview());
  if (sub === "/customer-accounts/walk-in")
    return json({ client_id: walkIn.id, name: walkIn.name });
  const account = /^\/customer-accounts\/(\d+)\/(\w[\w-]*)$/.exec(sub);
  if (account) {
    const [, id, what] = account;
    if (what === "statement" && get) return json(statement(Number(id)));
    if (what === "settlement-preview") {
      const amount = Number(query.get("amount_minor") ?? 0);
      return json({ ...wire("accounts-preview"), amount_minor: amount });
    }
    if (what === "credit-check" && get && CREDIT_POLICY)
      return json(creditCheck(Number(id), Number(query.get("amount_minor") ?? 0)));
    if (what === "credit-terms" && method === "PUT" && CREDIT_POLICY) {
      if (Number(id) === walkIn.id) return json({ detail: "The walk-in customer has no credit terms" }, 422);
      const now = creditTerms.get(Number(id)) ?? { credit_days: null, credit_limit_minor: null };
      for (const key of ["credit_days", "credit_limit_minor"]) if (key in data) now[key] = data[key];
      creditTerms.set(Number(id), now);
      return json(creditView(Number(id)));
    }
    if (method === "POST" && ["sales", "payments", "returns", "opening-balance", "adjustments", "refunds"].includes(what)) {
      const locked = dayLockGate(data.entry_date);
      if (locked) return locked;
    }
    if (what === "sales") {
      const gate = creditGate(Number(id), data);
      if (gate?.blocked) return json({ detail: CREDIT_OVER }, 409);
      // A cash sale (paid now) also lists its payment under Payments received.
      if (data.paid_now_minor > 0)
        recordAccountPayment(Number(id), data.paid_now_minor, data.method, data.entry_date, "", 5);
      if (TAX) return json({ ...taxedSaleResponse(Number(id), data), ...(gate?.warning ? { credit_warning: gate.warning } : {}) }, 201);
      return json(
        {
          ...(data.paid_now_minor > 0 ? wire("accounts-sale-cash") : wire("accounts-sale")),
          ...(gate?.warning ? { credit_warning: gate.warning } : {}),
        },
        201,
      );
    }
    if (what === "payments" && method === "POST") {
      const row = recordAccountPayment(Number(id), data.amount_minor, data.method, data.entry_date, data.note);
      return json(
        {
          ...wire("accounts-payment"),
          client_id: row.client_id,
          amount_minor: row.amount_minor,
          method: row.method,
          entry_date: row.entry_date,
          reference_no: row.reference_no,
          note: row.note,
        },
        201,
      );
    }
    if (what === "returns")
      return json(
        data.refund_now ? wire("accounts-return-refund") : wire("accounts-return"),
        201,
      );
    if (what === "opening-balance") return json(wire("accounts-opening"), 201);
    if (what === "adjustments") return json(wire("accounts-adjustment"), 201);
    if (what === "refunds") return json(wire("accounts-refund"), 201);
  }
  return json({ detail: `Missing fixture for ${method} ${path}` }, 404);
}

createServer(async (req, res) => {
  const origin = req.headers.origin ?? "*";
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Access-Control-Allow-Credentials", "true");
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Headers", "Authorization,Content-Type,Idempotency-Key,X-Requested-With");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,DELETE,OPTIONS");
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const parts = [];
  for await (const part of req) parts.push(part);
  const body = Buffer.concat(parts);
  let data = {};
  if (req.headers["content-type"]?.includes("application/json") && body.length) {
    try {
      data = JSON.parse(body.toString());
    } catch {
      data = {};
    }
  } else if (req.headers["content-type"]?.includes("multipart/form-data") && body.length) {
    // A letter upload: the `metadata` part is JSON; only the presence of the `file` part matters here.
    const boundary = /boundary=([^;]+)/.exec(req.headers["content-type"])?.[1]?.replace(/^"|"$/g, "");
    try {
      const parts = body.toString("utf8").split(`--${boundary}`);
      const metadata = parts.find((part) => /name="metadata"/.test(part));
      data = {
        ...JSON.parse(metadata.slice(metadata.indexOf("\r\n\r\n") + 4).replace(/\r\n$/, "")),
        __file: parts.some((part) => /name="file"/.test(part)),
      };
    } catch {
      data = {};
    }
  }
  const result = route(req.method ?? "GET", url.pathname, url.searchParams, data, req);
  for (const [k, v] of Object.entries(result.headers ?? {})) {
    res.setHeader(k, v);
  }
  res.statusCode = result.status ?? 200;
  if (result.status === 204) {
    res.end();
    return;
  }
  if (result.csv !== undefined) {
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="export.csv"');
    res.end(`\ufeff${result.csv}`);
    return;
  }
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(result.value ?? {}));
}).listen(PORT, "127.0.0.1");
