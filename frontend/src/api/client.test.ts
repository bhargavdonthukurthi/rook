// @vitest-environment node
import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import { http, HttpResponse } from "msw";
import { z } from "zod";
import { base, server } from "../test/identity-fixtures";
import { ApiClient } from "./client";
import { ApiError } from "./errors";
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
test("real JSON, multipart and blob transport keep bearer credentials in headers", async () => {
  const api = new ApiClient("http://api.test/api/v1/");
  server.use(
    http.post(`${base}/upload`, async ({ request }) => {
      expect(request.headers.get("authorization")).toBe("Bearer access");
      const form = await request.formData();
      expect(form.get("kind")).toBe("logo");
      expect((form.get("file") as File).name).toBe("logo.txt");
      return HttpResponse.json({ ok: true });
    }),
    http.get(`${base}/download`, ({ request }) => {
      expect(request.headers.get("authorization")).toBe("Bearer access");
      expect(new URL(request.url).searchParams.get("include_files")).toBe(
        "true",
      );
      return new HttpResponse("private download", {
        headers: { "Content-Type": "application/pdf" },
      });
    }),
  );
  const form = new FormData();
  form.append("kind", "logo");
  form.append("file", new Blob(["test"], { type: "text/plain" }), "logo.txt");
  await expect(
    api.request("/upload", {
      method: "POST",
      body: form,
      bearer: "access",
      schema: z.object({ ok: z.boolean() }),
    }),
  ).resolves.toEqual({ ok: true });
  const blob = await api.request("/download", {
    bearer: "access",
    response: "blob",
    query: { include_files: true },
  });
  expect(await blob.text()).toBe("private download");
});
test("malformed response contract is distinct from a network error and public path cannot escape base", async () => {
  const api = new ApiClient("http://api.test");
  server.use(http.get(`${base}/data`, () => HttpResponse.json({ value: 42 })));
  await expect(
    api.request("/data", { schema: z.object({ value: z.string() }) }),
  ).rejects.toMatchObject({ status: 502 });
  await expect(api.request("https://elsewhere.test")).rejects.toMatchObject({
    status: 400,
  });
  expect(() => new ApiClient("https://secret:token@api.test")).toThrow();
});
test("invalid successful JSON is a sanitized response error rather than a connectivity error", async () => {
  const api = new ApiClient("http://api.test");
  server.use(
    http.get(
      `${base}/broken-json`,
      () =>
        new HttpResponse("<html>PRIVATE trace</html>", {
          headers: { "Content-Type": "application/json" },
        }),
    ),
  );
  await expect(
    api.request("/broken-json", { schema: z.object({ value: z.string() }) }),
  ).rejects.toMatchObject({ status: 502 });
});

test("server request IDs accompany sanitized errors only when they are UUIDs", async () => {
  const api = new ApiClient("http://api.test");
  const requestId = "a80e57f2-d2f7-4eaf-8913-24ae0179f67b";
  server.use(
    http.get(`${base}/failure`, () =>
      HttpResponse.json(
        { detail: "sensitive server detail" },
        { status: 500, headers: { "x-request-id": requestId } },
      ),
    ),
    http.get(`${base}/invalid-id`, () =>
      HttpResponse.json(
        { detail: "sensitive server detail" },
        { status: 500, headers: { "x-request-id": "bad\\r\nid" } },
      ),
    ),
  );

  const failure = await api.request("/failure").catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(ApiError);
  expect(failure).toMatchObject({ status: 500, requestId });
  expect((failure as Error).message).not.toContain("sensitive server detail");

  const invalid = await api.request("/invalid-id").catch((error: unknown) => error);
  expect(invalid).toBeInstanceOf(ApiError);
  expect(invalid).toMatchObject({ status: 500, requestId: undefined });
});
