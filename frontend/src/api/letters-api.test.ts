// @vitest-environment node
import { beforeAll, afterAll, afterEach, test, expect } from "vitest";
import { http, HttpResponse } from "msw";
import { base, server } from "../test/identity-fixtures";
import { ApiClient } from "./client";
import { lettersApi, letterRowSchema, type LetterPayload } from "./letters";
const context = { sessionKey: "s", userId: 7, generation: 1, orgId: 21 };
const api = new ApiClient(base, {
  token: () => "access",
  current: () => true,
  refresh: async () => {
    throw Error("No retries");
  },
  unauthorized: () => {},
});
const payload: LetterPayload = {
  candidate_name: "Asha Raman",
  letter_type: "experience",
  issue_date: "2026-10-17",
  subject: "Experience letter",
  signatory_name: "HR",
  signatory_title: "HR",
  details: "",
  meta_json: {},
  client_id: 4,
  body_html: "<p>Hello</p>",
  template_id: "tpl-1",
  template_version: 3,
  template_name: "Experience",
};
const row = { id: 8, org_id: 21, letter_type: "experience" };
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
test("a row saved the old way and a composed row both parse", () => {
  expect(letterRowSchema.parse(row).body_html).toBeUndefined();
  const composed = letterRowSchema.parse({
    ...row,
    client_id: 4,
    has_body: 1,
    template_id: "tpl-1",
    template_version: 3,
    updated_at: null,
    meta_json: '{"a":1}',
  });
  expect(composed).toMatchObject({
    client_id: 4,
    has_body: 1,
    template_version: 3,
    meta_json: { a: 1 },
  });
});
test("list sends only the filters that are set and keeps the bare-list response", async () => {
  let search = "";
  server.use(
    http.get(`${base}/organizations/21/letters`, ({ request }) => {
      search = new URL(request.url).search;
      return HttpResponse.json([row]);
    }),
  );
  const rows = await lettersApi.list(api, context);
  expect(search).toBe("");
  expect(rows).toHaveLength(1);
  await lettersApi.list(api, context, undefined, {
    employeeId: 2,
    clientId: 4,
    letterType: "warning",
    q: "  asha ",
    limit: 20,
    offset: 40,
  });
  const params = new URLSearchParams(search);
  expect(Object.fromEntries(params)).toEqual({
    employee_id: "2",
    client_id: "4",
    letter_type: "warning",
    q: "asha",
    limit: "20",
    offset: "40",
  });
});
test("get reads one letter with its body", async () => {
  server.use(
    http.get(`${base}/organizations/21/letters/8`, () =>
      HttpResponse.json({ ...row, body_html: "<p>Hi</p>" }),
    ),
  );
  expect((await lettersApi.get(api, context, 8)).body_html).toBe("<p>Hi</p>");
});
test("archive carries the new fields in the multipart metadata", async () => {
  server.use(
    http.post(`${base}/organizations/21/letters`, async ({ request }) => {
      const data = await request.formData();
      expect(JSON.parse(String(data.get("metadata")))).toEqual(payload);
      expect(await (data.get("file") as File).text()).toBe("pdf");
      return HttpResponse.json(row);
    }),
  );
  await lettersApi.archive(
    api,
    context,
    payload,
    new Blob(["pdf"], { type: "application/pdf" }),
    "l.pdf",
  );
});
test("update PUTs the metadata, with the re-generated PDF only when there is one", async () => {
  const seen: { file: boolean; metadata: unknown }[] = [];
  server.use(
    http.put(`${base}/organizations/21/letters/8`, async ({ request }) => {
      const data = await request.formData();
      seen.push({
        file: data.has("file"),
        metadata: JSON.parse(String(data.get("metadata"))),
      });
      return HttpResponse.json(row);
    }),
  );
  await lettersApi.update(api, context, 8, payload);
  await lettersApi.update(
    api,
    context,
    8,
    payload,
    new Blob(["pdf"], { type: "application/pdf" }),
    "l.pdf",
  );
  expect(seen).toEqual([
    { file: false, metadata: payload },
    { file: true, metadata: payload },
  ]);
});
