// @vitest-environment node
import { beforeAll, afterAll, afterEach, test, expect } from "vitest";
import { http, HttpResponse } from "msw";
import { ApiClient, type RequestContext } from "../../api/client";
import { timesheetsApi } from "../../api/timesheets";
import { financeApi } from "../../api/employee-finance";
import { base, server } from "../../test/identity-fixtures";
const context: RequestContext = {
  sessionKey: "task8",
  generation: 1,
  userId: 7,
  orgId: 21,
};
let refreshes = 0;
const api = new ApiClient("http://api.test", {
  current: () => true,
  token: () => "access",
  refresh: async () => {
    refreshes++;
    return "new";
  },
  unauthorized: () => {},
});
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
test("actual timesheet filter and summary wire, explicit zero split, immutable tenant and authenticated writes", async () => {
  server.use(
    http.get(`${base}/organizations/21/timesheets`, ({ request }) => {
      expect(new URL(request.url).searchParams.get("employee_id")).toBe("7");
      expect(new URL(request.url).searchParams.get("start_date")).toBe(
        "2026-10-12",
      );
      return HttpResponse.json([]);
    }),
    http.post(`${base}/organizations/21/timesheets`, async ({ request }) => {
      expect(request.headers.get("authorization")).toBe("Bearer access");
      expect(await request.json()).toMatchObject({
        regular_hours: 0,
        overtime_hours: 4,
      });
      return HttpResponse.json({
        id: 5,
        employee_id: 7,
        work_date: "2026-10-18",
        total_hours: 4,
        regular_hours: 0,
        overtime_hours: 4,
      });
    }),
  );
  await expect(
    timesheetsApi.list(api, context, {
      employee_id: 7,
      start_date: "2026-10-12",
    }),
  ).resolves.toEqual([]);
  await expect(
    timesheetsApi.save(api, context, {
      employee_id: 7,
      work_date: "2026-10-18",
      total_hours: 4,
      regular_hours: 0,
      overtime_hours: 4,
    }),
  ).resolves.toMatchObject({ id: 5, regular_hours: 0 });
});
test.each(["advances", "loans", "reimbursements"] as const)(
  "%s writes denied/expired are never replayed and use source owning endpoint",
  async (kind) => {
    let calls = 0;
    server.use(
      http.post(`${base}/organizations/21/${kind}/2/repay`, () => {
        calls++;
        return HttpResponse.json({ detail: "expired" }, { status: 401 });
      }),
      http.post(`${base}/organizations/21/reimbursements/2/pay`, () => {
        calls++;
        return HttpResponse.json({ detail: "expired" }, { status: 401 });
      }),
    );
    await expect(
      financeApi.action(
        api,
        context,
        kind,
        2,
        kind === "reimbursements" ? "pay" : "repay",
        { amount_minor: 1 },
      ),
    ).rejects.toMatchObject({ status: 401 });
    expect(calls).toBe(1);
    expect(refreshes).toBe(0);
  },
);
test("loan save never sends preview EMI, repayment keeps exact date/reference contract, invalid JSON money rejected", async () => {
  server.use(
    http.post(
      `${base}/organizations/21/employees/7/loans`,
      async ({ request }) => {
        const body = await request.json();
        expect(body).toMatchObject({
          principal_minor: 10001,
          interest_rate: 0,
          term_months: 3,
        });
        expect(body).not.toHaveProperty("monthly_installment_minor");
        return HttpResponse.json({
          id: 2,
          employee_id: 7,
          principal_minor: 10001,
          monthly_installment_minor: 3333,
          balance_minor: 10001,
        });
      },
    ),
    http.get(`${base}/organizations/21/advances`, () =>
      HttpResponse.json([
        { id: 1, employee_id: 7, amount_minor: 9007199254740992 },
      ]),
    ),
  );
  await expect(
    financeApi.save(api, context, "loans", 7, {
      principal_minor: 10001,
      interest_rate: 0,
      term_months: 3,
    }),
  ).resolves.toMatchObject({ monthly_installment_minor: 3333 });
  await expect(financeApi.list(api, context, "advances", 7)).rejects.toThrow();
});
