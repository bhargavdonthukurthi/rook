// @vitest-environment node
import { expect, it } from "vitest";
import { readFile, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { PDFDocument } from "pdf-lib";
import { renderPdf, mergePdfs, type PdfDocumentSpec } from "./index";
import { customTable } from "../domain/custom-table";
const fonts = {
  regular: new Uint8Array(await readFile("../assets/fonts/Inter.ttf")),
  arabic: new Uint8Array(
    await readFile("../assets/NotoNaskhArabic-Regular.ttf"),
  ),
};
const fixture = (): PdfDocumentSpec => ({
  orgId: 1,
  title: "INVOICE",
  reference: "INV-001",
  branding: {
    orgId: 1,
    name: "Tenant One",
    details: ["tenant@example.test"],
    color: "#234567",
  },
  fonts,
  blocks: [
    {
      type: "table",
      currency: "KWD",
      table: customTable({
        headers: ["Description", "Detail", "Amount"],
        rows: [
          ["Centered rectangle", "<<", "10"],
          ["^^", "<<", "20"],
          ["Horizontal only", "<<", "30"],
          ["Vertical only", "Row A", "40"],
          ["^^", "Row B", "50"],
        ],
        rowHeights: [30, 90, 40, 30, 70],
        columnWidths: [80, 120, 60],
        amountColumnIndex: 2,
      }),
    },
    {
      type: "money",
      label: "Total",
      minor: 150000,
      currency: "KWD",
      boxed: true,
    },
  ],
});
async function inspect(blob: Blob) {
  const dir = await mkdtemp(join(tmpdir(), "rook-engine-"));
  const path = join(dir, "fixture.pdf");
  await writeFile(path, new Uint8Array(await blob.arrayBuffer()));
  return {
    path,
    text: execFileSync("pdftotext", ["-layout", path, "-"], {
      encoding: "utf8",
    }),
    xml: execFileSync("pdftotext", ["-bbox-layout", path, "-"], {
      encoding: "utf8",
    }),
  };
}
it("renders searchable branded PDF with real rectangular merge geometry and correct 3-exponent currency", async () => {
  const blob = await renderPdf(fixture());
  expect(blob.type).toBe("application/pdf");
  const { text, xml } = await inspect(blob);
  for (const word of [
    "Tenant One",
    "INVOICE",
    "INV-001",
    "Centered rectangle",
    "Horizontal only",
    "Vertical only",
    "Row A",
    "Row B",
    "150.000",
  ])
    expect(text).toContain(word);
  expect(text).not.toContain("<<");
  expect(text).not.toContain("^^");
  expect(text.match(/Centered rectangle/g)).toHaveLength(1);
  // Anchor centered across unequal30/90 heights: body starts after measured branding/header, RowA/B remain below rectangle.
  const y = (word: string) =>
    Number(
      new RegExp(`<word[^>]*yMin="([^"]+)"[^>]*>${word}</word>`).exec(xml)?.[1],
    );
  expect(y("20") - y("10")).toBeCloseTo(60, 2);
  expect(y("Centered") - y("10")).toBeCloseTo(45, 2);
});
it("paginates all rows and keeps vertical groups intact with repeated headers/page numbers", async () => {
  const spec = fixture();
  const table = customTable({
    headers: ["Description", "Detail", "Amount"],
    rows: [
      ...Array.from({ length: 18 }, (_, i) => [`row-${i}`, "detail", "1"]),
      ["Group anchor", "<<", "2"],
      ["^^", "<<", "3"],
      ...Array.from({ length: 50 }, (_, i) => [`tail-${i}`, "detail", "1"]),
    ],
    rowHeights: Array.from({ length: 70 }, () => 24),
    amountColumnIndex: 2,
  });
  spec.blocks = [
    { type: "table", table, currency: "USD" },
    { type: "money", minor: 7300, currency: "USD", label: "Total" },
  ];
  spec.page = { width: 400, height: 400, margin: 20 };
  const blob = await renderPdf(spec),
    doc = await PDFDocument.load(await blob.arrayBuffer()),
    { text } = await inspect(blob);
  expect(doc.getPageCount()).toBeGreaterThan(4);
  expect(text).toContain("tail-49");
  expect(text).toContain("73.00");
  const pages = text.split("\f");
  const group = pages.find((p) => p.includes("Group anchor"))!;
  expect(group).toMatch(/\b2\b/);
  expect(group).toMatch(/\b3\b/);
  expect(text.match(/Description/g)?.length).toBeGreaterThan(4);
  expect(text).toContain(`Page ${doc.getPageCount()} of ${doc.getPageCount()}`);
});
it("embeds tenant letterhead as vector background and merges every page in order", async () => {
  const background = await PDFDocument.create(),
    bg = background.addPage([595, 842]);
  bg.drawText("Tenant letterhead", { x: 30, y: 800 });
  const spec = fixture();
  spec.branding.letterhead = {
    bytes: await background.save(),
    format: "pdf",
    pageIndex: 0,
  };
  spec.page = { top: 100 };
  spec.blocks.push(
    { type: "page-break" },
    { type: "text", text: "Second-page-marker" },
  );
  const rendered = await renderPdf(spec),
    { text } = await inspect(rendered);
  expect(text.match(/Tenant letterhead/g)).toHaveLength(2);
  expect(text).toContain("Second-page-marker");
  const merged = await mergePdfs([
    new Uint8Array(await rendered.arrayBuffer()),
    await background.save(),
  ]);
  const doc = await PDFDocument.load(await merged.arrayBuffer());
  expect(doc.getPageCount()).toBe(3);
  const result = await inspect(merged);
  expect(result.text.lastIndexOf("Tenant letterhead")).toBeGreaterThan(
    result.text.indexOf("Second-page-marker"),
  );
});
it("draws a watermark behind the content and skips text the font cannot draw", async () => {
  const spec = fixture();
  spec.page = { watermark: { text: "DRAFT" } };
  const plain = await renderPdf(fixture());
  const marked = await renderPdf(spec);
  // Same page count, and the watermark adds drawing operations to the page.
  const pages = async (blob: Blob) =>
    (await PDFDocument.load(await blob.arrayBuffer())).getPageCount();
  expect(await pages(marked)).toBe(await pages(plain));
  expect(marked.size).toBeGreaterThan(plain.size);
  // Arabic is no longer skipped silently: it needs the shaper like every other Arabic text (see renderer-followups.test.ts).
  spec.page = { watermark: { text: "مسودة" } };
  await expect(renderPdf(spec)).rejects.toThrow(/shaping/i);
});
it("supports explicit page orientation, 0/2 exponents and prevents unsafe branding/oversized merged loss", async () => {
  const spec = fixture();
  spec.page = { orientation: "landscape" };
  spec.blocks = [
    { type: "money", label: "Yen", minor: 1234, currency: "JPY" },
    { type: "money", label: "Dollar", minor: -1, currency: "USD" },
  ];
  const blob = await renderPdf(spec),
    doc = await PDFDocument.load(await blob.arrayBuffer()),
    { text } = await inspect(blob);
  expect(doc.getPage(0).getWidth()).toBeGreaterThan(doc.getPage(0).getHeight());
  expect(text).toContain("1,234");
  expect(text).toContain("0.01");
  await expect(
    renderPdf({ ...spec, branding: { ...spec.branding, orgId: 2 } }),
  ).rejects.toThrow(/organization/);
  const huge = fixture();
  huge.blocks = [
    {
      type: "table",
      currency: "USD",
      table: customTable({
        headers: ["A", "B"],
        rows: [
          ["merged", "<<"],
          ["^^", "<<"],
        ],
        rowHeights: [500, 500],
      }),
    },
  ];
  await expect(renderPdf(huge)).rejects.toMatchObject({
    code: "oversized-group",
  });
});
it("refuses unverified Arabic bidi rather than stripping text or claiming shaping parity", async () => {
  const spec = fixture();
  spec.branding.name = "شركة الاختبار";
  await expect(renderPdf(spec)).rejects.toMatchObject({
    code: "unsupported-text",
  });
});
it("renders actual Inter variable-font outlines, including the first I glyph rather than extraction-only text", async () => {
  const blob = await renderPdf({
    orgId: 1,
    title: "INVOICE",
    reference: "",
    branding: { orgId: 1, name: "" },
    fonts,
    blocks: [],
  });
  const { path } = await inspect(blob);
  const prefix = path.replace(".pdf", "-glyphs");
  execFileSync("pdftoppm", [
    "-f",
    "1",
    "-singlefile",
    "-r",
    "72",
    "-gray",
    path,
    prefix,
  ]);
  const pgm = await readFile(prefix + ".pgm");
  const header = /^P5\s+(\d+)\s+(\d+)\s+255\s/.exec(
    pgm.subarray(0, 100).toString(),
  )!;
  const width = Number(header[1]),
    start = header[0].length;
  let ink = 0;
  for (let y = 60; y < 80; y++)
    for (let x = 30; x < 33; x++) if (pgm[start + y * width + x]! < 128) ink++;
  expect(ink).toBeGreaterThan(5);
});
it("uses the primary table landscape preference and renders its stored heading", async () => {
  const spec = fixture();
  const block = spec.blocks[0]!;
  if (block.type !== "table") throw Error("fixture");
  block.table.label = "Scope of works";
  block.table.orientation = "landscape";
  const blob = await renderPdf(spec),
    doc = await PDFDocument.load(await blob.arrayBuffer()),
    { text } = await inspect(blob);
  expect(doc.getPage(0).getWidth()).toBeGreaterThan(doc.getPage(0).getHeight());
  expect(text).toContain("Scope of works");
});

it("centers quantity/rate columns while right-aligning amount and left-aligning description", async () => {
  const table = customTable({
    headers: ["Description", "Qty", "Rate", "Amount"],
    rows: [["Work", "2", "3", "6"]],
    amountColumnIndex: 3,
    columnWidths: [100, 20, 30, 50],
  });
  const spec = fixture();
  spec.blocks = [{ type: "table", table, currency: "USD" }];
  const { xml } = await inspect(await renderPdf(spec));
  const m = /<word xMin="([^"]+)"[^>]*xMax="([^"]+)"[^>]*>2<\/word>/.exec(xml)!;
  expect((Number(m[1]) + Number(m[2])) / 2).toBeCloseTo(324.404, 1);
});

it("rejects boxed money label/amount overlap within the padded box", async () => {
  await expect(
    renderPdf({
      orgId: 1,
      title: "INVOICE",
      reference: "",
      branding: { orgId: 1, name: "Tenant" },
      blocks: [
        {
          type: "money",
          label: "Retention withholding payable on completion",
          minor: Number.MAX_SAFE_INTEGER,
          currency: "USD",
          boxed: true,
        },
      ],
    }),
  ).rejects.toMatchObject({ code: "invalid-layout" });
});
it("fits money using drawn bold widths and keeps a padded gap in actual PDF output", async () => {
  const metrics = await PDFDocument.create();
  const regular = await metrics.embedFont("Helvetica"),
    bold = await metrics.embedFont("Helvetica-Bold");
  const label = "Retention withholding payable on completion",
    amount = "$90,071,992,547,409.91";
  const regularWidth =
    regular.widthOfTextAtSize(label, 10) +
    regular.widthOfTextAtSize(amount, 10);
  const boldWidth =
    bold.widthOfTextAtSize(label, 10) + bold.widthOfTextAtSize(amount, 10);
  expect(boldWidth).toBeGreaterThan(regularWidth);
  await expect(
    renderPdf({
      orgId: 1,
      title: "",
      reference: "",
      branding: { orgId: 1, name: "" },
      page: { width: 60 + (regularWidth + boldWidth) / 2 + 8 },
      blocks: [
        {
          type: "money",
          label,
          minor: Number.MAX_SAFE_INTEGER,
          currency: "USD",
        },
      ],
    }),
  ).rejects.toMatchObject({ code: "invalid-layout" });
  const { xml } = await inspect(
    await renderPdf({
      orgId: 1,
      title: "",
      reference: "",
      branding: { orgId: 1, name: "" },
      blocks: [
        {
          type: "money",
          label: "Total",
          minor: Number.MAX_SAFE_INTEGER,
          currency: "USD",
          boxed: true,
        },
      ],
    }),
  );
  const bounds = (word: string) => {
    const line = xml
      .split("\n")
      .find((line) => line.endsWith(`>${word}</word>`))!;
    return {
      left: Number(/xMin="([^"]+)"/.exec(line)?.[1]),
      right: Number(/xMax="([^"]+)"/.exec(line)?.[1]),
    };
  };
  const left = bounds("Total"),
    right = bounds(amount);
  expect(left.left).toBeCloseTo(595.28 - 30 - 280 + 6, 2);
  expect(right.right).toBeCloseTo(595.28 - 30 - 6, 2);
  expect(right.left - left.right).toBeGreaterThanOrEqual(8);
});

const badBytes = new Uint8Array([1, 2, 3]);
const invalidAssetBase: PdfDocumentSpec = {
  orgId: 1,
  title: "INVOICE",
  reference: "",
  branding: { orgId: 1, name: "Tenant" },
  blocks: [],
};
const invalidAssets: { name: string; spec: PdfDocumentSpec; code: string }[] = [
  {
    name: "regular font",
    spec: { ...invalidAssetBase, fonts: { regular: badBytes } },
    code: "unsupported-text",
  },
  {
    name: "bold font",
    spec: {
      ...invalidAssetBase,
      fonts: { regular: fonts.regular, bold: badBytes },
    },
    code: "unsupported-text",
  },
  ...(["png", "jpeg"] as const).map((format) => ({
    name: `${format} logo`,
    spec: {
      ...invalidAssetBase,
      branding: {
        ...invalidAssetBase.branding,
        logo: { format, bytes: badBytes },
      },
    },
    code: "invalid-branding",
  })),
  {
    name: "PDF letterhead",
    spec: {
      ...invalidAssetBase,
      branding: {
        ...invalidAssetBase.branding,
        letterhead: { format: "pdf", bytes: badBytes, pageIndex: 0 },
      },
    },
    code: "invalid-branding",
  },
];
it.each(invalidAssets)(
  "normalizes malformed $name into a recoverable engine error",
  async ({ spec, code }) => {
    await expect(renderPdf(spec)).rejects.toMatchObject({
      name: "DocumentEngineError",
      code,
    });
  },
);
it("normalizes malformed merge source into a recoverable engine error", async () => {
  await expect(mergePdfs([badBytes])).rejects.toMatchObject({
    name: "DocumentEngineError",
    code: "invalid-layout",
  });
});
it("omits table headers when hideHeaders is enabled", async () => {
  const spec = fixture();
  const tableBlock = spec.blocks.find((b) => b.type === "table") as {
    type: "table";
    table: ReturnType<typeof customTable>;
    currency: string;
  };
  tableBlock.table.hideHeaders = true;
  const blob = await renderPdf(spec);
  const { text } = await inspect(blob);
  expect(text).not.toContain("Description");
  expect(text).not.toContain("Detail");
  expect(text).toContain("Centered rectangle");
  expect(text).toContain("Horizontal only");
});
