import { expect, test, vi } from "vitest";
import { accountsApi, accountsOverviewSchema } from "./accounts";
import { ApiClient, type RequestContext } from "./client";
import { overviewResponse } from "../test/overview-fixtures";

test("the overview contract parses and fills in missing optional fields", () => {
  const parsed = accountsOverviewSchema.parse(overviewResponse(7));
  expect(parsed.currency).toBe("KWD");
  expect(parsed.as_of).toBe("2026-10-30");
  expect(parsed.totals).not.toBeNull();
  expect(parsed.totals!.owed_minor).toBe(17000);
  expect(parsed.trend).toHaveLength(7);
  expect(parsed.top_debtors[1]!.oldest_overdue_days).toBeNull();
  expect(parsed.recent[2]!.status).toBe("void");

  const sparse = accountsOverviewSchema.parse({
    as_of: "2026-10-30",
    totals: {},
    trend: [{ date: "2026-10-30" }],
    top_debtors: [{ client_id: 1, balance_minor: 5, name: null }],
    recent: [
      {
        id: 1,
        client_id: 1,
        entry_type: "SALE",
        direction: "DEBIT",
        amount_minor: 5,
        entry_date: "2026-10-30",
        status: null,
      },
    ],
  });
  expect(sparse.currency).toBe("");
  expect(sparse.totals).not.toBeNull();
  expect(sparse.totals!.customers_owing).toBe(0);
  expect(sparse.totals!.sales_month_minor).toBe(0);
  expect(sparse.trend[0]).toEqual({
    date: "2026-10-30",
    sales_minor: 0,
    received_minor: 0,
  });
  expect(sparse.top_debtors[0]).toMatchObject({ name: "", overdue_minor: 0 });
  expect(sparse.recent[0]).toMatchObject({ reference_no: "", status: "active" });
});

test("a malformed overview never reaches the screens", () => {
  expect(() =>
    accountsOverviewSchema.parse({
      ...(overviewResponse() as object),
      totals: { owed_minor: 1.5 },
    }),
  ).toThrow();
  expect(() =>
    accountsOverviewSchema.parse({
      ...(overviewResponse() as object),
      recent: [{ id: 1 }],
    }),
  ).toThrow();
});

test("getOverview asks for the organization overview with the chosen window", async () => {
  const requested: URL[] = [];
  vi.stubGlobal("fetch", async (input: URL) => {
    requested.push(new URL(input));
    return new Response(JSON.stringify(overviewResponse(90)), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });
  try {
    const api = new ApiClient("http://wire.test", {
      token: () => "token",
      current: () => true,
      refresh: async () => "token",
      unauthorized: () => undefined,
    });
    const context: RequestContext = {
      sessionKey: "overview",
      generation: 1,
      userId: 1,
      orgId: 21,
    };
    const result = await accountsApi.getOverview(api, context, 90);
    expect(result.trend).toHaveLength(90);
    expect(requested[0]!.pathname).toMatch(
      /\/organizations\/21\/customer-accounts\/overview$/,
    );
    expect(requested[0]!.searchParams.get("days")).toBe("90");
  } finally {
    vi.unstubAllGlobals();
  }
});
