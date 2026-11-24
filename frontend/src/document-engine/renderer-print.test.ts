// @vitest-environment node
import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  PDFArray,
  PDFDocument,
  PDFStream,
  StandardFonts,
  decodePDFRawStream,
} from "pdf-lib";
import { customTable } from "../domain/custom-table";
import { renderPdfBytes } from "./renderer";
import { specNeedsShaping } from "./spec-text";
import type { PdfBlock, PdfDocumentSpec } from "./types";

// Print-correctness checks read from the content stream; nothing here needs pdftotext. Text is the standard Helvetica.

/* ---------------------------------------------------------------- helpers */

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (bytes: Uint8Array) => {
  let c = 0xffffffff;
  for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type: string, data: Uint8Array) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set([...type].map((ch) => ch.charCodeAt(0)), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
/** A grey PNG of the given size: enough for the engine to embed and scale. */
function png(width: number, height: number): Uint8Array {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, 0, 0, 0, 0], 8);
  const raw = new Uint8Array((width + 1) * height);
  for (let row = 0; row < height; row++)
    raw.fill(90, row * (width + 1) + 1, (row + 1) * (width + 1));
  return Uint8Array.from(
    [
      new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk("IHDR", header),
      chunk("IDAT", deflateSync(raw)),
      chunk("IEND", new Uint8Array()),
    ].flatMap((part) => [...part]),
  );
}
async function pageStreams(bytes: Uint8Array): Promise<string[]> {
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map((page) => {
    const contents = page.node.Contents();
    const streams =
      contents instanceof PDFArray
        ? Array.from({ length: contents.size() }, (_, i) =>
            contents.lookup(i, PDFStream),
          )
        : [contents as PDFStream];
    return streams
      .map((s) =>
        Buffer.from(
          decodePDFRawStream(
            s as Parameters<typeof decodePDFRawStream>[0],
          ).decode(),
        ).toString("latin1"),
      )
      .join("\n");
  });
}
type Run = { text: string; x: number; y: number };
const runsOf = (stream: string): Run[] =>
  [
    ...stream.matchAll(
      /1 0 0 1 (-?[0-9.]+) (-?[0-9.]+) Tm[\s\S]*?<([0-9A-Fa-f]*)> Tj/g,
    ),
  ].map((m) => ({
    x: Number(m[1]),
    y: Number(m[2]),
    text: Buffer.from(m[3]!, "hex").toString("latin1"),
  }));
async function render(spec: PdfDocumentSpec) {
  const streams = await pageStreams(await renderPdfBytes(spec));
  return { streams, pages: streams.map(runsOf) };
}
const base = (
  blocks: PdfBlock[],
  extra: Partial<PdfDocumentSpec> = {},
): PdfDocumentSpec => ({
  orgId: 1,
  title: "INVOICE",
  reference: "INV-001",
  branding: { orgId: 1, name: "Tenant One" },
  blocks,
  ...extra,
});
const helvetica = async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  return (text: string, size: number) => font.widthOfTextAtSize(text, size);
};

/* ----------------------------------------------------- column alignment */

describe("table column alignment", () => {
  const table = (extra: Partial<Parameters<typeof customTable>[0]> = {}) =>
    customTable({
      headers: ["A", "B", "C"],
      rows: [["xx", "yy", "zz"]],
      columnWidths: [100, 100, 100],
      ...extra,
    });
  const xOf = (runs: Run[], text: string) =>
    runs.find((r) => r.text === text)!.x;

  it("honours a per-column alignment and keeps the engine default where it is null", async () => {
    const width = await helvetica();
    const colWidth = (595.28 - 60) / 3;
    const left = (c: number) => 30 + c * colWidth + 5;
    const right = (c: number, w: number) => 30 + (c + 1) * colWidth - 5 - w;
    const centre = (c: number, w: number) =>
      30 + c * colWidth + (colWidth - w) / 2;

    const plain = await render(
      base([{ type: "table", table: table(), currency: "USD" }]),
    );
    expect(xOf(plain.pages[0]!, "xx")).toBeCloseTo(left(0), 1);
    expect(xOf(plain.pages[0]!, "yy")).toBeCloseTo(
      centre(1, width("yy", 9.5)),
      1,
    );
    expect(xOf(plain.pages[0]!, "zz")).toBeCloseTo(
      centre(2, width("zz", 9.5)),
      1,
    );

    const aligned = await render(
      base([
        {
          type: "table",
          table: table(),
          currency: "USD",
          columnAlign: ["right", "left", null],
        },
      ]),
    );
    expect(xOf(aligned.pages[0]!, "xx")).toBeCloseTo(
      right(0, width("xx", 9.5)),
      1,
    );
    expect(xOf(aligned.pages[0]!, "yy")).toBeCloseTo(left(1), 1);
    // null keeps the default: centred
    expect(xOf(aligned.pages[0]!, "zz")).toBeCloseTo(
      centre(2, width("zz", 9.5)),
      1,
    );
  });

  it("lets an explicit alignment win over the amount column's default", async () => {
    const width = await helvetica();
    const colWidth = (595.28 - 60) / 3;
    const withAmount = (columnAlign?: ("left" | "center" | "right" | null)[]) =>
      render(
        base([
          {
            type: "table",
            table: table({ amountColumnIndex: 2 }),
            currency: "USD",
            ...(columnAlign ? { columnAlign } : {}),
          },
        ]),
      );
    const def = await withAmount();
    expect(xOf(def.pages[0]!, "zz")).toBeCloseTo(
      30 + 3 * colWidth - 5 - width("zz", 9.5),
      1,
    );
    const left = await withAmount([null, null, "left"]);
    expect(xOf(left.pages[0]!, "zz")).toBeCloseTo(30 + 2 * colWidth + 5, 1);
  });

  it("is a no-op when no alignment is given: the stream is identical to an all-null alignment", async () => {
    const block = { type: "table" as const, table: table(), currency: "USD" };
    const a = await render(base([block]));
    const b = await render(
      base([{ ...block, columnAlign: [null, null, null] }]),
    );
    expect(b.streams).toEqual(a.streams);
  });
});

/* ------------------------------------------------ stranded heading, lonely totals */

describe("table pagination", () => {
  const rows = Array.from({ length: 12 }, (_, i) => [`row-${i}`, "1"]);
  const spec = (spacer: number, money: PdfBlock[]): PdfDocumentSpec =>
    base(
      [
        { type: "spacer", height: spacer },
        {
          type: "table",
          currency: "USD",
          table: customTable({
            headers: ["Description", "Amount"],
            rows,
            amountColumnIndex: 1,
          }),
        },
        ...money,
      ],
      { page: { width: 400, height: 400, margin: 20 } },
    );
  const total: PdfBlock = {
    type: "money",
    label: "Total",
    minor: 1200,
    currency: "USD",
  };
  const sweep = Array.from({ length: 70 }, (_, i) => i * 5);

  it("never leaves a table heading without a row under it, wherever the page break falls", async () => {
    for (const spacer of sweep) {
      const { pages } = await render(spec(spacer, [total]));
      for (const [index, runs] of pages.entries()) {
        const head = runs.find((r) => r.text === "Description");
        if (!head) continue;
        expect(
          runs.some((r) => r.text.startsWith("row-") && r.y < head.y),
          `spacer ${spacer}, page ${index + 1}`,
        ).toBe(true);
      }
    }
  });

  it("never leaves the totals alone on a page: the last row group moves with them", async () => {
    let moved = 0;
    for (const spacer of sweep) {
      const { pages } = await render(spec(spacer, [total]));
      expect(pages.length).toBeLessThanOrEqual(2);
      const last = pages.at(-1)!;
      expect(
        last.some((r) => r.text.startsWith("row-")),
        `spacer ${spacer}`,
      ).toBe(true);
      expect(last.some((r) => r.text === "Total")).toBe(true);
      // All twelve rows are still printed exactly once.
      expect(
        pages.flat().filter((r) => r.text.startsWith("row-")),
      ).toHaveLength(12);
      if (pages.length === 2 && pages[0]!.every((r) => r.text !== "row-11"))
        moved++;
    }
    expect(moved).toBeGreaterThan(0);
  });

  it("keeps a run of summary rows together with the last rows of the table", async () => {
    const run: PdfBlock[] = ["Subtotal", "Tax", "Total"].map((label) => ({
      type: "money" as const,
      label,
      minor: 100,
      currency: "USD",
    }));
    for (const spacer of sweep) {
      const { pages } = await render(spec(spacer, run));
      const last = pages.at(-1)!;
      for (const label of ["Subtotal", "Tax", "Total"])
        expect(
          last.some((r) => r.text === label),
          `spacer ${spacer} ${label}`,
        ).toBe(true);
      expect(
        last.some((r) => r.text.startsWith("row-")),
        `spacer ${spacer}`,
      ).toBe(true);
    }
  });

  it("does not move anything when the table and totals already fit together", async () => {
    const short = spec(0, [total]);
    const block = short.blocks[1]!;
    if (block.type !== "table") throw Error("fixture");
    block.table.rows = block.table.rows.slice(0, 5);
    const { pages } = await render(short);
    expect(pages).toHaveLength(1);
  });

  it("keeps a table label with its heading and first row", async () => {
    for (const spacer of sweep) {
      const labelled = spec(spacer, [total]);
      const block = labelled.blocks[1]!;
      if (block.type !== "table") throw Error("fixture");
      block.table.label = "Scope of works";
      const { pages } = await render(labelled);
      for (const [index, runs] of pages.entries()) {
        if (!runs.some((r) => r.text === "Scope of works")) continue;
        expect(
          runs.some((r) => r.text === "Description"),
          `spacer ${spacer}, page ${index + 1}`,
        ).toBe(true);
        expect(runs.some((r) => r.text === "row-0")).toBe(true);
      }
    }
  });
});

/* ------------------------------------------------------ long unbroken text */

describe("unbroken long strings", () => {
  const iban = "AE07" + "0331234567890123456789".repeat(3) + "1234567890";
  const pieces = (runs: Run[], whole: string, minLength = 3) =>
    runs
      .filter((r) => r.text.length >= minLength && whole.includes(r.text))
      .sort((a, b) => b.y - a.y);
  const narrow = { page: { width: 200, height: 400, margin: 30 } };

  it("breaks an 80-character IBAN in a note by character instead of failing", async () => {
    expect(iban).toHaveLength(80);
    const width = await helvetica();
    const { pages } = await render(
      base([{ type: "text", text: iban }], narrow),
    );
    const parts = pieces(pages[0]!, iban);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.map((p) => p.text).join("")).toBe(iban);
    for (const part of parts)
      expect(width(part.text, 10)).toBeLessThanOrEqual(140.01);
  });

  it("wraps the words around a long string as usual", async () => {
    const { pages } = await render(
      base([{ type: "text", text: `Pay to ${iban} today` }], narrow),
    );
    const texts = pages[0]!.map((r) => r.text);
    expect(texts).toContain("Pay to");
    expect(texts.some((t) => t.endsWith("today"))).toBe(true);
  });

  it("breaks a long URL in a table cell and keeps the table's font", async () => {
    const url = "https://example.com/" + "abcdefghij".repeat(12);
    const { pages, streams } = await render(
      base([
        {
          type: "table",
          currency: "USD",
          table: customTable({
            headers: ["Description", "Link", "Amount"],
            rows: [["Web", url, "10"]],
            amountColumnIndex: 2,
          }),
        },
      ]),
    );
    const parts = pieces(pages[0]!, url);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.map((p) => p.text).join("")).toBe(url);
    expect(pages[0]!.map((r) => r.text)).toEqual(
      expect.arrayContaining(["Description", "Link", "Amount", "Web", "10"]),
    );
    // The long string did not shrink the whole table to the minimum size.
    expect(streams[0]).toMatch(/ 9\.5 Tf/);
  });

  it("breaks a long column heading", async () => {
    const heading = "HEAD" + "ABCDEFGHIJKLMNOPQRSTUVWXYZ".repeat(3);
    const { pages } = await render(
      base([
        {
          type: "table",
          currency: "USD",
          table: customTable({
            headers: ["Description", heading, "Amount"],
            rows: [["Web", "x", "10"]],
          }),
        },
      ]),
    );
    const parts = pieces(pages[0]!, heading, 1);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.map((p) => p.text).join("")).toBe(heading);
  });

  it("breaks headings of a very dense table at the minimum font size instead of failing", async () => {
    const headers = Array.from({ length: 20 }, (_, i) => `Heading${i}`);
    const { pages } = await render(
      base([
        {
          type: "table",
          currency: "USD",
          table: customTable({ headers, rows: [headers.map(() => "1")] }),
        },
      ]),
    );
    expect(pages.length).toBeGreaterThan(0);
    const joined = pages[0]!.map((r) => r.text).join("");
    expect(joined).toContain("Heading0");
    expect(joined).toContain("19");
  });

  it("breaks a long word in the footer note", async () => {
    const { pages } = await render(
      base([{ type: "text", text: "Body" }], { ...narrow, footerNote: iban }),
    );
    expect(
      pieces(pages[0]!, iban)
        .map((p) => p.text)
        .join(""),
    ).toBe(iban);
  });

  it("keeps a long word in a side-by-side cell whole, so the cells still fall back to stacking", async () => {
    const { pages } = await render(
      base(
        [
          {
            type: "columns",
            cells: [
              { widthPct: 50, blocks: [{ type: "text", text: iban }] },
              { widthPct: 50, blocks: [{ type: "text", text: "Right" }] },
            ],
          },
        ],
        { page: { width: 300, height: 400, margin: 30 } },
      ),
    );
    const right = pages[0]!.find((r) => r.text === "Right")!;
    // Stacked under the first cell and starting at the left margin, not beside it.
    expect(right.x).toBeCloseTo(30, 1);
    expect(
      pieces(pages[0]!, iban)
        .map((p) => p.text)
        .join(""),
    ).toBe(iban);
  });
});

/* ------------------------------------------------------------ letterhead */

describe("letterhead scaling", () => {
  const A4 = { width: 595.28, height: 841.89 };
  /** The placement of the first drawn picture: translation and scale of its `Do`. */
  const placement = (stream: string) => {
    const m =
      /q\n1 0 0 1 (-?[0-9.]+) (-?[0-9.]+) cm\n1 0 0 1 0 0 cm\n(-?[0-9.]+) 0 0 (-?[0-9.]+) 0 0 cm\n1 0 0 1 0 0 cm\n\/\S+ Do\nQ/.exec(
        stream,
      )!;
    return {
      x: Number(m[1]),
      y: Number(m[2]),
      a: Number(m[3]),
      d: Number(m[4]),
    };
  };
  const pdfLetterhead = async (width: number, height: number) => {
    const source = await PDFDocument.create();
    source.addPage([width, height]).drawText("LH", { x: 10, y: 10 });
    return { format: "pdf" as const, bytes: await source.save(), pageIndex: 0 };
  };
  const withLetterhead = (
    letterhead: NonNullable<PdfDocumentSpec["branding"]["letterhead"]>,
  ) =>
    base([{ type: "text", text: "Body" }], {
      branding: { orgId: 1, name: "Tenant One", letterhead },
    });

  it("stretches an image whose aspect ratio matches the page, exactly as before", async () => {
    // 595 x 842 is within 1% of A4 (595.28 x 841.89).
    const { streams } = await render(
      withLetterhead({ format: "png", bytes: png(595, 842) }),
    );
    expect(placement(streams[0]!)).toEqual({
      x: 0,
      y: 0,
      a: A4.width,
      d: A4.height,
    });
  });

  it("scales a wider image uniformly to fit and centres it", async () => {
    const { streams } = await render(
      withLetterhead({ format: "png", bytes: png(400, 200) }),
    );
    const p = placement(streams[0]!);
    expect(p.a).toBeCloseTo(A4.width, 2);
    expect(p.d).toBeCloseTo(A4.width / 2, 2);
    expect(p.a / p.d).toBeCloseTo(2, 3);
    expect(p.x).toBeCloseTo(0, 2);
    expect(p.y).toBeCloseTo((A4.height - A4.width / 2) / 2, 2);
  });

  it("scales a taller image uniformly to fit and centres it", async () => {
    const { streams } = await render(
      withLetterhead({ format: "png", bytes: png(300, 1000) }),
    );
    const p = placement(streams[0]!);
    expect(p.d).toBeCloseTo(A4.height, 2);
    expect(p.a).toBeCloseTo(A4.height * 0.3, 2);
    expect(p.y).toBeCloseTo(0, 2);
    expect(p.x).toBeCloseTo((A4.width - A4.height * 0.3) / 2, 2);
  });

  it("stretches an embedded PDF page that matches the page's aspect ratio, exactly as before", async () => {
    const { streams } = await render(
      withLetterhead(await pdfLetterhead(595, 842)),
    );
    const p = placement(streams[0]!);
    expect(p.x).toBe(0);
    expect(p.y).toBe(0);
    expect(p.a * 595).toBeCloseTo(A4.width, 3);
    expect(p.d * 842).toBeCloseTo(A4.height, 3);
  });

  it("scales a landscape PDF page to fit the portrait page and centres it", async () => {
    const { streams } = await render(
      withLetterhead(await pdfLetterhead(842, 595)),
    );
    const p = placement(streams[0]!);
    expect(p.a).toBeCloseTo(p.d, 6);
    expect(842 * p.a).toBeCloseTo(A4.width, 3);
    expect(595 * p.d).toBeCloseTo((A4.width * 595) / 842, 3);
    expect(p.x).toBeCloseTo(0, 3);
    expect(p.y).toBeCloseTo((A4.height - 595 * p.d) / 2, 3);
  });

  it("scales the PDF page by its MediaBox size when the box does not start at the origin", async () => {
    const source = await PDFDocument.create();
    const page = source.addPage([1000, 1000]);
    page.setMediaBox(50, 50, 842, 595);
    page.drawText("LH", { x: 60, y: 60 });
    const { streams } = await render(
      withLetterhead({
        format: "pdf",
        bytes: await source.save(),
        pageIndex: 0,
      }),
    );
    const p = placement(streams[0]!);
    expect(842 * p.a).toBeCloseTo(A4.width, 3);
    expect(p.a).toBeCloseTo(p.d, 6);
  });

  it("draws the same placement on every page", async () => {
    const spec = withLetterhead({ format: "png", bytes: png(400, 200) });
    spec.blocks.push({ type: "page-break" }, { type: "text", text: "Two" });
    const { streams } = await render(spec);
    expect(streams).toHaveLength(2);
    expect(placement(streams[1]!)).toEqual(placement(streams[0]!));
  });
});

/* -------------------------------------------------- Arabic anywhere in the spec */

describe("specNeedsShaping", () => {
  const arabic = "مسودة";
  const plain = base([{ type: "text", text: "Hello" }]);
  it("is false for Latin text and ignores binary data", () => {
    expect(specNeedsShaping(plain)).toBe(false);
    expect(
      specNeedsShaping({
        ...plain,
        fonts: { regular: new Uint8Array(2000).fill(200) },
        overlays: [
          {
            image: { format: "png", bytes: png(2, 2) },
            page: "all",
            x: 0,
            y: 0,
            width: 0.1,
            height: 0.1,
          },
        ],
      }),
    ).toBe(false);
  });
  it("finds Arabic only in the footer note", () => {
    expect(specNeedsShaping({ ...plain, footerNote: arabic })).toBe(true);
  });
  it("finds Arabic only in the watermark", () => {
    expect(
      specNeedsShaping({ ...plain, page: { watermark: { text: arabic } } }),
    ).toBe(true);
  });
  it("finds Arabic only in a nested column cell or a table cell", () => {
    expect(
      specNeedsShaping(
        base([
          {
            type: "columns",
            cells: [
              { widthPct: 50, blocks: [{ type: "text", text: arabic }] },
            ],
          },
        ]),
      ),
    ).toBe(true);
    expect(
      specNeedsShaping(
        base([
          {
            type: "table",
            currency: "USD",
            table: customTable({ headers: ["A"], rows: [[arabic]] }),
          },
        ]),
      ),
    ).toBe(true);
  });
  it("finds Arabic in the table label, branding and money labels", () => {
    expect(
      specNeedsShaping(
        base([
          {
            type: "table",
            currency: "USD",
            table: customTable({
              headers: ["A"],
              rows: [["1"]],
              label: arabic,
            }),
          },
        ]),
      ),
    ).toBe(true);
    expect(
      specNeedsShaping({
        ...plain,
        branding: { orgId: 1, name: "X", details: [arabic] },
      }),
    ).toBe(true);
    expect(
      specNeedsShaping(
        base([{ type: "money", label: arabic, minor: 1, currency: "USD" }]),
      ),
    ).toBe(true);
  });
  it("does not look inside the shaper or the fonts", () => {
    expect(
      specNeedsShaping({
        ...plain,
        shaper: { note: arabic } as unknown as PdfDocumentSpec["shaper"],
        fonts: {
          regular: new Uint8Array(1),
          note: arabic,
        } as unknown as PdfDocumentSpec["fonts"],
      }),
    ).toBe(false);
  });
});
