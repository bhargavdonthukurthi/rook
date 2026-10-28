import { afterEach, test, expect, vi } from "vitest";
import { saveLocalPdf } from "./render-branded";
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
test("failed local save removes its ephemeral download anchor and revokes the PDF URL", async () => {
  const revoked: string[] = [];
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL() {
        return "blob:ephemeral-pdf";
      }
      static revokeObjectURL(value: string) {
        revoked.push(value);
      }
    },
  );
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {
    throw Error("Local save unavailable");
  });
  await expect(
    saveLocalPdf(new Blob(["pdf"], { type: "application/pdf" }), "private.pdf"),
  ).rejects.toThrow("Local save unavailable");
  expect(document.querySelector("a[download]")).toBeNull();
  expect(revoked).toEqual(["blob:ephemeral-pdf"]);
});
