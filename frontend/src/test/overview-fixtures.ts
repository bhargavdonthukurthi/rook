import { http, HttpResponse, type JsonBodyType } from "msw";
import { coreClient, coreOrg } from "./core-fixtures";
import { base, server } from "./identity-fixtures";

/**
 * Wire-format fixtures for the retail dashboard (docs/retail-api-contract.md, "Retail dashboard overview"). The
 * organization is KWD (three decimals), so 17000 minor units is "17.000".
 */
export const retailOrg = { ...coreOrg, business_type: "retail" };
export const retailModules = [
  "dashboard",
  "clients",
  "customer_accounts",
  "price_book",
  "inventory",
  "goods_ledger",
];

const entry = {
  client_id: 4,
  client_name: "Short Client",
  direction: "DEBIT",
  status: "active",
};

export const overviewTotals = {
  owed_minor: 17000,
  overdue_minor: 12000,
  customers_owing: 2,
  sales_today_minor: 5500,
  sales_month_minor: 250000,
  sales_count_month: 14,
  received_today_minor: 1250,
  received_month_minor: 180500,
  payments_count_month: 9,
};

/** `days` rows ending on 2026-10-30, oldest first, zeros included; the two most recent days have activity. */
export function overviewTrend(days: number) {
  return Array.from({ length: days }, (_, index) => {
    const offset = days - 1 - index;
    const date = new Date(Date.UTC(2026, 9, 30 - offset));
    return {
      date: date.toISOString().slice(0, 10),
      sales_minor: offset === 0 ? 5500 : offset === 1 ? 8000 : 0,
      received_minor: offset === 0 ? 1250 : 0,
    };
  });
}

export function overviewResponse(
  days = 30,
  patch: Record<string, unknown> = {},
): JsonBodyType {
  return {
    currency: "KWD",
    as_of: "2026-10-30",
    totals: overviewTotals,
    trend: overviewTrend(days),
    top_debtors: [
      {
        client_id: 4,
        name: "Short Client",
        balance_minor: 12000,
        overdue_minor: 12000,
        oldest_overdue_days: 40,
      },
      {
        client_id: 6,
        name: "Ravi Stores",
        balance_minor: 5000,
        overdue_minor: 0,
        oldest_overdue_days: null,
      },
    ],
    recent: [
      {
        ...entry,
        id: 12,
        entry_type: "SALE",
        amount_minor: 5500,
        entry_date: "2026-10-30",
        reference_no: "S-000012",
      },
      {
        ...entry,
        id: 11,
        client_id: 6,
        client_name: "Ravi Stores",
        entry_type: "PAYMENT",
        direction: "CREDIT",
        amount_minor: 1250,
        entry_date: "2026-10-29",
        reference_no: "R-000007",
      },
      {
        ...entry,
        id: 10,
        entry_type: "SALE",
        amount_minor: 9990,
        entry_date: "2026-10-28",
        reference_no: "S-000010",
        status: "void",
      },
    ],
    ...patch,
  } as JsonBodyType;
}

export const emptyOverview = (days = 30) =>
  overviewResponse(days, {
    totals: Object.fromEntries(Object.keys(overviewTotals).map((k) => [k, 0])),
    trend: overviewTrend(days).map((day) => ({
      date: day.date,
      sales_minor: 0,
      received_minor: 0,
    })),
    top_debtors: [],
    recent: [],
  });

export const stockSummary = {
  tracked_items: 9,
  low_stock_count: 3,
  negative_count: 1,
  stock_value_minor: 456000,
};
export const goodsSummary = {
  data: [
    { client_id: 4, client_name: "Short Client", open_holdings: 2, held_lines: [] },
    { client_id: 6, client_name: "Ravi Stores", open_holdings: 1, held_lines: [] },
  ],
  total_open_holdings: 3,
};
export const dashboardWithInvoices = (invoices: number) => ({
  stats: { employees: 0, quotes: 0, invoices },
  total_expenses_minor: 0,
  by_currency:
    invoices > 0
      ? [
          {
            currency: "KWD",
            total_invoiced_minor: 77000,
            total_outstanding_minor: 33000,
          },
        ]
      : [],
  projects_profitability: [],
  upcoming_retentions: [],
  recent_documents: [],
});

export type RetailServe = {
  overview?: (days: number) => JsonBodyType | Response;
  stock?: JsonBodyType | Response;
  goods?: JsonBodyType | Response;
  items?: number;
  invoices?: number;
  clients?: unknown[];
};
export type RetailRequests = { overview: URL[]; clients: number; items: number };

/** Serves every route the retail dashboard calls. Call it before and after `coreSetup` (which also registers handlers). */
export function serveRetail(
  options: RetailServe = {},
  requests: RetailRequests = { overview: [], clients: 0, items: 0 },
): RetailRequests {
  const orgs = `${base}/organizations/:id`;
  server.use(
    http.get(`${orgs}/customer-accounts/overview`, ({ request }) => {
      const url = new URL(request.url);
      requests.overview.push(url);
      const days = Number(url.searchParams.get("days") ?? "30");
      const body = options.overview ? options.overview(days) : overviewResponse(days);
      return body instanceof HttpResponse ? body : HttpResponse.json(body);
    }),
    http.get(`${orgs}/stock/summary`, () =>
      options.stock instanceof HttpResponse
        ? options.stock
        : HttpResponse.json(options.stock ?? stockSummary),
    ),
    http.get(`${orgs}/goods-ledger/summary`, () =>
      options.goods instanceof HttpResponse
        ? options.goods
        : HttpResponse.json(options.goods ?? goodsSummary),
    ),
    http.get(`${orgs}/items`, () => {
      requests.items++;
      return HttpResponse.json({
        data: [],
        total: options.items ?? 0,
        limit: 1,
        offset: 0,
      });
    }),
    http.get(`${orgs}/dashboard`, () =>
      HttpResponse.json(dashboardWithInvoices(options.invoices ?? 0)),
    ),
    http.get(`${orgs}/clients`, () => {
      requests.clients++;
      return HttpResponse.json(options.clients ?? [coreClient]);
    }),
  );
  return requests;
}
