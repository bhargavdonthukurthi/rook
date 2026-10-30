// @vitest-environment node
import { test, expect, vi } from "vitest";
import { orgSchema } from "../../api/contracts";
import { createDocumentPdf } from "./pdf";
import { newDocument } from "./model";
import { PDFDocument } from "pdf-lib";
// jsdom/Node lack native canvas/FontFace. Keep the real adapter and renderer,
// substituting only fixed font I/O and the browser-native raster boundary.
vi.mock("../../api/document-fonts", async () => {
  const { readFile } = await import("node:fs/promises");
  return {
    loadDocumentFonts: async () => ({
      regular: new Uint8Array(await readFile("../assets/fonts/Inter.ttf")),
    }),
    loadArabicDocumentFont: async () =>
      new Uint8Array(await readFile("../assets/NotoNaskhArabic-Regular.ttf")),
  };
});
vi.mock("../../document-engine/browser-text-shaper", () => ({
  createBrowserTextShaper: async () => ({
    measure: (text: string, size: number) => text.length * size * 0.6,
    rasterize: async () => ({
      image: {
        format: "png",
        bytes: new Uint8Array(
          Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=",
            "base64",
          ),
        ),
      },
      width: 20,
      height: 10,
      baselineFromTop: 8,
      offsetX: 0,
    }),
    dispose: () => undefined,
  }),
}));
const context = { sessionKey: "session", generation: 1, userId: 7, orgId: 21 };
test.each([
  ["Arabic-only primary organization name", "ألفا", "INV8"],
  ["Arabic-only document reference", "Alpha", "فاتورة٨"],
])(
  "document PDF renders %s through the supported shaping boundary",
  async (_case, name, reference) => {
    const org = orgSchema.parse({
      id: 21,
      name,
      slug: "alpha",
      currency: "KWD",
      business_type: "agency",
      plan_id: "trial",
      meta_json: {},
    });
    const draft = newDocument(org, "invoice", "2026-10-10");
    draft.reference = reference;
    draft.clientName = "English client";
    const blob = await createDocumentPdf(org, draft, context, () => true);
    const pdf = await PDFDocument.load(await blob.arrayBuffer());
    expect(pdf.getPageCount()).toBe(1);
    expect(pdf.getTitle()).toBe(`TAX INVOICE Ref: ${reference}`);
  },
);
