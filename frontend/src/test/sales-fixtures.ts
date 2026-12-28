import { http, HttpResponse, type JsonBodyType } from "msw";
import { coreOrg } from "./core-fixtures";
import { base, server } from "./identity-fixtures";

/**
 * Wire-format fixtures for the Sales register (docs/retail-api-contract.md, section "Sales"): the shapes are the
 * contract's, field for field. The organization is KWD (three decimals), so 5500 minor units is "5.500". "Today" in
 * these fixtures is 2026-10-30 (tests freeze the clock there).
 */
export const salesOrg = { ...coreOrg, business_type: "retail" };
export const salesModules = [
  "dashboard",
  "clients",
  "customer_accounts",
  "sales",
];
export const SALES_TODAY = "2026-10-30";

type Row = Record<string, unknown>;

const row = (patch: Row): Row => ({
  due_date: null,
  currency: "KWD",
  overdue: false,
  is_cash_sale: false,
  method: null,
  note: "",
  created_by_user_id: 7,
  ...patch,
});

/** A cash sale paid in full by UPI: status paid. */
export const cashSaleRow = row({
  id: 12,
  reference_no: "S-000012",
  client_id: 4,
  client_name: "Short Client",
  entry_date: "2026-10-30",
  due_date: "2026-10-30",
  amount_minor: 5500,
  settled_minor: 5500,
  remaining_minor: 0,
  status: "paid",
  is_cash_sale: true,
  method: "upi",
  line_count: 2,
  items_summary: "Rice 5kg, Oil 1L",
});
/** Older credit sale, part paid and past its due date. */
export const partlyPaidRow = row({
  id: 11,
  reference_no: "S-000011",
  client_id: 6,
  client_name: "Ravi Stores",
  entry_date: "2026-10-20",
  due_date: "2026-10-25",
  amount_minor: 13000,
  settled_minor: 6000,
  remaining_minor: 7000,
  status: "partly_paid",
  overdue: true,
  line_count: 3,
  items_summary: "Widget, Bag +1 more",
});
export const unpaidRow = row({
  id: 10,
  reference_no: "S-000010",
  client_id: 6,
  client_name: "Ravi Stores",
  entry_date: "2026-10-28",
  due_date: "2026-11-27",
  amount_minor: 9990,
  settled_minor: 0,
  remaining_minor: 9990,
  status: "unpaid",
  line_count: 0,
  items_summary: "",
});
export const voidRow = row({
  id: 9,
  reference_no: "S-000009",
  client_id: 4,
  client_name: "Short Client",
  entry_date: "2026-10-27",
  amount_minor: 2000,
  settled_minor: 0,
  remaining_minor: 0,
  status: "void",
  line_count: 1,
  items_summary: "Soap",
});
export const saleRows: Row[] = [cashSaleRow, unpaidRow, partlyPaidRow, voidRow];

export function salesPage(
  data: Row[] = saleRows,
  patch: { total?: number; limit?: number; offset?: number } = {},
) {
  return {
    data,
    total: patch.total ?? data.length,
    limit: patch.limit ?? 50,
    offset: patch.offset ?? 0,
  };
}

export const salesSummary = {
  currency: "KWD",
  as_of: SALES_TODAY,
  date_from: "2026-10-01",
  date_to: SALES_TODAY,
  sales_count: 3,
  sales_total_minor: 28490,
  average_sale_minor: 9497,
  paid_minor: 11500,
  credit_minor: 16990,
  cash_sales_total_minor: 5500,
  credit_sales_total_minor: 22990,
  voided_count: 1,
  other_currency_count: 0,
  by_day: [
    { date: "2026-10-28", count: 1, total_minor: 9990 },
    { date: "2026-10-29", count: 0, total_minor: 0 },
    { date: "2026-10-30", count: 2, total_minor: 18500 },
  ],
  by_method: [{ method: "upi", count: 1, total_minor: 5500 }],
  top_items: {
    by_revenue: [
      { item_id: 5, name: "Widget", quantity: 3.0, revenue_minor: 15000 },
      { item_id: null, name: "Bag", quantity: 5.0, revenue_minor: 5000 },
    ],
    by_quantity: [
      { item_id: null, name: "Bag", quantity: 5.0, revenue_minor: 5000 },
      { item_id: 5, name: "Widget", quantity: 3.0, revenue_minor: 15000 },
    ],
  },
  top_customers: [
    { client_id: 6, name: "Ravi Stores", sales_count: 2, sales_total_minor: 22990 },
    { client_id: 4, name: "Short Client", sales_count: 1, sales_total_minor: 5500 },
  ],
  margin: {
    known_cost_revenue_minor: 15000,
    known_cost_cogs_minor: 9000,
    margin_minor: 6000,
    coverage_percent: 52.7,
  },
  today: { date: SALES_TODAY, sales_count: 1, sales_total_minor: 5500 },
  month_to_date: {
    date_from: "2026-10-01",
    date_to: SALES_TODAY,
    sales_count: 3,
    sales_total_minor: 28490,
  },
};

/** A summary with nothing sold: every list empty, every figure zero. */
export const emptySummary = {
  ...salesSummary,
  sales_count: 0,
  sales_total_minor: 0,
  average_sale_minor: 0,
  paid_minor: 0,
  credit_minor: 0,
  cash_sales_total_minor: 0,
  credit_sales_total_minor: 0,
  voided_count: 0,
  by_day: [{ date: SALES_TODAY, count: 0, total_minor: 0 }],
  by_method: [],
  top_items: { by_revenue: [], by_quantity: [] },
  top_customers: [],
  margin: {
    known_cost_revenue_minor: 0,
    known_cost_cogs_minor: 0,
    margin_minor: 0,
    coverage_percent: 0,
  },
  today: { date: SALES_TODAY, sales_count: 0, sales_total_minor: 0 },
  month_to_date: {
    date_from: "2026-10-01",
    date_to: SALES_TODAY,
    sales_count: 0,
    sales_total_minor: 0,
  },
};

/** The cash sale's detail: two paid lines and its own linked payment. */
export const cashSaleDetail = {
  ...cashSaleRow,
  lines: [
    {
      description: "Rice 5kg",
      quantity: 1,
      unit_price_minor: 3000,
      amount_minor: 3000,
      item_id: 11,
      covered_minor: 3000,
      coverage: "covered",
    },
    {
      description: "Oil 1L",
      quantity: 1,
      unit_price_minor: 2500,
      amount_minor: 2500,
      item_id: null,
      covered_minor: 2500,
      coverage: "covered",
    },
  ],
  settled_by: [
    {
      id: 41,
      reference_no: "R-000004",
      entry_date: "2026-10-30",
      method: "upi",
      amount_minor: 5500,
      payment_amount_minor: 5500,
      is_linked: true,
    },
  ],
  linked_payment: {
    id: 41,
    reference_no: "R-000004",
    entry_date: "2026-10-30",
    method: "upi",
    amount_minor: 5500,
    status: "active",
  },
  void: null,
  created_at: "2026-10-30 09:00:00",
};
/** A credit sale part paid by a later payment: one covered, one partial and one open line. */
export const partlyPaidDetail = {
  ...partlyPaidRow,
  lines: [
    {
      description: "Widget",
      quantity: 2,
      unit_price_minor: 5000,
      amount_minor: 10000,
      item_id: 5,
      covered_minor: 6000,
      coverage: "partial",
    },
    {
      description: "Bag",
      quantity: 1.5,
      unit_price_minor: 2000,
      amount_minor: 3000,
      item_id: null,
      covered_minor: 0,
      coverage: "open",
    },
  ],
  settled_by: [
    {
      id: 40,
      reference_no: "R-000003",
      entry_date: "2026-10-22",
      method: "cash",
      amount_minor: 6000,
      payment_amount_minor: 9000,
      is_linked: false,
    },
  ],
  linked_payment: null,
  void: null,
  created_at: "2026-10-20 09:00:00",
};
export const voidDetail = {
  ...voidRow,
  lines: [
    {
      description: "Soap",
      quantity: 4,
      unit_price_minor: 500,
      amount_minor: 2000,
      item_id: null,
      covered_minor: 0,
      coverage: "open",
    },
  ],
  settled_by: [],
  linked_payment: null,
  void: { reason: "Wrong customer", voided_at: "2026-10-27 18:00:00" },
  created_at: "2026-10-27 09:00:00",
};
export const saleDetails: Record<number, Row> = {
  12: cashSaleDetail,
  11: partlyPaidDetail,
  9: voidDetail,
};

export type SalesRequests = {
  list: URL[];
  summary: URL[];
  detail: number[];
  voids: { id: number; body: unknown }[];
};
export type SalesServe = {
  /** Replaces the list answer; the default filters and sorts `saleRows` like the server. */
  list?: (url: URL) => JsonBodyType | Response;
  summary?: (url: URL) => JsonBodyType | Response;
  detail?: (id: number) => JsonBodyType | Response;
};

const asResponse = (body: JsonBodyType | Response) =>
  body instanceof Response ? body : HttpResponse.json(body);

/** What `GET /sales` answers for the fixtures: the contract's filters, include_void and sort. */
export function filterSales(url: URL): JsonBodyType {
  const q = url.searchParams;
  const status = q.get("status");
  const text = (q.get("q") ?? "").toLowerCase();
  const client = q.get("client_id");
  const dateFrom = q.get("date_from");
  const dateTo = q.get("date_to");
  const paymentMethod = (q.get("payment_method") ?? "").trim().toLowerCase();
  let data = saleRows.filter((sale) => {
    if (status === "void") return sale.status === "void";
    if (sale.status === "void" && q.get("include_void") !== "true") return false;
    if (status && sale.status !== status) return false;
    if (q.get("overdue") === "true" && sale.overdue !== true) return false;
    if (client && String(sale.client_id) !== client) return false;
    const entryDay = String(sale.entry_date).slice(0, 10);
    if (dateFrom && entryDay < dateFrom) return false;
    if (dateTo && entryDay > dateTo) return false;
    if (
      paymentMethod &&
      (!sale.is_cash_sale ||
        String(sale.method ?? "").toLowerCase() !== paymentMethod)
    )
      return false;
    if (
      text &&
      !String(sale.client_name).toLowerCase().includes(text) &&
      !String(sale.reference_no).toLowerCase().includes(text)
    )
      return false;
    return true;
  });
  const sort = q.get("sort") ?? "date_desc";
  data = [...data].sort((a, b) =>
    sort.startsWith("amount")
      ? Number(a.amount_minor) - Number(b.amount_minor)
      : String(a.entry_date).localeCompare(String(b.entry_date)),
  );
  if (sort.endsWith("desc")) data.reverse();
  const limit = Number(q.get("limit") ?? 50);
  const offset = Number(q.get("offset") ?? 0);
  return salesPage(data.slice(offset, offset + limit), {
    total: data.length,
    limit,
    offset,
  });
}

/**
 * Serves the three Sales routes (summary before `/sales/:id`, as the server declares them), the customer search the
 * customer filter and the Record sale dialog use, and the void route. Call it before `coreSetup` and again after it
 * (`coreSetup` registers its own handlers), sharing one request log.
 */
export function serveSales(
  options: SalesServe = {},
  requests: SalesRequests = { list: [], summary: [], detail: [], voids: [] },
): SalesRequests {
  const orgs = `${base}/organizations/:id`;
  server.use(
    http.get(`${orgs}/sales/summary`, ({ request }) => {
      const url = new URL(request.url);
      requests.summary.push(url);
      return asResponse(options.summary ? options.summary(url) : salesSummary);
    }),
    http.get(`${orgs}/sales/:entryId`, ({ params }) => {
      const id = Number(params.entryId);
      requests.detail.push(id);
      if (options.detail) return asResponse(options.detail(id));
      const detail = saleDetails[id];
      return detail
        ? HttpResponse.json(detail)
        : HttpResponse.json({ detail: "Resource not found" }, { status: 404 });
    }),
    http.get(`${orgs}/sales`, ({ request }) => {
      const url = new URL(request.url);
      requests.list.push(url);
      return asResponse(options.list ? options.list(url) : filterSales(url));
    }),
    http.get(`${orgs}/customer-accounts`, ({ request }) => {
      const q = (new URL(request.url).searchParams.get("q") ?? "").toLowerCase();
      const data = [
        { client_id: 4, name: "Short Client", phone: "123", balance_minor: 0 },
        { client_id: 6, name: "Ravi Stores", phone: "555", balance_minor: 16990 },
      ].filter((customer) => customer.name.toLowerCase().includes(q));
      return HttpResponse.json({
        data: data.map((customer) => ({
          overdue_minor: 0,
          oldest_overdue_days: null,
          last_payment_date: null,
          last_entry_date: null,
          ...customer,
        })),
        total: data.length,
        limit: 50,
        offset: 0,
        summary: { total_owed_minor: 16990, customers_owing: 1, overdue_minor: 0 },
      });
    }),
    http.post(
      `${orgs}/customer-accounts/entries/:entryId/void`,
      async ({ request, params }) => {
        const body = await request.json();
        requests.voids.push({ id: Number(params.entryId), body });
        return HttpResponse.json({
          ...cashSaleRow,
          entry_type: "SALE",
          direction: "DEBIT",
          status: "void",
          lines: [],
          settles: [],
          void_reason: String((body as { reason?: string }).reason ?? ""),
        });
      },
    ),
  );
  return requests;
}
