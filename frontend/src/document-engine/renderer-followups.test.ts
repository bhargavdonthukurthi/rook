// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  PDFArray,
  PDFDocument,
  PDFStream,
  StandardFonts,
  PDFName,
  PDFNumber,
  degrees,
  decodePDFRawStream,
} from "pdf-lib";
import { renderPdfBytes } from "./renderer";
import { bidiRuns } from "./text-shaping";
import type { PdfDocumentSpec } from "./types";

// Content-stream checks only: nothing here needs pdftotext. Text is the standard Helvetica (no font files).

const DOT = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    "base64",
  ),
);
const ARABIC_DATE = "التاريخ";

/** The page's content stream, with the random-looking suffix of font and image names removed. */
async function stream(bytes: Uint8Array, pageIndex = 0): Promise<string> {
  const doc = await PDFDocument.load(bytes);
  const contents = doc.getPages()[pageIndex]!.node.Contents();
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
    .join("\n")
    .replace(/-\d{6,}/g, "");
}
function draws(content: string) {
  return [
    ...content.matchAll(
      /q\nBT\n([^\n]+) rg\n\/\S+ ([0-9.]+) Tf\n[^\n]*TL\n1 0 0 1 (-?[0-9.]+) (-?[0-9.]+) Tm\n<([0-9A-F]*)> Tj/g,
    ),
  ].map((m) => ({
    size: Number(m[2]),
    x: Number(m[3]),
    y: Number(m[4]),
    text: Buffer.from(m[5]!, "hex").toString("latin1"),
  }));
}
function pictures(content: string) {
  return [
    ...content.matchAll(
      /q\n1 0 0 1 (-?[0-9.]+) (-?[0-9.]+) cm\n1 0 0 1 0 0 cm\n(-?[0-9.]+) 0 0 (-?[0-9.]+) 0 0 cm\n1 0 0 1 0 0 cm\n\/\S+ Do\nQ/g,
    ),
  ].map((m) => ({
    x: Number(m[1]),
    y: Number(m[2]),
    width: Number(m[3]),
    height: Number(m[4]),
  }));
}
async function helvetica(text: string, size: number, bold = false) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(
    bold ? StandardFonts.HelveticaBold : StandardFonts.Helvetica,
  );
  return font.widthOfTextAtSize(text, size);
}

/** A shaper whose pictures are 5 pt per character wide and 10 pt high, and that remembers what it was asked to shape. */
function recordingShaper() {
  const shaped: string[] = [];
  const shaper: NonNullable<PdfDocumentSpec["shaper"]> = {
    measure: (value) => value.length * 5,
    rasterize: async (value) => {
      shaped.push(value);
      return {
        image: { bytes: DOT, format: "png" },
        width: value.length * 5,
        height: 10,
        baselineFromTop: 8,
        offsetX: 0,
      };
    },
  };
  return { shaper, shaped };
}
const spec = (
  blocks: PdfDocumentSpec["blocks"],
  shaper?: PdfDocumentSpec["shaper"],
  page?: PdfDocumentSpec["page"],
): PdfDocumentSpec => ({
  orgId: 1,
  title: "LETTER",
  reference: "L-1",
  branding: { orgId: 1, name: "Tenant One" },
  blocks,
  ...(shaper ? { shaper } : {}),
  ...(page ? { page } : {}),
});

describe("bidiRuns", () => {
  it("keeps a line that starts with an RTL letter, or has none, as one run", () => {
    expect(bidiRuns(`${ARABIC_DATE}: ____`)).toEqual([
      { text: `${ARABIC_DATE}: ____`, rtl: true },
    ]);
    expect(bidiRuns("Date: ____")).toEqual([
      { text: "Date: ____", rtl: true },
    ]);
    expect(bidiRuns("____")).toHaveLength(1);
  });
  it("splits a left-to-right line into the English part, the Arabic word and the blank", () => {
    expect(bidiRuns(`Date / ${ARABIC_DATE}: ____________`)).toEqual([
      { text: "Date / ", rtl: false },
      { text: ARABIC_DATE, rtl: true },
      { text: ": ____________", rtl: false },
    ]);
  });
  it("keeps spaces and digits between Arabic words in one RTL run", () => {
    const runs = bidiRuns("Total / المبلغ 5 الكلي");
    expect(runs.map((r) => r.rtl)).toEqual([false, true]);
    expect(runs[1]!.text).toBe("المبلغ 5 الكلي");
  });
  it("lets a Latin word between Arabic words split the runs in reading order", () => {
    expect(
      bidiRuns("Note: كتاب Excel جديد").map((r) => [r.text, r.rtl]),
    ).toEqual([
      ["Note: ", false],
      ["كتاب", true],
      [" Excel ", false],
      ["جديد", true],
    ]);
  });
});

describe("a bilingual label line prints in reading order", () => {
  it("draws 'Date / ', the Arabic word as its own picture, then the blank, left to right", async () => {
    const { shaper, shaped } = recordingShaper();
    const line = `Date / ${ARABIC_DATE}: ____________`;
    const bytes = await renderPdfBytes(
      spec([{ type: "text", text: line }], shaper),
    );
    const content = await stream(bytes);
    // The Arabic word alone went to the shaper; the English label and the blank are ordinary text.
    expect(shaped).toEqual([ARABIC_DATE]);
    const english = draws(content).find((d) => d.text === "Date / ")!;
    const blank = draws(content).find((d) => d.text === ": ____________")!;
    const arabic = pictures(content).find(
      (p) => p.width === ARABIC_DATE.length * 5,
    )!;
    expect(english && blank && arabic).toBeTruthy();
    const size = english.size;
    expect(arabic.x).toBeCloseTo(english.x + (await helvetica("Date / ", size)));
    expect(blank.x).toBeCloseTo(arabic.x + ARABIC_DATE.length * 5);
    expect(english.x).toBeLessThan(arabic.x);
    expect(arabic.x).toBeLessThan(blank.x);
  });

  it("an Arabic-first line is still one picture, exactly as before", async () => {
    const { shaper, shaped } = recordingShaper();
    const line = `${ARABIC_DATE}: ____________`;
    await renderPdfBytes(spec([{ type: "text", text: line }], shaper));
    expect(shaped).toEqual([line]);
  });

  it("measures the mixed line as the sum of its parts so right alignment lands on the margin", async () => {
    const { shaper } = recordingShaper();
    const line = `Date / ${ARABIC_DATE}`;
    const bytes = await renderPdfBytes(
      spec([{ type: "text", text: line, align: "right" }], shaper),
    );
    const content = await stream(bytes);
    const arabic = pictures(content).find(
      (p) => p.width === ARABIC_DATE.length * 5,
    )!;
    // Right aligned: the line ends on the right margin, which is where the Arabic word ends.
    expect(arabic.x + arabic.width).toBeCloseTo(595.28 - 30);
  });
});

/** Every picture drawn rotated 45 degrees (the watermark), in drawing order, with its origin and size. */
function rotatedPictures(content: string) {
  return [
    ...content.matchAll(
      /1 0 0 1 (-?[0-9.]+) (-?[0-9.]+) cm\n0\.70710\d+ 0\.70710\d+ -0\.70710\d+ 0\.70710\d+ 0 0 cm\n(-?[0-9.]+) 0 0 (-?[0-9.]+) 0 0 cm/g,
    ),
  ].map((m) => ({
    x: Number(m[1]),
    y: Number(m[2]),
    width: Number(m[3]),
    height: Number(m[4]),
    at: m.index!,
  }));
}

describe("an Arabic watermark is drawn, not skipped", () => {
  it("rasterises it through the shaper and draws it rotated, behind the content", async () => {
    const { shaper, shaped } = recordingShaper();
    const bytes = await renderPdfBytes(
      spec([{ type: "text", text: "Body" }], shaper, {
        watermark: { text: "مسودة", opacity: 0.2 },
      }),
    );
    const content = await stream(bytes);
    expect(shaped).toEqual(["مسودة"]);
    const marks = rotatedPictures(content);
    expect(marks).toHaveLength(1);
    expect(marks[0]).toMatchObject({ width: 25, height: 10 });
    // Behind the content: before the first text, and carrying the watermark opacity.
    expect(marks[0]!.at).toBeLessThan(content.indexOf("BT"));
    expect(content).toContain("/GS gs");
    // Near the middle of the page.
    expect(Math.abs(marks[0]!.x - 595.28 / 2)).toBeLessThan(40);
    expect(Math.abs(marks[0]!.y - 841.89 / 2)).toBeLessThan(40);
  });

  it("draws it on every page", async () => {
    const { shaper } = recordingShaper();
    const rows = Array.from({ length: 120 }, (_, i) => ({
      type: "text" as const,
      text: `Row ${i}`,
    }));
    const bytes = await renderPdfBytes(
      spec(rows, shaper, { watermark: { text: "مسودة" } }),
    );
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBeGreaterThan(1);
    for (let i = 0; i < doc.getPageCount(); i++)
      expect(rotatedPictures(await stream(bytes, i))).toHaveLength(1);
  });

  it("keeps the reading order of a mixed watermark: one picture per run along the 45 degree baseline", async () => {
    const { shaper, shaped } = recordingShaper();
    const bytes = await renderPdfBytes(
      spec([{ type: "text", text: "Body" }], shaper, {
        watermark: { text: "DRAFT مسودة" },
      }),
    );
    expect(shaped).toEqual(["DRAFT ", "مسودة"]);
    const [english, arabic] = rotatedPictures(await stream(bytes));
    expect(english!.x).toBeLessThan(arabic!.x);
    expect(english!.y).toBeLessThan(arabic!.y);
  });

  it("without a shaper it is the usual recoverable error, not a silent blank", async () => {
    await expect(
      renderPdfBytes(
        spec([{ type: "text", text: "Body" }], undefined, {
          watermark: { text: "مسودة" },
        }),
      ),
    ).rejects.toThrow(/shaping/i);
  });

  it("a Latin watermark is unchanged: ordinary rotated text, no pictures", async () => {
    const { shaper, shaped } = recordingShaper();
    const bytes = await renderPdfBytes(
      spec([{ type: "text", text: "Body" }], shaper, {
        watermark: { text: "DRAFT" },
      }),
    );
    expect(shaped).toEqual([]);
    expect(rotatedPictures(await stream(bytes))).toHaveLength(0);
  });
});

describe("a line feed in a rich run is a tight line break", () => {
  it("draws both lines in the same paragraph one line height apart, with the paragraph gap only after", async () => {
    const bytes = await renderPdfBytes(
      spec([
        {
          type: "rich",
          runs: [{ text: "Dear Sir,\nFish and chips" }],
        },
        { type: "rich", runs: [{ text: "Second paragraph" }] },
      ]),
    );
    const list = draws(await stream(bytes));
    const first = list.find((d) => d.text === "Dear Sir,")!;
    const second = list.find((d) => d.text === "Fish and chips")!;
    const next = list.find((d) => d.text === "Second paragraph")!;
    expect(first && second && next).toBeTruthy();
    expect(first.x).toBeCloseTo(second.x);
    const lineHeight = first.size * 1.3;
    expect(first.y - second.y).toBeCloseTo(lineHeight);
    // The next paragraph is further away than one more line: the 8 pt paragraph gap.
    expect(second.y - next.y).toBeCloseTo(lineHeight + 8);
  });

  it("a blank line between two breaks takes one line of height", async () => {
    const bytes = await renderPdfBytes(
      spec([{ type: "rich", runs: [{ text: "a\n\nb" }] }]),
    );
    const list = draws(await stream(bytes));
    const a = list.find((d) => d.text === "a")!;
    const b = list.find((d) => d.text === "b")!;
    expect(a.y - b.y).toBeCloseTo(a.size * 1.3 * 2);
  });
});

/** A one-page letterhead PDF of the given media box size whose page carries /Rotate. */
async function letterheadPdf(w: number, h: number, rotate: number) {
  const src = await PDFDocument.create();
  const page = src.addPage([w, h]);
  if (rotate % 90 === 0) page.setRotation(degrees(rotate));
  // pdf-lib refuses an odd angle, so a file with one is written by hand.
  else page.node.set(PDFName.of("Rotate"), PDFNumber.of(rotate));
  page.drawText("Letterhead", { x: 10, y: 10, size: 10 });
  return src.save();
}
/** The XObject /Matrix of the embedded letterhead page and the `cm` the engine draws it with. */
async function letterheadTransform(bytes: Uint8Array) {
  const raw = Buffer.from(bytes).toString("latin1");
  const m = /\/Matrix\s*\[\s*([^\]]+)\]/.exec(raw);
  const matrix = (m ? m[1]! : "1 0 0 1 0 0").trim().split(/\s+/).map(Number);
  const content = await stream(bytes);
  const cm = [
    ...content.matchAll(
      /1 0 0 1 (-?[0-9.]+) (-?[0-9.]+) cm\n1 0 0 1 0 0 cm\n(-?[0-9.]+) 0 0 (-?[0-9.]+) 0 0 cm\n1 0 0 1 0 0 cm\n\/EmbeddedPdfPage Do/g,
    ),
  ][0]!;
  return {
    matrix,
    x: Number(cm[1]),
    y: Number(cm[2]),
    sx: Number(cm[3]),
    sy: Number(cm[4]),
  };
}
const apply = (m: number[], x: number, y: number): [number, number] => [
  m[0]! * x + m[2]! * y + m[4]!,
  m[1]! * x + m[3]! * y + m[5]!,
];

describe("a PDF letterhead page with /Rotate is drawn upright, contained and centred", () => {
  const A4W = 595.28,
    A4H = 841.89;
  const render = async (w: number, h: number, rotate: number) =>
    renderPdfBytes({
      ...spec([{ type: "text", text: "Body" }]),
      branding: {
        orgId: 1,
        name: "Tenant One",
        letterhead: {
          format: "pdf",
          bytes: await letterheadPdf(w, h, rotate),
          pageIndex: 0,
        },
      },
    });

  it("Rotate 0 keeps the identity embedding", async () => {
    const t = await letterheadTransform(await render(200, 100, 0));
    expect(t.matrix).toEqual([1, 0, 0, 1, 0, 0]);
  });

  it("Rotate 90: a 200 x 100 box shows as 100 x 200, scaled to the page height and centred", async () => {
    const t = await letterheadTransform(await render(200, 100, 90));
    // The page shows 100 wide x 200 high, so it is limited by the page height.
    const fit = A4H / 200;
    expect(t.sx).toBeCloseTo(fit);
    expect(t.sy).toBeCloseTo(fit);
    expect(t.x).toBeCloseTo((A4W - 100 * fit) / 2);
    expect(t.y).toBeCloseTo(0);
    // The content's top-left corner (0, 100) lands on the shown page's top-right corner.
    const [px, py] = apply(t.matrix, 0, 100);
    expect([px, py]).toEqual([100, 200]);
    // Its bottom-left corner (0, 0) lands on the top-left corner of the shown page.
    expect(apply(t.matrix, 0, 0)).toEqual([0, 200]);
  });

  it("Rotate 270 and 180 turn the content the other ways", async () => {
    const r270 = await letterheadTransform(await render(200, 100, 270));
    expect(apply(r270.matrix, 0, 0)).toEqual([100, 0]);
    expect(apply(r270.matrix, 200, 100)).toEqual([0, 200]);
    const r180 = await letterheadTransform(await render(200, 100, 180));
    expect(apply(r180.matrix, 0, 0)).toEqual([200, 100]);
    // A half turn keeps the 200 x 100 shape: contained by the page width.
    expect(r180.sx).toBeCloseTo(A4W / 200);
    expect(r180.y).toBeCloseTo((A4H - 100 * (A4W / 200)) / 2);
  });

  it("a rotated page that already matches the page shape fills it", async () => {
    // 842 x 595 landscape media box rotated 90 shows as 595 x 842: the A4 portrait shape.
    const t = await letterheadTransform(await render(841.89, 595.28, 90));
    expect(t.x).toBeCloseTo(0);
    expect(t.y).toBeCloseTo(0);
    expect(t.sx).toBeCloseTo(1);
  });

  it("ignores an angle that is not a multiple of 90, as viewers do", async () => {
    const t = await letterheadTransform(await render(200, 100, 45));
    expect(t.matrix).toEqual([1, 0, 0, 1, 0, 0]);
  });
});
