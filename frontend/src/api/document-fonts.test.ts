// @vitest-environment node
import { test, expect, beforeAll, afterAll } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "../test/identity-fixtures";
import { loadDocumentFonts } from "./document-fonts";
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
