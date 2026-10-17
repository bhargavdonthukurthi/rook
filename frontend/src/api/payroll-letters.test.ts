// @vitest-environment node
import { beforeAll, afterAll, afterEach, test, expect } from "vitest";
import { http, HttpResponse } from "msw";
import { base, server } from "../test/identity-fixtures";
import { ApiClient } from "./client";
import { payrollApi } from "./payroll";
import { lettersApi } from "./letters";
import { runDefaults } from "../features/payroll/model";
const context = { sessionKey: "s", userId: 7, generation: 1, orgId: 21 };
const api = new ApiClient(base, {
  token: () => "access",
  current: () => true,
  refresh: async () => {
    throw Error("No financial retries");
  },
  unauthorized: () => {},
});
const row = {
  id: 1,
  org_id: 21,
  ...runDefaults("KWD", "2026-10-17"),
  meta_json: {},
};
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
test("each logical payroll POST carries an opaque unique existing-contract idempotency key outside its payload", async () => {
  const keys: (string | null)[] = [];
  server.use(
    http.post(`${base}/organizations/21/payroll-runs*`, async ({ request }) => {
      keys.push(request.headers.get("Idempotency-Key"));
      expect(request.headers.get("authorization")).toBe("Bearer access");
      expect(await request.text()).not.toContain("idempotency");
      return HttpResponse.json(row);
    }),
  );
  await payrollApi.save(api, context, {
    ...runDefaults("KWD", "2026-10-17"),
    meta_json: {},
  });
  await payrollApi.calculate(api, context, 1);
  await payrollApi.approve(api, context, 1);
  await payrollApi.pay(api, context, 1, {
    payment_reference: "BANK",
    paid_date: "2026-10-17",
    notes: "",
  });
  await payrollApi.cancel(api, context, 1);
  expect(keys).toHaveLength(5);
  for (const key of keys)
    expect(key).toEqual(expect.stringMatching(/^[0-9a-f-]{36}$/));
  expect(new Set(keys).size).toBe(5);
});
test("letter archival sends an opaque idempotency key while preserving multipart metadata and bytes", async () => {
  let key: string | null = null;
  server.use(
    http.post(`${base}/organizations/21/letters`, async ({ request }) => {
      key = request.headers.get("Idempotency-Key");
      const data = await request.formData();
      expect(JSON.parse(String(data.get("metadata")))).toEqual({
        candidate_name: "Ada",
        letter_type: "experience",
        issue_date: "2026-10-17",
        subject: "Experience",
        signatory_name: "HR",
        signatory_title: "HR",
        details: "",
        meta_json: {},
      });
      expect(await (data.get("file") as File).text()).toBe("private pdf");
      return HttpResponse.json({
        id: 8,
        org_id: 21,
        letter_type: "experience",
      });
    }),
  );
  await lettersApi.archive(
    api,
    context,
    {
      candidate_name: "Ada",
      letter_type: "experience",
      issue_date: "2026-10-17",
      subject: "Experience",
      signatory_name: "HR",
      signatory_title: "HR",
      details: "",
      meta_json: {},
    },
    new Blob(["private pdf"], { type: "application/pdf" }),
    "letter.pdf",
  );
  expect(key).toEqual(expect.stringMatching(/^[0-9a-f-]{36}$/));
});
test("401 financial commands do not invoke refresh or repeat their POST", async () => {
  let calls = 0;
  server.use(
    http.post(`${base}/organizations/21/payroll-runs/1/pay`, () => {
      calls++;
      return HttpResponse.json({ detail: "Unauthorized" }, { status: 401 });
    }),
  );
  await expect(
    payrollApi.pay(api, context, 1, {
      payment_reference: "BANK",
      paid_date: "2026-10-17",
      notes: "",
    }),
  ).rejects.toMatchObject({ status: 401 });
  expect(calls).toBe(1);
});
