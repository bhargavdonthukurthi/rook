import { delay, http, HttpResponse, type JsonBodyType } from "msw";
import { coreOrg } from "./core-fixtures";
import { base, server } from "./identity-fixtures";

/**
 * Wire-format fixtures for Reports and the daily close (docs/retail-api-contract.md, "Reports and day close"): the shapes are
 * the contract's, field for field. The organization is KWD (three decimals), so 5500 minor units is "5.500". "Today" in these
 * fixtures is 2026-10-30 (tests freeze the clock there). The daily close is stateful: closing and reopening change what the
 * next request answers, like the server.
 */
export const reportsOrg = { ...coreOrg, business_type: "retail" };
export const reportsModules = [
  "dashboard",
  "clients",
  "customer_accounts",
  "sales",
  "inventory",
];
export const REPORTS_TODAY = "2026-10-30";

type Row = Record<string, unknown>;

/* ---------------------------------------------------------------- aging */
const buckets = (patch: Partial<Record<string, number>> = {}) => ({
  not_due: 0,
  days_1_30: 0,
  days_31_60: 0,
  days_61_90: 0,
  over_90: 0,
  ...patch,
});
export const agingRows: Row[] = [
  {
    client_id: 6,
    name: "Ravi Stores",
    phone: "555",
    buckets: buckets({ not_due: 2000, days_1_30: 7000, over_90: 12000 }),
    total_minor: 21000,
    oldest_days_past_due: 120,
  },
  {
    client_id: 4,
    name: "Short Client",
    phone: "123",
    buckets: buckets({ days_31_60: 4500 }),
    total_minor: 4500,
    oldest_days_past_due: 45,
  },
  {
    client_id: 9,
    name: "Fresh Account",
    phone: "",
    buckets: buckets({ not_due: 1500 }),
    total_minor: 1500,
    oldest_days_past_due: null,
  },
];
const bucketKeys = ["not_due", "days_1_30", "days_31_60", "days_61_90", "over_90"] as const;

/** The aging answer for a URL: the bucket and search filters and the paging are applied like the server does. */
export function agingFor(url: URL): Row {
  const q = (url.searchParams.get("q") ?? "").toLowerCase();
  const bucket = url.searchParams.get("bucket");
  const limit = Number(url.searchParams.get("limit") ?? 50);
  const offset = Number(url.searchParams.get("offset") ?? 0);
  const kept = agingRows.filter((row) => {
    if (q && !String(row.name).toLowerCase().includes(q)) return false;
    return !bucket || (row.buckets as Record<string, number>)[bucket]! > 0;
  });
  const totals: Record<string, number> = { ...buckets(), total_minor: 0, customers: kept.length };
  for (const row of kept) {
    for (const key of bucketKeys) totals[key]! += (row.buckets as Record<string, number>)[key]!;
    totals.total_minor! += row.total_minor as number;
  }
  return {
    currency: "KWD",
    as_of: url.searchParams.get("as_of") ?? REPORTS_TODAY,
    other_currency_count: 0,
    data: kept.slice(offset, offset + limit),
    total: kept.length,
    limit,
    offset,
    totals,
  };
}

/* ------------------------------------------------------------ sales by */
const by = (patch: Row): Row => ({
  quantity: null,
  tax_minor: 0,
  known_cost_revenue_minor: null,
  cost_minor: null,
  margin_minor: null,
  ...patch,
});
const itemRows: Row[] = [
  by({ key: "11", label: "Rice 5kg", count: 3, quantity: 6, revenue_minor: 18000, total_minor: 18000, known_cost_revenue_minor: 18000, cost_minor: 12000, margin_minor: 6000, share_percent: 60.0 }),
  by({ key: "d:oil 1l", label: "Oil 1L", count: 2, quantity: 2.5, revenue_minor: 7500, total_minor: 7500, share_percent: 25.0 }),
  by({ key: "none", label: "Sales without items", count: 1, revenue_minor: 4500, total_minor: 4500, share_percent: 15.0 }),
];
const customerRows: Row[] = [
  by({ key: "6", label: "Ravi Stores", count: 4, revenue_minor: 20000, total_minor: 20000, share_percent: 66.7 }),
  by({ key: "4", label: "Short Client", count: 2, revenue_minor: 10000, total_minor: 10000, share_percent: 33.3 }),
];
const dayRows: Row[] = ["2026-10-28", "2026-10-29", "2026-10-30"].map((day, index) =>
  by({ key: day, label: day, count: index, revenue_minor: index * 10000, total_minor: index * 10000, share_percent: index * 33.3 }),
);
const taxedItemRows: Row[] = [
  by({ key: "11", label: "Rice 5kg", count: 3, quantity: 6, revenue_minor: 18000, tax_minor: 1800, total_minor: 19800, known_cost_revenue_minor: 18000, cost_minor: 12000, margin_minor: 6000, share_percent: 100 }),
];
const total = (rows: Row[], extra: Row = {}): Row => ({
  key: "total",
  label: "Total",
  count: 6,
  quantity: null,
  revenue_minor: rows.reduce((sum, row) => sum + (row.revenue_minor as number), 0),
  tax_minor: rows.reduce((sum, row) => sum + (row.tax_minor as number), 0),
  total_minor: rows.reduce((sum, row) => sum + (row.total_minor as number), 0),
  known_cost_revenue_minor: null,
  cost_minor: null,
  margin_minor: null,
  share_percent: 100,
  ...extra,
});

export type ReportsServe = {
  /** Role-style switches the server applies: cost is hidden from a viewer. */
  hideCost?: boolean;
  taxed?: boolean;
  /** Replace one answer. */
  aging?: (url: URL) => JsonBodyType;
  salesBy?: (url: URL) => JsonBodyType;
  stock?: (url: URL) => JsonBodyType;
  tax?: (url: URL) => JsonBodyType;
  history?: (url: URL) => JsonBodyType;
  failAging?: boolean;
  failTax?: boolean;
  /** Payments and refunds of a day whose method is none of the four (`unclassified_count` / `totals.unclassified_minor`). */
  unclassified?: { count: number; minor: number };
  /** Milliseconds the daily close takes to answer for any day other than today. */
  slowOtherDays?: number;
};

export function salesByFor(url: URL, options: ReportsServe = {}): Row {
  const group = url.searchParams.get("group_by") ?? "item";
  const rows =
    group === "customer" ? customerRows : group === "day" ? dayRows : options.taxed ? taxedItemRows : itemRows;
  const strip = (row: Row): Row =>
    options.hideCost ? { ...row, known_cost_revenue_minor: null, cost_minor: null, margin_minor: null } : row;
  const margin =
    group === "item" && !options.hideCost
      ? { known_cost_revenue_minor: 18000, cost_minor: 12000, margin_minor: 6000 }
      : {};
  return {
    currency: "KWD",
    group_by: group,
    date_from: url.searchParams.get("date_from") ?? "2026-10-01",
    date_to: url.searchParams.get("date_to") ?? REPORTS_TODAY,
    other_currency_count: 0,
    data: rows.map(strip),
    total: rows.length,
    limit: Number(url.searchParams.get("limit") ?? 50),
    totals: total(rows, margin),
  };
}

/* ---------------------------------------------------------- stock value */
const stockItems: Row[] = [
  { item_id: 11, name: "Rice 5kg", sku: "RICE-5", category: "Grocery", unit: "pcs", archived: false, on_hand_milli: 12500, unit_cost_minor: 2000, value_minor: 25000 },
  { item_id: 12, name: "Oil 1L", sku: null, category: "", unit: "l", archived: false, on_hand_milli: 4000, unit_cost_minor: null, value_minor: null },
  { item_id: 13, name: "Old tin", sku: "TIN", category: "Retired", unit: "pcs", archived: true, on_hand_milli: 1000, unit_cost_minor: 500, value_minor: 500 },
];
export function stockFor(url: URL, options: ReportsServe = {}): Row {
  const group = url.searchParams.get("group_by") ?? "item";
  const hide = options.hideCost === true;
  const totals = {
    tracked_items: 2,
    stock_value_minor: hide ? null : 25500,
    archived_stock_value_minor: hide ? null : 500,
    archived_items_with_stock: 1,
    items_without_cost: 1,
  };
  const limit = Number(url.searchParams.get("limit") ?? 50);
  const offset = Number(url.searchParams.get("offset") ?? 0);
  if (group === "category")
    return {
      currency: "KWD", group_by: "category", total: 3, limit, offset, totals,
      data: [
        { key: "Grocery", label: "Grocery", item_count: 1, archived_item_count: 0, value_minor: hide ? null : 25000 },
        { key: "Retired", label: "Retired", item_count: 1, archived_item_count: 1, value_minor: hide ? null : 500 },
        { key: "", label: "Uncategorised", item_count: 1, archived_item_count: 0, value_minor: hide ? null : 0 },
      ],
    };
  return {
    currency: "KWD", group_by: "item", total: stockItems.length, limit, offset, totals,
    data: stockItems.slice(offset, offset + limit).map((row) => (hide ? { ...row, unit_cost_minor: null, value_minor: null } : row)),
  };
}

/* ------------------------------------------------------------------ tax */
const slot = (patch: Partial<Record<string, number>> = {}) => ({
  sales_taxable_minor: 0, sales_tax_minor: 0, returns_taxable_minor: 0, returns_tax_minor: 0, net_taxable_minor: 0, net_tax_minor: 0, ...patch,
});
export const taxOn = {
  currency: "KWD",
  as_of: REPORTS_TODAY,
  date_from: "2026-10-01",
  date_to: REPORTS_TODAY,
  tax: { enabled: true, label: "GST", registration_number: "GSTIN-9", prices_include_tax: false, default_rate: 10 },
  sales_count: 5,
  returns_count: 1,
  totals: slot({ sales_taxable_minor: 40000, sales_tax_minor: 3000, returns_taxable_minor: 5000, returns_tax_minor: 500, net_taxable_minor: 35000, net_tax_minor: 2500 }),
  by_rate: [
    { rate: 5, ...slot({ sales_taxable_minor: 10000, sales_tax_minor: 500, net_taxable_minor: 10000, net_tax_minor: 500 }) },
    { rate: 10, ...slot({ sales_taxable_minor: 30000, sales_tax_minor: 2500, returns_taxable_minor: 5000, returns_tax_minor: 500, net_taxable_minor: 25000, net_tax_minor: 2000 }) },
  ],
  by_month: [
    { month: "2026-09", ...slot({ sales_taxable_minor: 10000, sales_tax_minor: 1000, net_taxable_minor: 10000, net_tax_minor: 1000 }) },
    { month: "2026-10", ...slot({ sales_taxable_minor: 30000, sales_tax_minor: 2000, returns_taxable_minor: 5000, returns_tax_minor: 500, net_taxable_minor: 25000, net_tax_minor: 1500 }) },
  ],
};
export const taxOff = {
  ...taxOn,
  tax: { enabled: false, label: "Tax", registration_number: "", prices_include_tax: false, default_rate: null },
  sales_count: 0,
  returns_count: 0,
  totals: slot(),
  by_rate: [],
  by_month: [],
};

/* ---------------------------------------------------------- daily close */
type Close = Row;
const METHODS = ["cash", "upi", "card", "bank"] as const;
/** What happened on the scripted day: cash 700 taken (600 at sale), 200 paid back, UPI 650. Expected cash 500. */
function figures(date: string): Row {
  const quiet = date !== REPORTS_TODAY && date !== "2026-10-29";
  const row = (method: string, received: number, fromSales: number, refunded: number): Row => ({
    method,
    received_minor: received,
    from_sales_minor: fromSales,
    from_payments_minor: received - fromSales,
    refunded_minor: refunded,
    payments_count: received > 0 ? 2 : 0,
    refunds_count: refunded > 0 ? 1 : 0,
    expected_minor: received - refunded,
  });
  const methods = quiet
    ? METHODS.map((m) => row(m, 0, 0, 0))
    : [row("cash", 700, 600, 200), row("upi", 650, 400, 0), row("card", 0, 0, 0), row("bank", 0, 0, 0)];
  const received = quiet ? 0 : 1350;
  return {
    sales: quiet
      ? { count: 0, total_minor: 0, cash_sales_minor: 0, credit_sales_minor: 0 }
      : { count: 3, total_minor: 2000, cash_sales_minor: 1000, credit_sales_minor: 1000 },
    returns: quiet ? { count: 0, total_minor: 0 } : { count: 1, total_minor: 200 },
    voided: quiet ? { count: 0, total_minor: 0 } : { count: 2, total_minor: 450 },
    methods,
    totals: { received_minor: received, refunded_minor: quiet ? 0 : 200, expected_minor: quiet ? 0 : 1150, unclassified_minor: 0 },
    unclassified_count: 0,
    expected_cash_minor: quiet ? 0 : 500,
  };
}

export type CloseRequest = { date: string; counted: Record<string, number>; note?: string };
export type ReopenRequest = { date: string; reason: string };
export type ReportsRequests = {
  aging: URL[];
  salesBy: URL[];
  stock: URL[];
  tax: URL[];
  daily: URL[];
  history: URL[];
  closes: CloseRequest[];
  reopens: ReopenRequest[];
  /** Every Idempotency-Key header of a close or reopen request. */
  keys: (string | null)[];
};

export const emptyReportsRequests = (): ReportsRequests => ({
  aging: [], salesBy: [], stock: [], tax: [], daily: [], history: [], closes: [], reopens: [], keys: [],
});

/** A close record that is already there (the server's, for a day closed earlier). */
export function closedRecord(date: string, patch: Row = {}): Close {
  return {
    id: 1,
    close_date: date,
    status: "closed",
    expected: { cash: 500, upi: 650, card: 0, bank: 0 },
    counted: { cash: 480, upi: 650 },
    variance: { cash: -20, upi: 0 },
    variance_total_minor: -20,
    note: "Drawer was short",
    closed_by_user_id: 7,
    closed_by_name: "Asha Owner",
    closed_at: `${date} 17:30:00`,
    reopened_by_user_id: null,
    reopened_by_name: "",
    reopened_at: null,
    reopen_reason: "",
    ...patch,
  };
}

const problem = (status: number, detail: string) => HttpResponse.json({ detail }, { status });

/**
 * Serves every report route. The daily close is stateful: `closes` holds the records by day (seed it with
 * `closedRecord`), POST closes a day (409 `This day is already closed` the second time) and reopen marks it reopened.
 */
export function serveReports(
  options: ReportsServe = {},
  requests: ReportsRequests = emptyReportsRequests(),
  closes: Map<string, Close> = new Map(),
) {
  const orgs = `${base}/organizations/:id/reports`;
  const day = (date: string): Row => {
    const close = closes.get(date) ?? null;
    return {
      date,
      today: REPORTS_TODAY,
      is_today: date === REPORTS_TODAY,
      is_future: date > REPORTS_TODAY,
      currency: "KWD",
      ...figures(date),
      locked: close?.status === "closed",
      close,
    };
  };
  server.use(
    http.get(`${orgs}/aging`, ({ request }) => {
      const url = new URL(request.url);
      requests.aging.push(url);
      if (options.failAging) return problem(500, "boom");
      return HttpResponse.json(options.aging ? options.aging(url) : (agingFor(url) as JsonBodyType));
    }),
    http.get(`${orgs}/sales-by`, ({ request }) => {
      const url = new URL(request.url);
      requests.salesBy.push(url);
      return HttpResponse.json(options.salesBy ? options.salesBy(url) : (salesByFor(url, options) as JsonBodyType));
    }),
    http.get(`${orgs}/stock-valuation`, ({ request }) => {
      const url = new URL(request.url);
      requests.stock.push(url);
      return HttpResponse.json(options.stock ? options.stock(url) : (stockFor(url, options) as JsonBodyType));
    }),
    http.get(`${orgs}/tax-summary`, ({ request }) => {
      const url = new URL(request.url);
      requests.tax.push(url);
      if (options.failTax) return problem(500, "boom");
      return HttpResponse.json(options.tax ? options.tax(url) : (taxOn as JsonBodyType));
    }),
    http.get(`${base}/organizations/:id/operating-expenses`, () =>
      HttpResponse.json([]),
    ),
    http.post(`${base}/organizations/:id/operating-expenses`, async ({ request, params }) => {
      const body = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json(
        {
          id: 901,
          org_id: Number(params.id),
          source: String(body.source ?? "day_close"),
          category: String(body.category ?? "other"),
          amount_minor: Number(body.amount_minor ?? 0),
          currency: "KWD",
          expense_date: String(body.expense_date ?? REPORTS_TODAY),
          payment_method: String(body.payment_method ?? "cash"),
          vehicle: String(body.vehicle ?? ""),
          staff: String(body.staff ?? ""),
          note: String(body.note ?? ""),
          status: "POSTED",
          created_at: `${REPORTS_TODAY} 10:00:00`,
        },
        { status: 201 },
      );
    }),
    http.delete(`${base}/organizations/:id/operating-expenses/:expId`, () =>
      new HttpResponse(null, { status: 204 }),
    ),
    http.get(`${orgs}/daily-close/history`, ({ request }) => {
      const url = new URL(request.url);
      requests.history.push(url);
      if (options.history) return HttpResponse.json(options.history(url));
      const data = [...closes.values()].sort((a, b) => String(b.close_date).localeCompare(String(a.close_date)));
      // Paged like the server: limit (default 50) and offset.
      const limit = Number(url.searchParams.get("limit") ?? 50);
      const offset = Number(url.searchParams.get("offset") ?? 0);
      return HttpResponse.json({ data: data.slice(offset, offset + limit), total: data.length, limit, offset });
    }),
    http.get(`${orgs}/daily-close`, async ({ request }) => {
      const url = new URL(request.url);
      requests.daily.push(url);
      const date = url.searchParams.get("date") ?? REPORTS_TODAY;
      if (options.slowOtherDays && date !== REPORTS_TODAY) await delay(options.slowOtherDays);
      const answer = day(date);
      if (options.unclassified)
        Object.assign(answer, {
          unclassified_count: options.unclassified.count,
          totals: { ...(answer.totals as Row), unclassified_minor: options.unclassified.minor },
        });
      return HttpResponse.json(answer as JsonBodyType);
    }),
    http.post(`${orgs}/daily-close/:date/reopen`, async ({ request, params }) => {
      const body = (await request.json()) as { reason: string };
      const date = String(params.date);
      requests.reopens.push({ date, reason: body.reason });
      requests.keys.push(request.headers.get("Idempotency-Key"));
      const close = closes.get(date);
      if (!close) return problem(404, "Resource not found");
      if (close.status !== "closed") return problem(409, "This day is not closed");
      closes.set(date, { ...close, status: "reopened", reopened_by_user_id: 7, reopened_by_name: "Asha Owner", reopened_at: `${date} 18:00:00`, reopen_reason: body.reason });
      return HttpResponse.json(day(date) as JsonBodyType);
    }),
    http.post(`${orgs}/daily-close`, async ({ request }) => {
      const body = (await request.json()) as CloseRequest;
      requests.closes.push(body);
      requests.keys.push(request.headers.get("Idempotency-Key"));
      if (closes.get(body.date)?.status === "closed") return problem(409, "This day is already closed");
      if (body.date > REPORTS_TODAY) return problem(422, "You can only close today or an earlier day");
      const expected = Object.fromEntries(
        (figures(body.date).methods as Row[]).map((m) => [m.method as string, m.expected_minor as number]),
      );
      const variance = Object.fromEntries(Object.entries(body.counted).map(([m, v]) => [m, v - (expected[m] ?? 0)]));
      closes.set(body.date, closedRecord(body.date, {
        id: closes.size + 1,
        expected,
        counted: body.counted,
        variance,
        variance_total_minor: Object.values(variance).reduce((sum, v) => sum + v, 0),
        note: body.note ?? "",
      }));
      return HttpResponse.json(day(body.date) as JsonBodyType);
    }),
  );
  return { requests, closes };
}
