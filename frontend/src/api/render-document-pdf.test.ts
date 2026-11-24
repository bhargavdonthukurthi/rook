// @vitest-environment node
import { test, expect, vi, afterEach } from "vitest";
import { PDFDocument } from "pdf-lib";
import { renderDocumentPdf } from "./render-document-pdf";
import {
  statementPdfSpec,
  buildStatement,
} from "../features/clients/statement";
import {
  clientSchema,
  projectSchema,
  clientDocumentSchema,
} from "./resource-schemas";
const native = vi.hoisted(() => ({ active: new Set<object>(), created: 0 }));
// Node lacks FontFace/canvas. Only fixed I/O and rasterization are substituted;
// native route tests exercise both for real. Spec/preparation/renderer stay real.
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
    const face = {};
    native.active.add(face);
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
      dispose: () => {
        native.active.delete(face);
      },
    };
  }),
}));
afterEach(() => {
  expect(native.active.size).toBe(0);
});
function spec(field = "latin") {
  const arabic = "شركة النور";
  const org = {
    id: 21,
    name: field === "company" ? arabic : "Alpha",
    email: field === "company detail" ? arabic : "office@example.test",
  };
  const client = clientSchema.parse({
    id: 4,
    name: field === "client" ? arabic : "Client",
    ...Object.fromEntries(
      ["email", "phone", "address"].map((key) => [
        key,
        field === key ? arabic : "Latin",
      ]),
    ),
  });
  const project = projectSchema.parse({
    id: 5,
    org_id: 21,
    client_id: 4,
    name: field === "project" ? arabic : "Site",
    start_date: "2026-10-19",
    contract_value_minor: 100000,
  });
  const invoice = clientDocumentSchema.parse({
    id: 6,
    kind: "invoice",
    status: "approved",
    issue_date: "2026-10-19",
    reference: field === "invoice reference" ? arabic : "INV6",
    project: field === "invoice project" ? arabic : "Site",
    project_id: 5,
    currency: "KWD",
    total_minor: 100000,
    balance_due_minor: 100000,
  });
  const value = statementPdfSpec(
    org,
    client,
    buildStatement("KWD", [project], [invoice]),
    "2026-10-19",
  );
  if (field === "title") value.title = arabic;
  if (field === "reference") value.reference = arabic;
  if (field === "table label" || field === "table header") {
    const table = value.blocks.find((block) => block.type === "table");
    if (table?.type === "table") {
      if (field === "table label") table.table.label = arabic;
      else table.table.headers[0] = arabic;
    }
  }
  return value;
}
test.each([
  "company",
  "company detail",
  "client",
  "email",
  "phone",
  "address",
  "project",
  "invoice reference",
  "invoice project",
  "title",
  "reference",
  "table label",
  "table header",
])(
  "Arabic only in %s exports through shared preparation and releases its shaper",
  async (field) => {
    const before = native.created;
    const blob = await renderDocumentPdf(spec(field), () => true);
    const pdf = await PDFDocument.load(await blob.arrayBuffer());
    expect(pdf.getPageCount()).toBeGreaterThan(0);
    expect(native.created).toBe(before + 1);
  },
);
test("Latin statements need no native shaping resource", async () => {
  const before = native.created;
  const blob = await renderDocumentPdf(spec(), () => true);
  expect((await PDFDocument.load(await blob.arrayBuffer())).getTitle()).toBe(
    "STATEMENT OF ACCOUNT",
  );
  expect(native.created).toBe(before);
});
test("renderer failure disposes the acquired native shaper without bypassing engine guards", async () => {
  const value = spec("client");
  value.branding.orgId = 22;
  await expect(renderDocumentPdf(value, () => true)).rejects.toMatchObject({
    code: "invalid-branding",
  });
});
test("owner cancellation after shaping preparation releases its native resource and rejects bytes", async () => {
  const { createBrowserTextShaper } =
    await import("../document-engine/browser-text-shaper");
  const original = vi.mocked(createBrowserTextShaper).getMockImplementation()!;
  const controller = new AbortController();
  vi.mocked(createBrowserTextShaper).mockImplementationOnce(async (...args) => {
    const shaper = await original(...args);
    controller.abort();
    return shaper;
  });
  await expect(
    renderDocumentPdf(spec("address"), () => true, controller.signal),
  ).rejects.toThrow("workspace changed");
});
test.each([
  [
    "footer note",
    (value: ReturnType<typeof spec>) => {
      value.footerNote = "شركة النور";
    },
  ],
  [
    "watermark",
    (value: ReturnType<typeof spec>) => {
      value.page = { watermark: { text: "مسودة" } };
    },
  ],
  [
    "nested column cell",
    (value: ReturnType<typeof spec>) => {
      value.blocks.push({
        type: "columns",
        cells: [
          {
            widthPct: 50,
            blocks: [{ type: "text", text: "شركة" }],
          },
          { widthPct: 50, blocks: [{ type: "text", text: "Latin" }] },
        ],
      });
    },
  ],
])(
  "Arabic only in the spec's %s still creates the shaper instead of failing the export",
  async (_name, apply) => {
    const value = spec();
    apply(value);
    const before = native.created;
    const blob = await renderDocumentPdf(value, () => true);
    expect((await PDFDocument.load(await blob.arrayBuffer())).getPageCount())
      .toBeGreaterThan(0);
    expect(native.created).toBe(before + 1);
  },
);
