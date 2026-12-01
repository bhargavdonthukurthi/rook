// @vitest-environment node
import { beforeAll, describe, expect, it } from "vitest";
import {
  PDFArray,
  PDFDocument,
  PDFStream,
  StandardFonts,
  decodePDFRawStream,
} from "pdf-lib";
import { renderPdfBytes, renderPdfWithLayout } from "./renderer";
import { loadFonts, mockShaper } from "./engine-fixtures.test-util";
import type {
  PdfBlock,
  PdfDocumentSpec,
  PdfFonts,
  PdfTextStyle,
} from "./types";

// Typography checks read the content stream (operators), not pictures: Tf is the font and size, rg the fill colour,
// Tc the letter spacing, Tm the position and skew. The text is the standard Helvetica unless a test supplies Inter.

async function streamsOf(bytes: Uint8Array): Promise<string[]> {
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map((page) => {
    const contents = page.node.Contents();
    const parts =
      contents instanceof PDFArray
        ? Array.from({ length: contents.size() }, (_, i) =>
            contents.lookup(i, PDFStream),
          )
        : [contents as PDFStream];
    return parts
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
type Run = {
  font: string;
  size: number;
  color: string;
  tc: number;
  skew: number;
  x: number;
  y: number;
  text: string;
};
/** Every drawn string with its font, size, fill colour, letter spacing in force, skew and position. */
function runsOf(stream: string): Run[] {
  const out: Run[] = [];
  let tc = 0;
  const pattern =
    /(-?[\d.]+) Tc\n|BT\n([\d.]+ [\d.]+ [\d.]+) rg\n\/(\S+) ([\d.]+) Tf\n.*TL\n1 (-?[\d.]+) (-?[\d.]+) 1 (-?[\d.]+) (-?[\d.]+) Tm\n<([0-9A-Fa-f]*)> Tj/g;
  for (const m of stream.matchAll(pattern)) {
    if (m[1] !== undefined) {
      tc = Number(m[1]);
      continue;
    }
    out.push({
      font: m[3]!,
      size: Number(m[4]),
      color: m[2]!,
      tc,
      skew: Number(m[6]),
      x: Number(m[7]),
      y: Number(m[8]),
      text: Buffer.from(m[9]!, "hex").toString("latin1"),
    });
  }
  return out;
}
/** Horizontal strokes `x1 y m x2 y l S` with their colour (underlines and rules). */
function strokesOf(stream: string) {
  return [
    ...stream.matchAll(
      /([\d.]+ [\d.]+ [\d.]+) RG\n([\d.]+) w\n\[\] 0 d\n([\d.-]+) ([\d.-]+) m\n([\d.-]+) ([\d.-]+) m\n([\d.-]+) ([\d.-]+) l\nS/g,
    ),
  ].map((m) => ({
    color: m[1]!,
    width: Number(m[2]),
    x1: Number(m[5]),
    x2: Number(m[7]),
    y: Number(m[8]),
  }));
}

const spec = (
  blocks: PdfBlock[],
  extra: Partial<PdfDocumentSpec> = {},
): PdfDocumentSpec => ({
  orgId: 1,
  title: "T",
  reference: "R",
  branding: { orgId: 1, name: "Acme" },
  blocks,
  ...extra,
});
const render = async (blocks: PdfBlock[], extra?: Partial<PdfDocumentSpec>) =>
  streamsOf(await renderPdfBytes(spec(blocks, extra)));
/** The runs of a document's first page whose text is `value`. */
const find = (runs: Run[], value: string) => runs.filter((r) => r.text === value);
const text = (value: string, style?: PdfTextStyle, more: object = {}): PdfBlock => ({
  type: "text",
  text: value,
  ...(style ? { style } : {}),
  ...more,
});
/** Words that wrap into several lines of the page (a text block cannot hold a line feed in a standard font). */
const wrapped = (count: number) =>
  Array.from({ length: count }, (_, i) => `wordy${i % 7}`).join(" ");
const widthOf = async (value: string, size: number, font = StandardFonts.Helvetica) =>
  (await PDFDocument.create()).embedStandardFont(font).widthOfTextAtSize(value, size);

let fonts: PdfFonts;
beforeAll(async () => {
  fonts = await loadFonts();
});

describe("a style that says nothing changes nothing", () => {
  it("an empty style, an unusable one and no style print the same bytes", async () => {
    const plain = await render([text("Hello world")]);
    for (const style of [
      {},
      { fontFamily: "wingdings" as never, color: "red", fontSize: Number.NaN },
    ])
      expect(await render([text("Hello world", style)])).toEqual(plain);
  });
});

describe("size, colour and weight", () => {
  it("fontSize sets the size of the text (Tf) and is kept to 6 to 48 pt", async () => {
    const [page] = await render([
      text("Normal"),
      text("Sized", { fontSize: 14 }),
      text("Huge", { fontSize: 200 }),
      text("Tiny", { fontSize: 1 }),
    ]);
    const runs = runsOf(page!);
    expect(find(runs, "Normal")[0]!.size).toBe(10);
    expect(find(runs, "Sized")[0]!.size).toBe(14);
    expect(find(runs, "Huge")[0]!.size).toBe(48);
    expect(find(runs, "Tiny")[0]!.size).toBe(6);
  });
  it("color is the fill colour (rg), and a bad value is ignored", async () => {
    const [page] = await render([
      text("Red", { color: "#FF0000" }),
      text("Teal", { color: "#00808c" }),
      text("Bad", { color: "red" }),
    ]);
    const runs = runsOf(page!);
    expect(find(runs, "Red")[0]!.color).toBe("1 0 0");
    expect(find(runs, "Teal")[0]!.color).toBe(`0 ${128 / 255} ${140 / 255}`);
    expect(find(runs, "Bad")[0]!.color).toBe("0 0 0");
  });
  it("bold picks the bold face and false turns a bold block plain", async () => {
    const [page] = await render([
      text("Plain"),
      text("Strong", { bold: true }),
      text("Was bold", { bold: false }, { bold: true }),
    ]);
    const runs = runsOf(page!);
    expect(find(runs, "Plain")[0]!.font).not.toContain("Bold");
    expect(find(runs, "Strong")[0]!.font).toContain("Helvetica-Bold");
    expect(find(runs, "Was bold")[0]!.font).not.toContain("Bold");
  });
});

describe("italic and underline", () => {
  it("a standard font prints its real italic face, not a skewed one", async () => {
    const [page] = await render([
      text("Slanted", { fontFamily: "helvetica", italic: true }),
      text("Serif", { fontFamily: "times", italic: true, bold: true }),
    ]);
    const runs = runsOf(page!);
    expect(find(runs, "Slanted")[0]!.font).toContain("Helvetica-Oblique");
    expect(find(runs, "Slanted")[0]!.skew).toBe(0);
    expect(find(runs, "Serif")[0]!.font).toContain("Times-BoldItalic");
  });
  it("the document font has no italic face, so it is skewed", async () => {
    const [page] = await render(
      [text("Slanted", { italic: true }), text("Upright")],
      { fonts },
    );
    const body = page!.split("\n");
    const skews = [...page!.matchAll(/1 0 ([\d.]+) 1 [\d.]+ [\d.]+ Tm/g)].map((m) => Number(m[1]));
    expect(skews.some((s) => s > 0.1)).toBe(true);
    expect(body.length).toBeGreaterThan(1);
  });
  it("underline draws a rule under the text in the text colour", async () => {
    const [page] = await render([
      text("Under", { underline: true, color: "#0000FF", fontSize: 20 }),
    ]);
    const run = find(runsOf(page!), "Under")[0]!;
    const rule = strokesOf(page!).find((s) => s.color === "0 0 1")!;
    expect(rule).toBeDefined();
    expect(rule.y).toBeCloseTo(run.y - 20 * 0.12, 2);
    expect(rule.x1).toBeCloseTo(run.x, 2);
    expect(rule.x2 - rule.x1).toBeCloseTo(await widthOf("Under", 20), 2);
  });
});

describe("line height and spacing", () => {
  it("lineHeight is the distance between baselines as a multiple of the size", async () => {
    const gap = async (style?: PdfTextStyle) => {
      const [page] = await render([text(wrapped(40), style)]);
      const ys = runsOf(page!)
        .filter((r) => r.text.startsWith("wordy"))
        .map((r) => r.y);
      return ys[0]! - ys.find((y) => y < ys[0]!)!;
    };
    expect(await gap()).toBeCloseTo(13, 5);
    expect(await gap({ lineHeight: 2 })).toBeCloseTo(20, 5);
    expect(await gap({ lineHeight: 1 })).toBeCloseTo(10, 5);
    expect(await gap({ lineHeight: 9 })).toBeCloseTo(25, 5);
  });
  it("spaceAfterPt replaces the usual 8 pt gap and spaceBeforePt adds room above", async () => {
    const [page] = await render([
      text("one"),
      text("two", { spaceAfterPt: 30 }),
      text("three"),
      text("four", { spaceBeforePt: 20 }),
    ]);
    const runs = runsOf(page!);
    const y = (v: string) => find(runs, v)[0]!.y;
    expect(y("one") - y("two")).toBeCloseTo(13 + 8, 5);
    expect(y("two") - y("three")).toBeCloseTo(13 + 30, 5);
    expect(y("three") - y("four")).toBeCloseTo(13 + 8 + 20, 5);
  });
  it("space before is dropped at the top of a page", async () => {
    const [page] = await render([text("first", { spaceBeforePt: 40 })]);
    const [plain] = await render([text("first")]);
    expect(find(runsOf(page!), "first")[0]!.y).toBe(find(runsOf(plain!), "first")[0]!.y);
  });
});

describe("letter spacing", () => {
  it("sets Tc for the text and puts it back to 0 after it", async () => {
    const [page] = await render([
      text("Spaced", { letterSpacingPt: 2 }),
      text("Normal"),
    ]);
    const runs = runsOf(page!);
    expect(find(runs, "Spaced")[0]!.tc).toBe(2);
    expect(find(runs, "Normal")[0]!.tc).toBe(0);
    expect(page).toMatch(/\n2 Tc\nq\nBT/);
    expect(page).toMatch(/Q\n0 Tc\n/);
  });
  it("is part of the measured width, so right aligned text still ends at the margin", async () => {
    const [page] = await render([
      text("Right", { letterSpacingPt: 3, align: "right" }),
    ]);
    const run = find(runsOf(page!), "Right")[0]!;
    const natural = await widthOf("Right", 10);
    expect(run.x).toBeCloseTo(595.28 - 30 - (natural + 5 * 3), 2);
  });
  it("a spacing outside -1 to 5 is clamped", async () => {
    const [page] = await render([text("Wide", { letterSpacingPt: 50 })]);
    expect(find(runsOf(page!), "Wide")[0]!.tc).toBe(5);
  });
});

describe("alignment", () => {
  it("style.align wins over the block's own, and justify stretches every line but the last", async () => {
    const words = Array.from({ length: 70 }, (_, i) => `word${i % 9}`).join(" ");
    const [page] = await render([text(words, { align: "justify" })]);
    const runs = runsOf(page!);
    // Words are placed one by one (more strings than lines) and the first line ends at the right margin.
    const firstLine = runs.filter((r) => r.y === runs.find((x) => x.text.startsWith("word"))!.y);
    expect(firstLine.length).toBeGreaterThan(3);
    const last = firstLine.at(-1)!;
    expect(last.x + (await widthOf(last.text, 10))).toBeCloseTo(595.28 - 30, 1);
    const lastLineY = Math.min(...runs.filter((r) => r.text.startsWith("word")).map((r) => r.y));
    const lastLine = runs.filter((r) => r.y === lastLineY);
    const end = lastLine.at(-1)!;
    expect(end.x + (await widthOf(end.text, 10))).toBeLessThan(595.28 - 30 - 20);
    const [centred] = await render([text("Mid", { align: "center" }, { align: "right" })]);
    const mid = find(runsOf(centred!), "Mid")[0]!;
    expect(mid.x).toBeCloseTo((595.28 - (await widthOf("Mid", 10))) / 2, 2);
  });
});

describe("font families", () => {
  it("each family prints in its own faces", async () => {
    const [page] = await render([
      text("H", { fontFamily: "helvetica" }),
      text("T", { fontFamily: "times", bold: true }),
      text("C", { fontFamily: "courier" }),
    ]);
    const runs = runsOf(page!);
    expect(find(runs, "H")[0]!.font).toContain("Helvetica");
    expect(find(runs, "T")[0]!.font).toContain("Times-Bold");
    expect(find(runs, "C")[0]!.font).toContain("Courier");
  });
  it("the document family applies to text that names none, and a block can name another", async () => {
    const [page] = await render(
      [text("Body"), text("Own", { fontFamily: "helvetica" })],
      { fontFamily: "courier" },
    );
    const runs = runsOf(page!);
    expect(find(runs, "Body")[0]!.font).toContain("Courier");
    expect(find(runs, "Own")[0]!.font).toContain("Helvetica");
    // The footer is part of the document too.
    expect(find(runs, "Page 1 of 1")[0]!.font).toContain("Courier");
  });
  it("a family nobody uses is not embedded", async () => {
    const bytes = Buffer.from(await renderPdfBytes(spec([text("Plain")]))).toString("latin1");
    expect(bytes).not.toContain("Times-Roman");
    expect(bytes).not.toContain("Courier");
  });
  it("a string the standard font cannot encode falls back to the document font and never throws", async () => {
    const [page] = await render(
      [text("Price ₹ 500", { fontFamily: "times" }), text("Plain price", { fontFamily: "times" })],
      { fonts },
    );
    const fontNames = [...page!.matchAll(/\/(\S+) [\d.]+ Tf/g)].map((m) => m[1]!);
    // The rupee line is in the document font (an embedded font program), the other in Times.
    expect(fontNames.filter((n) => n.startsWith("Times")).length).toBeGreaterThanOrEqual(1);
    expect(fontNames.some((n) => !n.startsWith("Times") && !n.startsWith("Helvetica"))).toBe(true);
  });
  it("without an embedded document font the rupee sign is spelled Rs. and Times prints it", async () => {
    const [page] = await render([text("Price ₹ 500", { fontFamily: "times" })]);
    const run = runsOf(page!).find((r) => r.text.includes("Rs."))!;
    expect(run.font).toContain("Times-Roman");
  });
  it("Arabic text under a standard family still goes through the shaper", async () => {
    const [page] = await render(
      [text("مرحبا بالعالم", { fontFamily: "courier", fontSize: 14, letterSpacingPt: 2 })],
      { fonts, shaper: mockShaper },
    );
    expect(page).toBeTruthy();
    // Letter spacing is never applied to shaped text.
    expect(page).not.toMatch(/2 Tc/);
  });
});

describe("rich text", () => {
  const rich = (style?: PdfTextStyle, more: object = {}): PdfBlock => ({
    type: "rich",
    runs: [{ text: "Alpha " }, { text: "beta", bold: true }],
    ...(style ? { style } : {}),
    ...more,
  });
  it("applies size, colour, family and weight to every run", async () => {
    const [page] = await render([
      rich({ fontSize: 16, color: "#FF0000", fontFamily: "times", bold: true }),
    ]);
    const runs = runsOf(page!).filter((r) => /Alpha|beta/.test(r.text));
    expect(runs.length).toBeGreaterThan(0);
    for (const run of runs) {
      expect(run.size).toBe(16);
      expect(run.color).toBe("1 0 0");
      expect(run.font).toContain("Times-Bold");
    }
  });
  it("italic gives the real italic face and underline a rule under every run", async () => {
    const [page] = await render([
      rich({ italic: true, underline: true, fontFamily: "helvetica" }),
    ]);
    const runs = runsOf(page!).filter((r) => /Alpha|beta/.test(r.text));
    expect(runs.length).toBeGreaterThan(0);
    expect(runs.every((r) => r.font.includes("Oblique"))).toBe(true);
    expect(strokesOf(page!).length).toBeGreaterThanOrEqual(1);
  });
  it("lineHeight and spaceAfterPt change the distances", async () => {
    const [page] = await render([
      { type: "rich", runs: [{ text: wrapped(40) }], style: { lineHeight: 2, spaceAfterPt: 25 } },
      { type: "rich", runs: [{ text: "after" }] },
    ]);
    const runs = runsOf(page!);
    const lines = runs.filter((r) => r.text.startsWith("wordy")).map((r) => r.y);
    const last = Math.min(...lines);
    expect(lines[0]! - lines.find((y) => y < lines[0]!)!).toBeCloseTo(20, 5);
    // Two lines of 20 under the first baseline's top... the last baseline is 10 under its line top, then 25 gap.
    expect(last - find(runs, "after")[0]!.y).toBeCloseTo(20 - 10 + 25 + 10, 5);
  });
  it("letter spacing is in force while the runs print", async () => {
    const [page] = await render([rich({ letterSpacingPt: 1 })]);
    const runs = runsOf(page!).filter((r) => /Alpha|beta/.test(r.text));
    expect(runs.length).toBeGreaterThan(0);
    expect(runs.every((r) => r.tc === 1)).toBe(true);
  });
  it("a heading is bold unless the style says it is not", async () => {
    const heading = (style?: PdfTextStyle): PdfBlock => ({
      type: "rich",
      heading: 2,
      runs: [{ text: "Title" }],
      ...(style ? { style } : {}),
    });
    const [page] = await render([heading(), heading({ bold: false })]);
    const runs = find(runsOf(page!), "Title");
    expect(runs[0]!.font).toContain("Bold");
    expect(runs[1]!.font).not.toContain("Bold");
  });
});

describe("money lines", () => {
  const money = (style?: PdfTextStyle, more: object = {}): PdfBlock => ({
    type: "money",
    label: "Total",
    minor: 12345,
    currency: "AED",
    ...(style ? { style } : {}),
    ...more,
  });
  it("size, colour and weight apply to the label and the amount", async () => {
    const [page] = await render([
      money({ fontSize: 14, color: "#FF0000", bold: false, fontFamily: "times" }),
    ]);
    const runs = runsOf(page!).filter((r) => r.text === "Total" || /AED|123/.test(r.text));
    expect(runs).toHaveLength(2);
    for (const run of runs) expect(run.size).toBe(14);
    for (const run of runs) {
      expect(run.color).toBe("1 0 0");
      expect(run.font).toContain("Times-Roman");
    }
  });
  it("the row grows with a larger size, so the next row never overlaps", async () => {
    const [page] = await render([money({ fontSize: 20 }), money()]);
    const totals = runsOf(page!).filter((r) => r.text === "Total");
    // The row is 32 * 2 high; the label sits 16 * 2 under the top of its box, and 16 under the next one.
    expect(totals[0]!.y - totals[1]!.y).toBeCloseTo(32 * 2 - (16 * 2 - 16), 5);
  });
  it("the ruled summary scales with the size too", async () => {
    const [page] = await render([
      money({ fontSize: 12 }, { ruled: "row" }),
      money(undefined, { ruled: "row" }),
    ]);
    const totals = runsOf(page!).filter((r) => r.text === "Total");
    expect(totals[0]!.size).toBe(12);
    // The row is 12 * 1.2 + 6 high; the baseline sits 3 + size under its top.
    expect(totals[0]!.y - totals[1]!.y).toBeCloseTo(12 * 1.2 + 6 - (12 - 10), 5);
  });
});

describe("tables", () => {
  const table = (more: object = {}): PdfBlock => ({
    type: "table",
    currency: "AED",
    table: {
      headers: ["Item", "Amount"],
      rows: [["Widget", "10.00"]],
      columnWidths: null,
      amountColumnIndex: 1,
      quantityColumnIndex: null,
      rateColumnIndex: null,
    } as never,
    ...more,
  });
  it("header and body styles size, colour and weight the two parts separately", async () => {
    const [page] = await render([
      table({
        headerStyle: { fontSize: 12, color: "#FF0000", bold: false },
        bodyStyle: { fontSize: 11, color: "#0000FF", bold: true },
      }),
    ]);
    const runs = runsOf(page!);
    const header = find(runs, "Item")[0]!;
    const body = find(runs, "Widget")[0]!;
    expect(header.size).toBe(12);
    expect(header.color).toBe("1 0 0");
    expect(header.font).not.toContain("Bold");
    expect(body.size).toBe(11);
    expect(body.color).toBe("0 0 1");
    expect(body.font).toContain("Bold");
  });
  it("a table without styles prints exactly as before", async () => {
    const plain = await render([table()]);
    expect(await render([table({ headerStyle: {}, bodyStyle: {} })])).toEqual(plain);
  });
  it("bodyStyle.align sets the default alignment and an explicit column alignment still wins", async () => {
    const [page] = await render([
      table({ bodyStyle: { align: "left" }, columnAlign: [null, "right"] }),
    ]);
    const runs = runsOf(page!);
    const widget = find(runs, "Widget")[0]!;
    const amount = find(runs, "10.00")[0]!;
    expect(widget.x).toBeLessThan(amount.x);
    // Right aligned: the amount ends near the right edge of the table.
    expect(amount.x + (await widthOf("10.00", amount.size))).toBeGreaterThan(595.28 - 30 - 10);
  });
  it("lineHeight spaces the lines of a body cell", async () => {
    const tall = table({ bodyStyle: { lineHeight: 2 } });
    (tall as { table: { rows: string[][] } }).table.rows = [[wrapped(12), "1"]];
    const [page] = await render([tall]);
    const body = runsOf(page!).filter((r) => r.text.startsWith("wordy"));
    const ys = body.map((r) => r.y);
    expect(new Set(ys).size).toBeGreaterThan(1);
    expect(ys[0]! - ys.find((y) => y < ys[0]!)!).toBeCloseTo(body[0]!.size * 2, 4);
  });
});

describe("lists, boxes and columns", () => {
  it("bullets take the size, colour and family", async () => {
    const [page] = await render([
      {
        type: "bullets",
        items: ["First", "Second"],
        style: { fontSize: 12, color: "#FF0000", fontFamily: "times" },
      },
    ]);
    const runs = runsOf(page!).filter((r) => r.size === 12 && r.color === "1 0 0");
    expect(runs.length).toBe(4); // two markers and two lines
    for (const run of runs) {
      expect(run.size).toBe(12);
      expect(run.color).toBe("1 0 0");
      expect(run.font).toContain("Times");
    }
  });
  it("a labelled box takes size and weight of its values", async () => {
    const [page] = await render([
      {
        type: "box",
        intro: "Pay to:",
        rows: [{ label: "Bank", value: "ACME" }],
        style: { fontSize: 9, bold: true },
      },
    ]);
    const runs = runsOf(page!);
    expect(find(runs, "ACME")[0]!.size).toBe(9);
    expect(find(runs, "ACME")[0]!.font).toContain("Bold");
    expect(find(runs, "Bank")[0]!.font).not.toContain("Bold");
    expect(find(runs, "Pay to:")[0]!.size).toBeCloseTo(9.9, 5);
  });
  it("text in a side-by-side cell keeps its style", async () => {
    const [page] = await render([
      {
        type: "columns",
        cells: [
          { widthPct: 50, blocks: [{ type: "text", text: "Left", style: { fontSize: 15, color: "#FF0000" } }] },
          { widthPct: 50, blocks: [{ type: "text", text: "Right", style: { align: "right", fontFamily: "times" } }] },
        ],
      },
    ]);
    const runs = runsOf(page!);
    expect(find(runs, "Left")[0]!.size).toBe(15);
    expect(find(runs, "Left")[0]!.color).toBe("1 0 0");
    expect(find(runs, "Right")[0]!.font).toContain("Times");
    expect(find(runs, "Right")[0]!.x).toBeGreaterThan(300);
  });
});

describe("layout report and long text", () => {
  it("the report records the extents the styled block really took", async () => {
    const heightOf = async (style?: PdfTextStyle) => {
      const { layout } = await renderPdfWithLayout(
        spec([{ ...(text(wrapped(40), style) as object), sourceId: "b1", rowId: "r1" } as PdfBlock]),
      );
      return layout.regions.find((r) => r.kind === "block" && r.id === "b1")!.h;
    };
    const plain = await heightOf();
    const loose = await heightOf({ lineHeight: 2 });
    expect(loose / plain).toBeCloseTo(20 / 13, 2);
  });
  it("a long paragraph in a standard font with the rupee sign wraps and prints without error", async () => {
    const long = Array.from({ length: 60 }, (_, i) => `item${i} ₹${i * 10}`).join(" ");
    const pages = await render([text(long, { fontFamily: "times", align: "justify" })], { fonts });
    expect(pages.length).toBeGreaterThanOrEqual(1);
  });
  it("the document family gives rich italic its real face", async () => {
    const [page] = await render(
      [{ type: "rich", runs: [{ text: "Slanted", italic: true }] }],
      { fontFamily: "times" },
    );
    const run = find(runsOf(page!), "Slanted")[0]!;
    expect(run.font).toContain("Times-Italic");
    expect(run.skew).toBe(0);
  });
});
