// @vitest-environment node
import { expect, test, vi } from "vitest";
import { PDFDocument } from "pdf-lib";
import { renderBrandedPdf } from "./render-branded";
import type { Organization } from "./contracts";
import type { RequestContext } from "./client";
import type { PdfDocumentSpec } from "../document-engine";

const native = vi.hoisted(() => ({ created: 0 }));
// Node lacks FontFace/canvas: only the font loading and the rasteriser are substituted.
vi.mock("./document-fonts", async () => {
  const { readFile } = await import("node:fs/promises");
  return {
    loadDocumentFonts: async () => ({
      regular: new Uint8Array(await readFile("../assets/fonts/Inter.ttf")),
    }),
    loadArabicDocumentFont: async () =>
      new Uint8Array(await readFile("../assets/NotoNaskhArabic-Regular.ttf")),
  };
});
vi.mock("../document-engine/browser-text-shaper", () => ({
  createBrowserTextShaper: vi.fn(async () => {
    native.created++;
    return {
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
      dispose: () => {},
    };
  }),
}));

const org = { id: 7, name: "Alpha" } as unknown as Organization;
const context = { orgId: 7 } as unknown as RequestContext;
const spec = (): PdfDocumentSpec => ({
  orgId: 7,
  title: "LETTER",
  reference: "L-1",
  branding: { orgId: 7, name: "Alpha" },
  blocks: [{ type: "text", text: "Latin body" }],
});

test("Arabic only in the footer note creates the shaper for a branded local document", async () => {
  const value = spec();
  value.footerNote = "شركة النور";
  const before = native.created;
  const blob = await renderBrandedPdf(org, value, "plain", context, () => true);
  expect(
    (await PDFDocument.load(await blob.arrayBuffer())).getPageCount(),
  ).toBeGreaterThan(0);
  expect(native.created).toBe(before + 1);
});

test("a Latin document needs no shaper", async () => {
  const before = native.created;
  await renderBrandedPdf(org, spec(), "plain", context, () => true);
  expect(native.created).toBe(before);
});

test("non-letterhead layout skips PDF logo_url instead of failing with unsupported branding type", async () => {
  const fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(
      new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]), {
        status: 200,
        headers: { "content-type": "application/pdf" },
      }),
    );
  const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const orgWithPdfLogo = {
      ...org,
      logo_url: "https://assets.example.com/logo.pdf",
    } as unknown as Organization;
    const blob = await renderBrandedPdf(
      orgWithPdfLogo,
      spec(),
      "modern",
      context,
      () => true,
    );
    expect(
      (await PDFDocument.load(await blob.arrayBuffer())).getPageCount(),
    ).toBeGreaterThan(0);
    expect(warnSpy).toHaveBeenCalledTimes(1);
  } finally {
    fetchSpy.mockRestore();
    warnSpy.mockRestore();
  }
});
