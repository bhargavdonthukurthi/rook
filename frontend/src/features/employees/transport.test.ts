// @vitest-environment node
import { beforeAll, afterAll, afterEach, test, expect } from "vitest";
import { http, HttpResponse } from "msw";
import { ApiClient, type RequestContext } from "../../api/client";
import { employeesApi } from "../../api/employees";
import { attachmentSchema } from "./model";
import { base, server } from "../../test/identity-fixtures";
const context: RequestContext = {
  sessionKey: "workforce",
  generation: 1,
  userId: 7,
  orgId: 21,
};
const api = new ApiClient("http://api.test", {
  current: () => true,
  token: () => "scoped-access",
  refresh: async () => {
    throw Error("Unexpected refresh");
  },
  unauthorized: () => {},
});
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
test("employee upload uses authenticated multipart and a known employee receipt", async () => {
  server.use(
    http.post(
      `${base}/organizations/21/employees/7/attachments`,
      async ({ request }) => {
        expect(request.headers.get("authorization")).toBe(
          "Bearer scoped-access",
        );
        expect((await request.formData()).get("file")).toMatchObject({
          name: "proof.pdf",
          size: 5,
        });
        return HttpResponse.json({
          id: 42,
          owner_type: "employee",
          owner_id: 7,
          filename: "proof.pdf",
          mime_type: "application/pdf",
          size_bytes: 5,
        });
      },
    ),
  );
  await expect(
    employeesApi.upload(
      api,
      context,
      7,
      new File(["proof"], "proof.pdf", { type: "application/pdf" }),
    ),
  ).resolves.toMatchObject({ id: 42, owner_id: 7 });
});
test("expired or denied employee writes are never automatically refreshed or repeated", async () => {
  let calls = 0;
  server.use(
    http.post(`${base}/organizations/21/employees`, () => {
      calls++;
      return HttpResponse.json({ detail: "expired" }, { status: 401 });
    }),
  );
  await expect(
    employeesApi.save(api, context, { name: "New worker" }),
  ).rejects.toMatchObject({ status: 401 });
  expect(calls).toBe(1);
});
test("oversize uploads and foreign-owner attachment actions are rejected before transport", () => {
  const foreign = attachmentSchema.parse({
    id: 42,
    owner_type: "employee",
    owner_id: 8,
    filename: "foreign.pdf",
    mime_type: "application/pdf",
    size_bytes: 5,
  });
  expect(() => employeesApi.content(api, context, 7, foreign)).toThrow();
  expect(() =>
    employeesApi.deleteAttachment(api, context, 7, foreign),
  ).toThrow();
  expect(() =>
    employeesApi.upload(
      api,
      context,
      7,
      new File([new Uint8Array(5 * 1024 * 1024 + 1)], "oversize.pdf"),
    ),
  ).toThrow("5 MB");
});
test("pay-group writes use snake_case payloads and pass existing metadata through on update", async () => {
  const writes: Record<string, unknown>[] = [];
  const group = {
    id: 5,
    org_id: 21,
    name: "Site crew",
    frequency: "WEEKLY",
    standard_hours_per_day: 9,
    standard_hours_per_week: 45,
    description: "Site teams",
    meta_json: { shift: "A" },
  };
  server.use(
    http.post(`${base}/organizations/21/pay-groups`, async ({ request }) => {
      writes.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json(group);
    }),
    http.put(`${base}/organizations/21/pay-groups/5`, async ({ request }) => {
      writes.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json(group);
    }),
  );
  await employeesApi.createPayGroup(api, context, {
    name: "Site crew",
    frequency: "WEEKLY",
    standard_hours_per_day: 9,
    standard_hours_per_week: 45,
    description: "Site teams",
  });
  await employeesApi.updatePayGroup(api, context, 5, {
    name: "Site crew A",
    frequency: "WEEKLY",
    standard_hours_per_day: 9,
    standard_hours_per_week: 45,
    description: "Site teams",
    meta_json: { shift: "A" },
  });
  expect(writes[0]).toMatchObject({
    name: "Site crew",
    frequency: "WEEKLY",
    standard_hours_per_day: 9,
    standard_hours_per_week: 45,
  });
  expect(writes[0]).not.toHaveProperty("meta_json");
  expect(writes[1]).toMatchObject({
    name: "Site crew A",
    meta_json: { shift: "A" },
  });
});
test("pay-group delete resolves void against the group path", async () => {
  let deleted = "";
  server.use(
    http.delete(`${base}/organizations/21/pay-groups/5`, ({ request }) => {
      deleted = new URL(request.url).pathname;
      return new HttpResponse(null, { status: 204 });
    }),
  );
  await employeesApi.removePayGroup(api, context, 5);
  expect(deleted).toBe("/api/v1/organizations/21/pay-groups/5");
});
