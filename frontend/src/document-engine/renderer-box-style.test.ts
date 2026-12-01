// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  PDFArray,
  PDFDocument,
  PDFStream,
  StandardFonts,
  decodePDFRawStream,
} from "pdf-lib";
import { renderPdfBytes, renderPdfWithLayout } from "./renderer";
import { customTable } from "../domain/custom-table";
import { normalizeBoxStyle } from "./box-style";
import { MM_TO_PT } from "./box-style-limits";
import { lines, pageOps, rects, texts, type Op } from "./content-ops.test-util";
import type {
  PdfBlock,
  PdfBoxStyle,
  PdfCellBlock,
  PdfDocumentSpec,
  PdfFrame,
} from "./types";

/** Box controls (`PdfBoxStyle`) on a `frame` block: fill, border, padding, margins, page splits, cells and the layout report. */
const PAGE_WIDTH = 595.28;
const MARGIN = 30;
const AVAILABLE = PAGE_WIDTH - 2 * MARGIN;
const mm = (value: number) => value * MM_TO_PT;

const specOf = (blocks: PdfBlock[]): PdfDocumentSpec => ({
  orgId: 1,
  title: "INVOICE",
  reference: "INV-1",
  branding: { orgId: 1, name: "Tenant One", color: "#234567" },
  blocks,
});
const render = (blocks: PdfBlock[]) => renderPdfBytes(specOf(blocks));
const pagesOf = async (blocks: PdfBlock[]) => pageOps(await render(blocks));

const frame = (
  style: PdfBoxStyle,
  blocks: PdfBlock[],
  extra: Partial<PdfFrame> = {},
): PdfFrame => ({ type: "frame", style, blocks, ...extra });
const text = (value: string, extra: Record<string, unknown> = {}): PdfBlock =>
  ({ type: "text", text: value, ...extra }) as PdfBlock;
const at = (ops: Op[], value: string) => texts(ops).find((t) => t.text === value)!;
/** `count` one-line paragraphs (21 pt each with their gap). */
const filler = (count: number): PdfBlock[] =>
  Array.from({ length: count }, (_, i) => text(`Filler line ${i + 1}`));

async function helvetica() {
  const font = await (await PDFDocument.create()).embedFont(StandardFonts.Helvetica);
  return (value: string, size: number) => font.widthOfTextAtSize(value, size);
}

/** The raw content stream of every page (to read dash patterns and drawing order). */
async function streamsOf(bytes: Uint8Array): Promise<string[]> {
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map((page) => {
    const contents = page.node.Contents();
    const parts =
      contents instanceof PDFArray
        ? Array.from({ length: contents.size() }, (_, i) => contents.lookup(i, PDFStream))
        : [contents as PDFStream];
    return parts
      .map((s) =>
        Buffer.from(
          decodePDFRawStream(s as Parameters<typeof decodePDFRawStream>[0]).decode(),
        ).toString("latin1"),
      )
      .join("\n");
  });
}

describe("normalizeBoxStyle", () => {
  it("is null for nothing, an invisible border or unusable values", () => {
    expect(normalizeBoxStyle(undefined)).toBeNull();
    expect(normalizeBoxStyle({})).toBeNull();
    // A colour and a style with no width draw no border.
    expect(normalizeBoxStyle({ borderColor: "#FF0000", borderStyle: "dashed" })).toBeNull();
    expect(normalizeBoxStyle({ backgroundColor: "red", paddingMm: "x" as never })).toBeNull();
    expect(normalizeBoxStyle({ paddingMm: -3, marginAfterMm: Number.NaN })).toBeNull();
  });

  it("clamps to the ranges and converts millimetres to points", () => {
    const box = normalizeBoxStyle({
      paddingMm: { top: 99, left: 2 },
      borderWidthPt: 50,
      marginBeforeMm: 31,
      marginAfterMm: 1,
    })!;
    expect(box.pad.top).toBeCloseTo(mm(30), 6);
    expect(box.pad.left).toBeCloseTo(mm(2), 6);
    expect(box.pad.right).toBe(0);
    expect(box.borderWidth).toBe(6);
    expect(box.before).toBeCloseTo(mm(30), 6);
    expect(box.after).toBeCloseTo(mm(1), 6);
    // The content sits in by the padding plus the border on that side.
    expect(box.inset.top).toBeCloseTo(mm(30) + 6, 6);
    expect(box.inset.right).toBe(6);
  });

  it("takes the sides named (an empty or unknown list is every side) and inks as #RRGGBB only", () => {
    expect(normalizeBoxStyle({ borderWidthPt: 1, borderSides: ["top", "left"] })!.sides).toEqual({
      top: true,
      right: false,
      bottom: false,
      left: true,
    });
    expect(normalizeBoxStyle({ borderWidthPt: 1, borderSides: [] })!.sides.right).toBe(true);
    expect(normalizeBoxStyle({ borderWidthPt: 1, borderSides: ["x" as never] })!.sides.bottom).toBe(true);
    expect(normalizeBoxStyle({ borderWidthPt: 1, borderColor: "red" })!.borderInk).toMatchObject({ red: 0 });
    expect(normalizeBoxStyle({ backgroundColor: "#FF0000" })!.fill).toMatchObject({ red: 1, green: 0 });
  });
});

describe("a frame with nothing to draw", () => {
  it("prints byte for byte what the bare blocks print", async () => {
    const bare = [text("One"), text("Two", { bold: true })];
    const plain = await render(bare);
    expect(Buffer.from(await render([frame({}, bare)])).equals(Buffer.from(plain))).toBe(true);
    expect(
      Buffer.from(await render([frame({ borderColor: "#00FF00" }, bare)])).equals(Buffer.from(plain)),
    ).toBe(true);
  });
});

describe("background", () => {
  it("fills the padded box under the text: colour, extents and drawing order", async () => {
    const [base] = await pagesOf([text("Hello")]);
    const [first] = await pagesOf([
      frame({ backgroundColor: "#FFEEDD", paddingMm: 5 }, [text("Hello")]),
    ]);
    const fills = rects(first!).filter((r) => r.fill === "#ffeedd");
    expect(fills).toHaveLength(1);
    const fill = fills[0]!,
      pad = mm(5);
    expect(fill.x).toBeCloseTo(MARGIN, 2);
    expect(fill.width).toBeCloseTo(AVAILABLE, 2);
    // Padding top and bottom around one 10 pt line (13 pt tall), nothing else.
    expect(fill.height).toBeCloseTo(2 * pad + 10 * 1.3, 2);
    // The fill is drawn before the text it sits under.
    const order = first!.filter((op) => op.kind === "rect" || op.kind === "text");
    expect(order.indexOf(fill)).toBeLessThan(order.indexOf(at(first!, "Hello")));
    // No border, no other box.
    expect(rects(first!).filter((r) => r.stroke !== undefined)).toHaveLength(0);
    const plainHello = at(base!, "Hello");
    expect(at(first!, "Hello").x).toBeCloseTo(plainHello.x + pad, 2);
    expect(at(first!, "Hello").y).toBeCloseTo(plainHello.y - pad, 2);
  });
});

describe("border", () => {
  const solid = (extra: PdfBoxStyle = {}) =>
    frame({ borderWidthPt: 2, borderColor: "#112233", ...extra }, [text("Boxed")]);

  it("frames all four sides with one stroked rectangle of the given width and colour", async () => {
    const [first] = await pagesOf([solid({ paddingMm: 3 })]);
    const strokes = rects(first!).filter((r) => r.stroke === "#112233");
    expect(strokes).toHaveLength(1);
    const stroke = strokes[0]!;
    expect(stroke.lineWidth).toBe(2);
    // The stroke path lies half a width inside the frame, so the outer edge is the text column.
    expect(stroke.x).toBeCloseTo(MARGIN + 1, 2);
    expect(stroke.width).toBeCloseTo(AVAILABLE - 2, 2);
    expect(stroke.fill).toBeUndefined();
  });

  it("puts the text in by the padding plus the border", async () => {
    const [base] = await pagesOf([text("Boxed")]);
    const [first] = await pagesOf([solid({ paddingMm: { top: 2, left: 4, right: 1, bottom: 3 } })]);
    const plain = at(base!, "Boxed"),
      boxed = at(first!, "Boxed");
    expect(boxed.x).toBeCloseTo(plain.x + mm(4) + 2, 2);
    expect(boxed.y).toBeCloseTo(plain.y - mm(2) - 2, 2);
    const stroke = rects(first!).find((r) => r.stroke === "#112233")!;
    // Top padding + border, one line, bottom padding + border.
    expect(stroke.height + 2).toBeCloseTo(mm(2) + 2 + 10 * 1.3 + mm(3) + 2, 2);
  });

  it("draws a dashed frame with a dash pattern, and none for a solid one", async () => {
    const [dashed] = await streamsOf(await render([solid({ borderStyle: "dashed" })]));
    expect(dashed).toMatch(/\[6 4\] 0 d/);
    const [plain] = await streamsOf(await render([solid()]));
    expect(plain).not.toMatch(/\[6 4\]/);
  });

  it("draws only the sides asked for, as lines of the border's width and colour", async () => {
    const [first] = await pagesOf([solid({ borderSides: ["top", "bottom"] })]);
    const strokes = lines(first!).filter((l) => l.color === "#112233");
    expect(strokes).toHaveLength(2);
    expect(
      strokes.every(
        (l) => l.thickness === 2 && l.x1 === MARGIN && Math.abs(l.x2 - (MARGIN + AVAILABLE)) < 0.01,
      ),
    ).toBe(true);
    const [upper, lower] = [...strokes].sort((a, b) => b.y - a.y);
    expect(upper!.y - lower!.y).toBeCloseTo(2 + 10 * 1.3 + 2 - 2, 2);
    expect(rects(first!).filter((r) => r.stroke === "#112233")).toHaveLength(0);

    // One side only: a single vertical line half a width in from the left edge.
    const [left] = await pagesOf([solid({ borderSides: ["left"] })]);
    const only = lines(left!).filter((l) => l.color === "#112233");
    expect(only).toHaveLength(1);
    expect(only[0]!.x1).toBeCloseTo(MARGIN + 1, 2);
    expect(only[0]!.x2).toBeCloseTo(MARGIN + 1, 2);
  });

  it("a width of 0 draws no border", async () => {
    const [first] = await pagesOf([
      frame({ borderWidthPt: 0, borderColor: "#112233", paddingMm: 2 }, [text("Boxed")]),
    ]);
    expect(rects(first!).filter((r) => r.stroke !== undefined)).toHaveLength(0);
  });
});

describe("margins", () => {
  it("adds room above (not at the top of a page) and below", async () => {
    const run = async (style: PdfBoxStyle) => {
      const [first] = await pagesOf([text("Before"), frame(style, [text("Inside")]), text("After")]);
      return { inside: at(first!, "Inside").y, after: at(first!, "After").y };
    };
    const base = await run({ paddingMm: 0.01 });
    const spaced = await run({ paddingMm: 0.01, marginBeforeMm: 4, marginAfterMm: 6 });
    expect(spaced.inside).toBeCloseTo(base.inside - mm(4), 2);
    expect(spaced.after).toBeCloseTo(base.after - mm(4) - mm(6), 2);
  });

  it("drops the space above a frame at the top of a page", async () => {
    const [plain] = await pagesOf([frame({ paddingMm: 0.01 }, [text("Inside")])]);
    const [spaced] = await pagesOf([frame({ paddingMm: 0.01, marginBeforeMm: 8 }, [text("Inside")])]);
    expect(at(spaced!, "Inside").y).toBeCloseTo(at(plain!, "Inside").y, 2);
  });

  it("keeps a small gap under a visible frame even with no margin", async () => {
    const [first] = await pagesOf([
      frame({ borderWidthPt: 1, paddingMm: 4 }, [text("Inside")]),
      text("After"),
    ]);
    const stroke = rects(first!).find((r) => r.stroke !== undefined)!;
    const bottom = stroke.y - 0.5;
    // The next block's first line starts under the frame's bottom edge.
    expect(at(first!, "After").y + 10).toBeLessThan(bottom);
  });
});

describe("children inside the padding", () => {
  it("wraps text in the narrower width", async () => {
    const width = await helvetica();
    const long = "word ".repeat(80).trim();
    const [plain] = await pagesOf([text(long)]);
    const [boxed] = await pagesOf([frame({ paddingMm: 10 }, [text(long)])]);
    const widest = (ops: Op[]) => Math.max(...texts(ops).map((t) => width(t.text, t.size)));
    expect(widest(plain!)).toBeLessThanOrEqual(AVAILABLE + 0.01);
    expect(widest(boxed!)).toBeLessThanOrEqual(AVAILABLE - 2 * mm(10) + 0.01);
    expect(texts(boxed!).length).toBeGreaterThan(texts(plain!).length);
  });

  it("right-aligns inside the padding and centres in the narrower column", async () => {
    const width = await helvetica();
    const [right] = await pagesOf([
      frame({ paddingMm: 6 }, [text("Total", { style: { align: "right" } })]),
    ]);
    const r = at(right!, "Total");
    expect(r.x + width("Total", r.size)).toBeCloseTo(MARGIN + AVAILABLE - mm(6), 2);
    const [centre] = await pagesOf([
      frame({ paddingMm: { left: 20, right: 0 } }, [text("Mid", { style: { align: "center" } })]),
    ]);
    const c = at(centre!, "Mid");
    expect(c.x + width("Mid", c.size) / 2).toBeCloseTo(
      MARGIN + mm(20) + (AVAILABLE - mm(20)) / 2,
      2,
    );
  });

  it("applies the text style inside the frame (size, colour)", async () => {
    const [first] = await pagesOf([
      frame({ backgroundColor: "#EEEEEE", paddingMm: 2 }, [
        text("Styled", { style: { fontSize: 16, color: "#FF0000" } }),
      ]),
    ]);
    const run = at(first!, "Styled");
    expect(run.size).toBe(16);
    expect(run.color).toBe("#ff0000");
    expect(rects(first!).find((r) => r.fill === "#eeeeee")!.height).toBeCloseTo(
      2 * mm(2) + 16 * 1.3,
      2,
    );
  });

  it("lays a table out in the narrower width", async () => {
    const table = (): PdfBlock => ({
      type: "table",
      currency: "USD",
      table: customTable({
        headers: ["#", "Description", "Amount"],
        rows: [["1", "Cable tray", "10"]],
        amountColumnIndex: 2,
        showSubtotal: false,
        showTotal: false,
      }),
    });
    const extent = (ops: Op[]) => {
      const cells = rects(ops).filter((r) => r.stroke !== undefined);
      return {
        left: Math.min(...cells.map((r) => r.x)),
        right: Math.max(...cells.map((r) => r.x + r.width)),
      };
    };
    const [plain] = await pagesOf([table()]);
    const [boxed] = await pagesOf([frame({ paddingMm: 8, backgroundColor: "#FAFAFA" }, [table()])]);
    const a = extent(plain!),
      b = extent(boxed!);
    expect(b.left).toBeCloseTo(a.left + mm(8), 1);
    expect(b.right).toBeCloseTo(a.right - mm(8), 1);
  });
});

describe("a frame that crosses a page", () => {
  const tall = (lineCount: number): PdfBlock[] =>
    Array.from({ length: lineCount }, (_, i) => text(`Line ${i + 1}`));

  it("draws a frame on every page it covers, with no child past its frame", async () => {
    const pages = await pagesOf([
      frame(
        { backgroundColor: "#EEF2FF", borderWidthPt: 1, borderColor: "#334455", paddingMm: 4 },
        tall(140),
      ),
    ]);
    expect(pages.length).toBeGreaterThanOrEqual(3);
    for (const [index, ops] of pages.entries()) {
      const fills = rects(ops).filter((r) => r.fill === "#eef2ff"),
        borders = rects(ops).filter((r) => r.stroke === "#334455");
      expect(fills, `page ${index} fill`).toHaveLength(1);
      expect(borders, `page ${index} border`).toHaveLength(1);
      const fill = fills[0]!,
        bottom = fill.y,
        top = fill.y + fill.height;
      for (const run of texts(ops).filter((t) => t.text.startsWith("Line "))) {
        expect(run.y, `page ${index} ${run.text}`).toBeGreaterThanOrEqual(bottom + mm(4) - 0.01);
        expect(run.y + run.size, `page ${index} ${run.text}`).toBeLessThanOrEqual(
          top - mm(4) + 0.01,
        );
      }
      // The fill and the border of a part cover the same box.
      expect(borders[0]!.height + 1).toBeCloseTo(fill.height, 1);
    }
    // Every line printed once, in order.
    const printed = pages.flatMap((ops) =>
      texts(ops)
        .filter((t) => t.text.startsWith("Line "))
        .map((t) => t.text),
    );
    expect(printed).toEqual(Array.from({ length: 140 }, (_, i) => `Line ${i + 1}`));
  });

  it("keeps a frame that fits one page whole by starting it on a fresh page", async () => {
    // 36 filler lines leave room for a few more lines only; the frame (8 lines + padding) would be split.
    const pages = await pagesOf([
      ...filler(36),
      frame(
        { backgroundColor: "#EEF2FF", paddingMm: 3 },
        [1, 2, 3, 4, 5, 6, 7, 8].map((i) => text(`A${i}`)),
      ),
    ]);
    expect(pages).toHaveLength(2);
    expect(rects(pages[0]!).filter((r) => r.fill === "#eef2ff")).toHaveLength(0);
    expect(rects(pages[1]!).filter((r) => r.fill === "#eef2ff")).toHaveLength(1);
    for (let i = 1; i <= 8; i++)
      expect(texts(pages[1]!).some((t) => t.text === `A${i}`)).toBe(true);
  });

  it("starts a frame on the current page when it fits there", async () => {
    const pages = await pagesOf([
      ...filler(3),
      frame({ backgroundColor: "#EEF2FF", paddingMm: 3 }, [text("A1"), text("A2")]),
    ]);
    expect(pages).toHaveLength(1);
  });
});

describe("a frame in a side-by-side cell", () => {
  const columns = (left: PdfCellBlock, right: PdfCellBlock): PdfBlock => ({
    type: "columns",
    cells: [
      { widthPct: 50, blocks: [left] },
      { widthPct: 50, blocks: [right] },
    ],
  });

  it("boxes the cell: the fill covers the column and the padding narrows its text", async () => {
    const width = await helvetica();
    const long = "word ".repeat(40).trim();
    const gutter = 12,
      cell = (AVAILABLE - gutter) / 2;
    const [first] = await pagesOf([
      columns(
        {
          type: "frame",
          style: { backgroundColor: "#FFF3CD", borderWidthPt: 1, borderColor: "#664400", paddingMm: 4 },
          blocks: [{ type: "text", text: long }],
        },
        { type: "text", text: "Right side" },
      ),
    ]);
    const fill = rects(first!).find((r) => r.fill === "#fff3cd")!;
    expect(fill.x).toBeCloseTo(MARGIN, 2);
    expect(fill.width).toBeCloseTo(cell, 2);
    const border = rects(first!).find((r) => r.stroke === "#664400")!;
    expect(border.width + 1).toBeCloseTo(cell, 2);
    const inner = texts(first!).filter((t) => t.text.startsWith("word"));
    expect(inner.length).toBeGreaterThan(1);
    for (const run of inner) {
      expect(run.x).toBeGreaterThanOrEqual(MARGIN + mm(4) + 1 - 0.01);
      expect(run.x + width(run.text, run.size)).toBeLessThanOrEqual(
        MARGIN + cell - mm(4) - 1 + 0.01,
      );
      // Inside the fill, vertically.
      expect(run.y).toBeGreaterThanOrEqual(fill.y);
      expect(run.y + run.size).toBeLessThanOrEqual(fill.y + fill.height);
    }
    // The plain cell beside it is unaffected by the neighbour's padding.
    const right = at(first!, "Right side");
    expect(right.x).toBeCloseTo(MARGIN + cell + gutter, 2);
  });
});

describe("a frame in a cell that does not fit beside its neighbour", () => {
  it("falls back to the cells one under the other, each frame drawn with its own padding", async () => {
    // One cell is taller than a page, so the row cannot stay side by side: the cells stack in the full width.
    const tall = Array.from({ length: 70 }, (_, i) => ({ type: "text", text: `Row ${i + 1}` }) as PdfCellBlock);
    const pages = await pagesOf([
      {
        type: "columns",
        cells: [
          { widthPct: 50, blocks: [{ type: "frame", style: { backgroundColor: "#E3F4E8", paddingMm: 3 }, blocks: tall }] },
          { widthPct: 50, blocks: [{ type: "frame", style: { backgroundColor: "#FEF6D8", paddingMm: 3 }, blocks: [{ type: "text", text: "Short" }] }] },
        ],
      },
    ]);
    expect(pages.length).toBeGreaterThanOrEqual(2);
    const green = pages.flatMap((ops) => rects(ops).filter((r) => r.fill === "#e3f4e8"));
    expect(green).toHaveLength(pages.length);
    for (const fill of green) expect(fill.width).toBeCloseTo(AVAILABLE, 2);
    const yellow = pages.flatMap((ops) => rects(ops).filter((r) => r.fill === "#fef6d8"));
    expect(yellow).toHaveLength(1);
    expect(yellow[0]!.width).toBeCloseTo(AVAILABLE, 2);
  });

  it("a frame with a table in a cell lays the table out in the cell minus the padding", async () => {
    const table: PdfCellBlock = {
      type: "table",
      currency: "USD",
      table: customTable({
        headers: ["#", "Description", "Amount"],
        rows: [["1", "Cable tray", "10"]],
        amountColumnIndex: 2,
        showSubtotal: false,
        showTotal: false,
      }),
    };
    const gutter = 12,
      cell = (AVAILABLE - gutter) / 2;
    const [first] = await pagesOf([
      {
        type: "columns",
        cells: [
          { widthPct: 50, blocks: [{ type: "frame", style: { paddingMm: 4, backgroundColor: "#F1F3F5" }, blocks: [table] }] },
          { widthPct: 50, blocks: [{ type: "text", text: "Other" }] },
        ],
      },
    ]);
    const grid = rects(first!).filter((r) => r.stroke !== undefined);
    expect(grid.length).toBeGreaterThan(0);
    expect(Math.min(...grid.map((r) => r.x))).toBeGreaterThanOrEqual(MARGIN + mm(4) - 0.01);
    expect(Math.max(...grid.map((r) => r.x + r.width))).toBeLessThanOrEqual(MARGIN + cell - mm(4) + 0.01);
  });
});

describe("layout report", () => {
  it("reports one region for the whole frame, padding included, plus the row", async () => {
    const { layout } = await renderPdfWithLayout(
      specOf([
        frame(
          { paddingMm: 6, backgroundColor: "#EEEEEE" },
          [
            text("First", { sourceId: "b1", rowId: "r1" }),
            text("Second", { sourceId: "b1", rowId: "r1" }),
          ],
          { sourceId: "b1", rowId: "r1" },
        ),
      ]),
    );
    const blocks = layout.regions.filter((r) => r.kind === "block" && r.id === "b1");
    expect(blocks).toHaveLength(1);
    const region = blocks[0]!;
    expect(region.x).toBeCloseTo(MARGIN, 2);
    expect(region.w).toBeCloseTo(AVAILABLE, 2);
    // Two paragraphs: 13 pt lines with the 8 pt gap between them, plus the padding above and below.
    expect(region.h).toBeCloseTo(2 * mm(6) + 13 + 8 + 13, 1);
    const row = layout.regions.find((r) => r.kind === "row" && r.id === "r1")!;
    expect(row.y).toBeCloseTo(region.y, 2);
  });

  it("gives a frame that spans pages one region per page", async () => {
    const { layout } = await renderPdfWithLayout(
      specOf([
        frame(
          { borderWidthPt: 1, paddingMm: 3 },
          Array.from({ length: 100 }, (_, i) =>
            text(`Line ${i + 1}`, { sourceId: "b2", rowId: "r2" }),
          ),
          { sourceId: "b2", rowId: "r2" },
        ),
      ]),
    );
    const regions = layout.regions.filter((r) => r.kind === "block" && r.id === "b2");
    expect(regions.length).toBeGreaterThanOrEqual(2);
    expect(regions.map((r) => r.page)).toEqual(regions.map((_, i) => i));
    for (const region of regions) expect(region.w).toBeCloseTo(AVAILABLE, 2);
  });
});
