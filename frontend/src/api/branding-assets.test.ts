// @vitest-environment node
import { test, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { server, gate } from "../test/identity-fixtures";
import * as assets from "./branding-assets";
import type { RequestContext } from "./client";
const context: RequestContext = {
  orgId: 21,
  userId: 7,
  sessionKey: "one",
  generation: 1,
};
const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  vi.restoreAllMocks();
  server.resetHandlers();
});
afterAll(() => server.close());
test("server-returned asset capability uses no bearer or credentials and supports bounded image bytes", async () => {
  expect(assets).toHaveProperty("readBrandingAsset");
  let captured: Request | undefined;
  const original = globalThis.fetch;
  const boundary = vi.spyOn(globalThis, "fetch");
  boundary.mockImplementation((input, init) => {
    expect(init?.credentials).toBe("omit");
    expect(new Headers(init?.headers).has("Authorization")).toBe(false);
    return original(input, init);
  });
  server.use(
    http.get("https://storage.test/capability/logo.png", ({ request }) => {
      captured = request;
      return new HttpResponse(png, {
        headers: { "Content-Type": "image/png" },
      });
    }),
  );
  const asset = await assets.readBrandingAsset({
    context,
    url: "https://storage.test/capability/logo.png",
    current: () => true,
  });
  expect(captured?.headers.get("Authorization")).toBeNull();
  boundary.mockRestore();
  expect(asset.type).toBe("image/png");
  expect(asset.size).toBe(9);
});
test("late old-context assets cannot complete; reject redirect/unsafe URL/oversize/unsupported content", async () => {
  expect(assets).toHaveProperty("readBrandingAsset");
  const pending = gate<void>();
  let active = true;
  server.use(
    http.get("https://storage.test/slow", async () => {
      await pending.promise;
      return new HttpResponse(png, {
        headers: { "Content-Type": "image/png" },
      });
    }),
    http.get(
      "https://storage.test/large",
      () =>
        new HttpResponse(png, {
          headers: { "Content-Type": "image/png", "Content-Length": "6000000" },
        }),
    ),
    http.get(
      "https://storage.test/bad",
      () =>
        new HttpResponse("<svg/>", {
          headers: { "Content-Type": "image/svg+xml" },
        }),
    ),
  );
  const request = assets.readBrandingAsset({
    context,
    url: "https://storage.test/slow",
    current: () => active,
  });
  active = false;
  pending.resolve();
  await expect(request).rejects.toMatchObject({ name: "AbortError" });
  for (const url of [
    "javascript:alert(1)",
    "http://storage.test/logo",
    "https://u:p@storage.test/logo",
    "https://storage.test/large",
    "https://storage.test/bad",
  ])
    await expect(
      assets.readBrandingAsset({ context, url, current: () => true }),
    ).rejects.toThrow();
});

test.each([
  { type: "image/svg+xml", status: 200 },
  { type: "image/png", size: "6000000", status: 200 },
  { type: "image/png", status: 403 },
])(
  "rejected response cancels its actual body at headers: %j",
  async ({ type, size, status }) => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(png);
      },
      cancel() {
        cancelled = true;
      },
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(stream, {
        status,
        headers: {
          "Content-Type": type,
          ...(size ? { "Content-Length": size } : {}),
        },
      }),
    );
    await expect(
      assets.readBrandingAsset({
        context,
        url: "https://storage.test/rejected",
        current: () => true,
      }),
    ).rejects.toThrow();
    expect(cancelled).toBe(true);
  },
);

test("late context rejection cancels the fetched body before reading", async () => {
  let active = true,
    cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.enqueue(png);
    },
    cancel() {
      cancelled = true;
    },
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
    active = false;
    return new Response(body, { headers: { "Content-Type": "image/png" } });
  });
  await expect(
    assets.readBrandingAsset({
      context,
      url: "https://storage.test/late",
      current: () => active,
    }),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(cancelled).toBe(true);
});
