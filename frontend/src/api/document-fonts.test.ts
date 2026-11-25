// @vitest-environment node
import { test, expect, beforeAll, afterAll } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "../test/identity-fixtures";
import { clearDocumentFontCache, loadDocumentFonts } from "./document-fonts";
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterAll(() => server.close());
test("document fonts are loaded from public bundled asset with no private credentials", async () => {
  server.use(
    http.get("http://localhost/fonts/documents/Inter.ttf", ({ request }) => {
      expect(request.headers.get("Authorization")).toBeNull();
      return new HttpResponse(new Uint8Array([0, 1, 2, 3]), {
        headers: { "Content-Type": "font/ttf" },
      });
    }),
  );
  const fonts = await loadDocumentFonts();
  expect(Array.from(fonts.regular)).toEqual([0, 1, 2, 3]);
});
test("the fonts are read once per session and every later render gets the same bytes from memory", async () => {
  clearDocumentFontCache();
  let requests = 0;
  server.use(
    http.get("http://localhost/fonts/documents/Inter.ttf", () => {
      requests += 1;
      return new HttpResponse(new Uint8Array([5, 6, 7]), { headers: { "Content-Type": "font/ttf" } });
    }),
    http.get("http://localhost/fonts/documents/Inter-Bold-latin.woff", () => {
      requests += 1;
      return new HttpResponse(new Uint8Array([8, 9]), { headers: { "Content-Type": "font/woff" } });
    }),
  );
  const first = await loadDocumentFonts();
  const second = await loadDocumentFonts();
  expect(requests).toBe(2);
  expect(second.regular).toBe(first.regular);
  expect(second.bold).toBe(first.bold);
  expect(Array.from(second.bold!)).toEqual([8, 9]);
  // A caller that is already cancelled is still refused, from memory too.
  const cancelled = new AbortController();
  cancelled.abort();
  await expect(loadDocumentFonts(cancelled.signal)).rejects.toBeDefined();
  expect(requests).toBe(2);
});
test("a failed font read is not remembered", async () => {
  clearDocumentFontCache();
  let calls = 0;
  server.use(
    http.get("http://localhost/fonts/documents/Inter.ttf", () => {
      calls += 1;
      return calls === 1
        ? new HttpResponse(null, { status: 500 })
        : new HttpResponse(new Uint8Array([1]), { headers: { "Content-Type": "font/ttf" } });
    }),
    http.get("http://localhost/fonts/documents/Inter-Bold-latin.woff", () => new HttpResponse(null, { status: 404 })),
  );
  await expect(loadDocumentFonts()).rejects.toThrow("could not be loaded");
  expect(Array.from((await loadDocumentFonts()).regular)).toEqual([1]);
});
test("two callers that ask while a read is under way share one request", async () => {
  clearDocumentFontCache();
  let requests = 0;
  server.use(
    http.get("http://localhost/fonts/documents/Inter.ttf", async () => {
      requests += 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return new HttpResponse(new Uint8Array([5, 6, 7]), { headers: { "Content-Type": "font/ttf" } });
    }),
    http.get("http://localhost/fonts/documents/Inter-Bold-latin.woff", () => {
      requests += 1;
      return new HttpResponse(new Uint8Array([8, 9]), { headers: { "Content-Type": "font/woff" } });
    }),
  );
  const [first, second] = await Promise.all([loadDocumentFonts(), loadDocumentFonts()]);
  expect(requests).toBe(2);
  expect(second.regular).toBe(first.regular);
});
test("a caller that is cancelled while the read is under way is refused; the read goes on and the next caller gets it", async () => {
  clearDocumentFontCache();
  let requests = 0;
  server.use(
    http.get("http://localhost/fonts/documents/Inter.ttf", async () => {
      requests += 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return new HttpResponse(new Uint8Array([5]), { headers: { "Content-Type": "font/ttf" } });
    }),
    http.get("http://localhost/fonts/documents/Inter-Bold-latin.woff", () => new HttpResponse(null, { status: 404 })),
  );
  const owner = new AbortController();
  const waiting = loadDocumentFonts(owner.signal);
  owner.abort();
  await expect(waiting).rejects.toBeDefined();
  const next = await loadDocumentFonts();
  expect(Array.from(next.regular)).toEqual([5]);
  expect(requests).toBe(1);
});
