// @vitest-environment node
import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import { http, HttpResponse } from "msw";
import { ApiClient } from "./client";
import { base, server } from "../test/identity-fixtures";
import { documentsApi, paymentsApi } from "./documents";
import { billingApi } from "./billing";
import { timesheetsApi } from "./timesheets";
import { employeesApi } from "./employees";
import { projectsApi } from "./projects";
import { financeApi } from "./employee-finance";
const context = { sessionKey: "test", generation: 1, userId: 7, orgId: 21 };
const api = new ApiClient("http://api.test", {
  token: () => "access",
  current: () => true,
  refresh: async () => "access",
  unauthorized: () => {},
});
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
const cases: [string, () => Promise<unknown>][] = [
  ["employee create", () => employeesApi.save(api, context, {} as never)],
  [
    "employee document registration",
    () => employeesApi.saveDocument(api, context, 1, {} as never),
  ],
  [
    "project expense create",
    () => projectsApi.saveExpense(api, context, 1, {} as never),
  ],
  ["document create", () => documentsApi.save(api, context, {} as never)],
  ["payment", () => paymentsApi.save(api, context, 6, {} as never)],
  ["contract", () => billingApi.saveContract(api, context, {} as never)],
  ["claim invoice", () => billingApi.generate(api, context, 3, {} as never)],
  [
    "quote conversion",
    () => billingApi.convertQuote(api, context, 3, {} as never),
  ],
  ["timesheet create", () => timesheetsApi.save(api, context, {} as never)],
  ["timesheet approval", () => timesheetsApi.status(api, context, {} as never)],
  [
    "finance create",
    () => financeApi.save(api, context, "advances", 1, {} as never),
  ],
  [
    "partial repayment",
    () =>
      financeApi.action(api, context, "advances", 1, "repay", {
        amount: 1,
      } as never),
  ],
];
test.each(cases)(
  "%s uses one opaque replay key per command, no UI auto-retry after uncertain result",
  async (_, command) => {
    const keys: string[] = [];
    server.use(
      http.post(`${base}/organizations/*`, ({ request }) => {
        keys.push(request.headers.get("Idempotency-Key") ?? "");
        return HttpResponse.json({ detail: "Unavailable" }, { status: 503 });
      }),
    );
    await expect(command()).rejects.toMatchObject({ status: 503 });
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
    await expect(command()).rejects.toMatchObject({ status: 503 });
    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toBe(keys[0]);
  },
);
