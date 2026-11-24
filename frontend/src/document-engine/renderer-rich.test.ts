// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  PDFArray,
  PDFDocument,
  PDFStream,
  StandardFonts,
  decodePDFRawStream,
} from "pdf-lib";
import { renderPdfBytes } from "./renderer";
import { specNeedsShaping } from "./spec-text";
import type {
  PdfBlock,
  PdfDocumentSpec,
  PdfRichText,
  PdfRun,
  PdfText,
} from "./types";

// Rich text checks read the content stream; nothing here needs pdftotext. Text is the standard Helvetica.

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
type Run = { text: string; x: number; y: number; skew: number; size: number };
/** Every drawn string with its position, italic skew (the third Tm number) and font size. */
const runsOf = (stream: string): Run[] =>
  [
    ...stream.matchAll(
      /\/\S+ (-?[0-9.]+) Tf\s+\S+ TL\s+1 (-?[0-9.]+) (-?[0-9.]+) 1 (-?[0-9.]+) (-?[0-9.]+) Tm\s+<([0-9A-Fa-f]*)> Tj/g,
    ),
  ].map((m) => ({
    size: Number(m[1]),
    skew: Number(m[3]),
    x: Number(m[4]),
    y: Number(m[5]),
    // WinAnsi: 0x95 is the bullet.
    text: Buffer.from(m[6]!, "hex").toString("latin1").replaceAll("\x95", "•"),
  }));
/** Strokes drawn as lines: `x1 y1 m x2 y2 l S`. */
const linesOf = (stream: string) =>
  [
    ...stream.matchAll(
      /(-?[0-9.]+) (-?[0-9.]+) m\s+(-?[0-9.]+) (-?[0-9.]+) l\s+S/g,
    ),
  ].map((m) => ({
    x1: Number(m[1]),
    y1: Number(m[2]),
    x2: Number(m[3]),
    y2: Number(m[4]),
  }));
const base = (
  blocks: PdfBlock[],
  extra: Partial<PdfDocumentSpec> = {},
): PdfDocumentSpec => ({
  orgId: 1,
  title: "LETTER",
  reference: "L-1",
  branding: { orgId: 1, name: "Tenant One" },
  blocks,
  ...extra,
});
async function render(blocks: PdfBlock[], extra: Partial<PdfDocumentSpec> = {}) {
  const streams = await pageStreams(await renderPdfBytes(base(blocks, extra)));
  return { streams, pages: streams.map(runsOf) };
}
const font = async () => {
  const doc = await PDFDocument.create();
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  return {
    w: (text: string, size: number) => regular.widthOfTextAtSize(text, size),
    b: (text: string, size: number) => bold.widthOfTextAtSize(text, size),
  };
};
const rich = (
  runs: PdfRun[] | string,
  extra: Partial<PdfRichText> = {},
): PdfRichText => ({
  type: "rich",
  runs: typeof runs === "string" ? [{ text: runs }] : runs,
  ...extra,
});
const text = (value: string, extra: Partial<PdfText> = {}): PdfText => ({
  type: "text",
  text: value,
  ...extra,
});
const LOREM =
  "The quick brown fox jumps over the lazy dog while the committee reviews the quarterly figures and agrees the schedule for next season.";
const MARGIN = 30,
  RIGHT = 595.28 - 30,
  AVAILABLE = 595.28 - 60;

describe("unstyled rich text prints exactly like text blocks", () => {
  it("plain paragraphs (wrapping, several, other sizes)", async () => {
    const paragraphs = [LOREM, "Short.", `${LOREM} ${LOREM}`, "AVAVAV Yo To Wa"];
    for (const baseFontSize of [undefined, 9, 11] as const) {
      const old = await render(paragraphs.map((p) => text(p)), { baseFontSize });
      const now = await render(paragraphs.map((p) => rich(p)), { baseFontSize });
      expect(now.streams).toEqual(old.streams);
    }
  });
  it("bullet and numbered items that fit one line (level 0)", async () => {
    // Inter, as in production: the standard Helvetica cannot encode the line feed of the old joined block.
    const fonts = {
      regular: new Uint8Array(readFileSync("public/fonts/documents/Inter.ttf")),
      bold: new Uint8Array(
        readFileSync("public/fonts/documents/Inter-Bold-latin.woff"),
      ),
    };
    const old = await render(
      [
        text("• first item\n• second item\n• third"),
        text("1. one\n2. two\n3. three"),
      ],
      { fonts },
    );
    const now = await render([
      rich("first item", { list: { type: "bullet", level: 0 } }),
      rich("second item", { list: { type: "bullet", level: 0 } }),
      rich("third", { list: { type: "bullet", level: 0 } }),
      rich("one", { list: { type: "number", level: 0, index: 1 } }),
      rich("two", { list: { type: "number", level: 0, index: 2 } }),
      rich("three", { list: { type: "number", level: 0, index: 3 } }),
    ], { fonts });
    expect(now.streams).toEqual(old.streams);
  });
  it("a centred or right aligned paragraph prints like the text block with that alignment", async () => {
    for (const align of ["center", "right"] as const) {
      const old = (await render([text("Aligned line", { align })])).pages[0]!;
      const now = (await render([rich("Aligned line", { align })])).pages[0]!;
      expect(now[0]!.x).toBeCloseTo(old[0]!.x, 6);
      expect(now[0]!.y).toBeCloseTo(old[0]!.y, 6);
    }
  });
  it("a heading is bold at 18/15/13/11 pt instead of the 10 pt body size (the one intended change)", async () => {
    const sizes = [18, 15, 13, 11];
    for (const [i, size] of sizes.entries()) {
      const { pages } = await render([
        rich("Title", { heading: (i + 1) as 1 | 2 | 3 | 4 }),
      ]);
      expect(pages[0]!.find((r) => r.text === "Title")!.size).toBe(size);
    }
    const scaled = await render([rich("Title", { heading: 1 })], { baseFontSize: 11 });
    expect(scaled.pages[0]!.find((r) => r.text === "Title")!.size).toBeCloseTo(19.8, 5);
  });
});

describe("inline styles", () => {
  it("draws bold, italic (skewed) and underline mid-line with the right widths", async () => {
    const { w, b } = await font();
    const { pages, streams } = await render([
      rich([
        { text: "plain " },
        { text: "bold", bold: true },
        { text: " " },
        { text: "slanted", italic: true },
        { text: " " },
        { text: "under", underline: true },
      ]),
    ]);
    const runs = pages[0]!.filter((r) => r.size === 10 && r.y < 800 && r.text !== "LETTER L-1");
    const body = runs.filter((r) => ["plain ", "bold", " ", "slanted", "under"].includes(r.text));
    const at = (t: string) => body.find((r) => r.text === t)!;
    expect(at("plain ").skew).toBe(0);
    expect(at("slanted").skew).toBeGreaterThan(0.2);
    expect(at("slanted").skew).toBeCloseTo(Math.tan((12 * Math.PI) / 180), 3);
    expect(at("bold").skew).toBe(0);
    expect(at("bold").x).toBeCloseTo(MARGIN + w("plain ", 10), 3);
    // Bold advances with the bold face; italic is measured with the regular face.
    const afterBold = at("bold").x + b("bold", 10);
    expect(body.filter((r) => r.text === " ")[0]!.x).toBeCloseTo(afterBold, 3);
    expect(at("under").x).toBeGreaterThan(at("slanted").x + w("slanted", 10));
    // One thin line under the underlined run, below its baseline.
    const strokes = linesOf(streams[0]!);
    const under = strokes.filter((l) => Math.abs(l.x1 - at("under").x) < 0.01);
    expect(under).toHaveLength(1);
    expect(under[0]!.x2 - under[0]!.x1).toBeCloseTo(w("under", 10), 3);
    expect(under[0]!.y1).toBeLessThan(at("under").y);
    expect(under[0]!.y1).toBeGreaterThan(at("under").y - 3);
  });

  it("wraps mixed runs across lines, measuring each run with its own face", async () => {
    const { w, b } = await font();
    const words = Array.from({ length: 40 }, (_, i) => `word${i}`);
    const runs: PdfRun[] = words.flatMap((word, i) => [
      { text: word, bold: i % 3 === 0 },
      { text: " " },
    ]);
    const { pages } = await render([rich(runs)]);
    const body = pages[0]!.filter((r) => /word\d/.test(r.text));
    const lines = new Set(body.map((r) => r.y.toFixed(3)));
    expect(lines.size).toBeGreaterThan(1);
    // No drawn piece ends beyond the right margin.
    for (const r of body)
      expect(r.x).toBeLessThan(RIGHT);
    // The first line holds as many words as fit when measured per run.
    const first = [...body].filter((r) => r.y === body[0]!.y);
    let width = 0;
    let fit = 0;
    for (const [i, word] of words.entries()) {
      const piece = i % 3 === 0 ? b(word, 10) : w(word, 10);
      const next = width + (fit ? w(" ", 10) : 0) + piece;
      if (next > AVAILABLE) break;
      width = next;
      fit++;
    }
    const drawn = first.map((r) => r.text).join("").split(/\s+/).filter(Boolean).length;
    expect(drawn).toBe(fit);
  });

  it("breaks a very long word inside a run instead of overflowing", async () => {
    const long = "A".repeat(200);
    const { pages } = await render([
      rich([{ text: "before " }, { text: long, bold: true }, { text: " after" }]),
    ]);
    const body = pages[0]!.map((r) => r.text).join("");
    expect(body.replaceAll(/[^A]/g, "").length).toBeGreaterThanOrEqual(200);
    expect(new Set(pages[0]!.filter((r) => /^A+$/.test(r.text)).map((r) => r.y)).size).toBeGreaterThan(1);
  });
});

describe("alignment", () => {
  it("places left, centre, right lines and keeps justify on the margins except the last line", async () => {
    const { w } = await font();
    const left = (await render([rich("Hello there", { align: "left" })])).pages[0]!.find(
      (r) => r.text === "Hello there",
    )!;
    const centre = (await render([rich("Hello there", { align: "center" })])).pages[0]!.find(
      (r) => r.text === "Hello there",
    )!;
    const right = (await render([rich("Hello there", { align: "right" })])).pages[0]!.find(
      (r) => r.text === "Hello there",
    )!;
    expect(left.x).toBeCloseTo(MARGIN, 3);
    expect(centre.x).toBeCloseTo((595.28 - w("Hello there", 10)) / 2, 3);
    expect(right.x).toBeCloseTo(RIGHT - w("Hello there", 10), 3);
  });

  it("justify stretches every line but the last to the right margin", async () => {
    const { w } = await font();
    const { pages } = await render([rich(`${LOREM} ${LOREM}`, { align: "justify" })]);
    const body = pages[0]!.filter((r) => r.size === 10 && r.text.trim() && !/LETTER|Page/.test(r.text));
    const rows = [...new Set(body.map((r) => r.y))];
    expect(rows.length).toBeGreaterThan(2);
    const ends = rows.map((y) => {
      const row = body.filter((r) => r.y === y);
      const last = row.at(-1)!;
      return { first: row[0]!.x, end: last.x + w(last.text, 10) };
    });
    for (const line of ends.slice(0, -1)) {
      expect(line.first).toBeCloseTo(MARGIN, 3);
      expect(line.end).toBeCloseTo(RIGHT, 1);
    }
    const last = ends.at(-1)!;
    expect(last.end).toBeLessThan(RIGHT - 1);
  });
});

describe("lists", () => {
  it("wrapped lines hang under the text, not the marker; nested levels indent 14 pt", async () => {
    const { w } = await font();
    const { pages } = await render([
      rich(LOREM, { list: { type: "bullet", level: 0 } }),
      rich(LOREM, { list: { type: "bullet", level: 1 } }),
    ]);
    const body = pages[0]!.filter((r) => r.size === 10 && r.text.trim() && !/LETTER|Page/.test(r.text));
    const rows = [...new Set(body.map((r) => r.y))];
    const xs = rows.map((y) => body.find((r) => r.y === y)!.x);
    const indent = w("• ", 10);
    // Level 0: marker at the margin, wrapped lines at margin + marker width.
    expect(xs[0]).toBeCloseTo(MARGIN, 3);
    expect(xs[1]).toBeCloseTo(MARGIN + indent, 3);
    // Level 1 starts 14 pt further in.
    const level1 = xs.findIndex((x, i) => i > 0 && Math.abs(x - (MARGIN + 14)) < 0.01);
    expect(level1).toBeGreaterThan(0);
    expect(xs[level1 + 1]).toBeCloseTo(MARGIN + 14 + indent, 3);
    // The first line of an item begins with its marker.
    expect(body.find((r) => r.y === rows[0])!.text.startsWith("• ")).toBe(true);
    expect(body.find((r) => r.y === rows[level1])!.text.startsWith("• ")).toBe(true);
  });

  it("styled first runs draw the marker on its own and keep the hanging indent", async () => {
    const { w } = await font();
    const { pages } = await render([
      rich([{ text: "Bold start", bold: true }, { text: " and the rest" }], {
        list: { type: "number", level: 0, index: 3 },
      }),
    ]);
    const marker = pages[0]!.find((r) => r.text === "3. ")!;
    const first = pages[0]!.find((r) => r.text === "Bold start")!;
    expect(marker.x).toBeCloseTo(MARGIN, 3);
    expect(first.x).toBeCloseTo(MARGIN + w("3. ", 10), 3);
  });

  it("numbers print the index of each item and a continued paragraph has no marker", async () => {
    const { pages } = await render([
      rich("a", { list: { type: "number", level: 0, index: 1 } }),
      rich("a1", { list: { type: "number", level: 1, index: 1 } }),
      rich("a2", { list: { type: "number", level: 1, index: 2 } }),
      rich("more", { list: { type: "number", level: 0, index: 1, continued: true } }),
      rich("b", { list: { type: "number", level: 0, index: 2 } }),
    ]);
    const strings = pages[0]!.map((r) => r.text);
    expect(strings).toContain("1. a");
    expect(strings.filter((t) => t === "1. a1" || t === "2. a2")).toHaveLength(2);
    expect(strings).toContain("2. b");
    expect(strings).toContain("more");
  });

  it("items of one list sit tight, the list is followed by the usual paragraph gap", async () => {
    const { pages } = await render([
      rich("a", { list: { type: "bullet", level: 0 } }),
      rich("b", { list: { type: "bullet", level: 0 } }),
      rich("after"),
    ]);
    const y = (t: string) => pages[0]!.find((r) => r.text === t)!.y;
    expect(y("• a") - y("• b")).toBeCloseTo(13, 3);
    expect(y("• b") - y("after")).toBeCloseTo(13 + 8, 3);
  });
});

describe("empty content, headings and pages", () => {
  it("empty or blank paragraphs print nothing and leave no gap", async () => {
    const without = await render([text("Only")]);
    const withBlank = await render([
      rich([]),
      rich("   "),
      rich([{ text: "" }, { text: " ", bold: true }]),
      text("Only"),
    ]);
    expect(withBlank.streams).toEqual(without.streams);
  });

  it("a heading keeps with the line that follows it", async () => {
    const filler = Array.from({ length: 58 }, (_, i) => text(`filler ${i}`, { keepTogether: true }));
    const { pages } = await render([
      ...filler,
      rich("Section", { heading: 2, keepWithNext: true }),
      rich("Body of the section."),
    ]);
    const where = (t: string) => pages.findIndex((p) => p.some((r) => r.text === t));
    expect(where("Section")).toBe(where("Body of the section."));
  });

  it("a long paragraph continues on the next page and no line is lost", async () => {
    const sentence = Array.from({ length: 3000 }, (_, i) => `w${i}`).join(" ");
    const { pages } = await render([rich([{ text: sentence }])]);
    expect(pages.length).toBeGreaterThan(1);
    const drawn = pages
      .flatMap((p) => p.filter((r) => /^w\d/.test(r.text)))
      .map((r) => r.text)
      .join(" ");
    expect(drawn.split(" ")).toHaveLength(3000);
    // Lines keep the paragraph's line height on both pages.
    const ys = pages[1]!.filter((r) => /^w\d/.test(r.text)).map((r) => r.y);
    expect(ys[0]! - ys[1]!).toBeCloseTo(13, 3);
  });
});

describe("side-by-side cells and shaping", () => {
  it("rich paragraphs print inside a columns cell", async () => {
    const { pages } = await render([
      {
        type: "columns",
        cells: [
          { widthPct: 50, blocks: [rich([{ text: "Left " }, { text: "bold", bold: true }])] },
          { widthPct: 50, blocks: [rich("Right", { align: "right" }), text("Plain")] },
        ],
      },
    ]);
    const strings = pages[0]!.map((r) => r.text);
    expect(strings).toEqual(expect.arrayContaining(["Left ", "bold", "Right", "Plain"]));
    const right = pages[0]!.find((r) => r.text === "Right")!;
    expect(right.x).toBeGreaterThan(300);
  });

  it("specNeedsShaping sees Arabic inside a run, a list item, a heading and a column cell", () => {
    const arabic = "مرحبا";
    expect(specNeedsShaping(base([rich("hello")]))).toBe(false);
    expect(specNeedsShaping(base([rich([{ text: "a " }, { text: arabic, bold: true }])]))).toBe(true);
    expect(specNeedsShaping(base([rich(arabic, { list: { type: "bullet", level: 0 } })]))).toBe(true);
    expect(specNeedsShaping(base([rich(arabic, { heading: 1 })]))).toBe(true);
    expect(
      specNeedsShaping(base([{ type: "columns", cells: [{ widthPct: 100, blocks: [rich(arabic)] }] }])),
    ).toBe(true);
  });

  it("Arabic in a run needs the shaper (recoverable error without one)", async () => {
    await expect(
      renderPdfBytes(base([rich([{ text: "مرحبا", italic: true }])])),
    ).rejects.toMatchObject({ code: "unsupported-text" });
  });
});

describe("list gaps", () => {
  it("separate lists get the paragraph gap, nested moves and carried-on numbering stay tight", async () => {
    const { pages } = await render([
      rich("a", { list: { type: "bullet", level: 0 } }),
      rich("b", { list: { type: "number", level: 0, index: 1 } }),
      rich("c", { list: { type: "number", level: 1, index: 1 } }),
      rich("d", { list: { type: "number", level: 0, index: 2 } }),
      rich("e", { list: { type: "number", level: 0, index: 1 } }),
    ]);
    const ys = pages[0]!.filter((r) => r.size === 10 && r.y > 60).map((r) => r.y);
    const gaps = ys.slice(1).map((y, i) => +(ys[i]! - y).toFixed(3));
    // bullet -> new numbered list, then tight, tight, then numbering restarts at 1 (a new list).
    expect(gaps).toEqual([21, 13, 13, 21]);
  });
});
