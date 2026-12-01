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
import type { PdfBlock, PdfCellStyle, PdfTable, PdfTextStyle } from "./types";
import { customTable } from "../domain/custom-table";
import { pageOps, rects, type Rect } from "./content-ops.test-util";

// Table cell formatting (`PdfTable.cellStyles`, `columnStyles`, `rowStyles`): operator-level checks on the content stream.

async function stream(bytes: Uint8Array): Promise<string> {
  const doc = await PDFDocument.load(bytes);
  const contents = doc.getPage(0).node.Contents();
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
}
type Run = { font: string; size: number; color: string; x: number; y: number; text: string };
/** Every drawn string with its font, size, fill colour (as `r g b`) and position. */
const runsOf = (content: string): Run[] =>
  [
    ...content.matchAll(
      /BT\n([\d.]+ [\d.]+ [\d.]+) rg\n\/(\S+) ([\d.]+) Tf\n.*TL\n1 (?:-?[\d.]+) (?:-?[\d.]+) 1 (-?[\d.]+) (-?[\d.]+) Tm\n<([0-9A-Fa-f]*)> Tj/g,
    ),
  ].map((m) => ({
    // pdf-lib suffixes a font resource name with a number: it is not part of the face.
    font: m[2]!.replace(/-\d+$/, ""),
    size: Number(m[3]),
    color: m[1]!,
    x: Number(m[4]),
    y: Number(m[5]),
    text: Buffer.from(m[6]!, "hex").toString("latin1"),
  }));

const PAGE = { orgId: 1, title: "T", reference: "R", branding: { orgId: 1, name: "Acme" } };
const ROWS = [
  ["1", "Cable tray", "10"],
  ["2", "Cable", "5.5"],
];
const block = (extra: Partial<PdfTable> = {}, rows = ROWS): PdfTable => ({
  type: "table",
  currency: "USD",
  table: customTable({
    headers: ["#", "Description", "Amount"],
    rows,
    amountColumnIndex: 2,
    showSubtotal: false,
    showTotal: false,
  }),
  ...extra,
});
const render = (blocks: PdfBlock[]) => renderPdfBytes({ ...PAGE, blocks });
const content = async (table: PdfBlock) => stream(await render([table]));
const ops = async (table: PdfBlock) => (await pageOps(await render([table])))[0]!;
const helvetica = async (bold = false) => {
  const font = await (await PDFDocument.create()).embedFont(
    bold ? StandardFonts.HelveticaBold : StandardFonts.Helvetica,
  );
  return (value: string, size: number) => font.widthOfTextAtSize(value, size);
};
const body = (table: PdfTable, text: string) => runsOf(text).find((r) => r.text === table.table.rows[0]![1])!;
const withFamily: PdfTextStyle = { fontFamily: "helvetica" };

describe("absent means unchanged", () => {
  it("prints the same bytes with no styles, empty maps, or styles the engine ignores", async () => {
    const plain = await content(block());
    expect(await content(block({ cellStyles: {}, columnStyles: {}, rowStyles: {} }))).toBe(plain);
    const junk = {
      fill: "yellow",
      color: "#12",
      align: "justify",
      valign: "baseline",
      bold: "yes",
    } as unknown as PdfCellStyle;
    expect(
      await content(block({ cellStyles: { "0:1": junk }, columnStyles: { "2": junk }, rowStyles: { "1": junk } })),
    ).toBe(plain);
  });
});

describe("fill", () => {
  it("draws the cell's fill rectangle at the cell's extents, before its text", async () => {
    const out = await ops(block({ cellStyles: { "0:1": { fill: "#FFCC00" } } }));
    const filled = rects(out).filter((r) => r.fill === "#ffcc00");
    expect(filled).toHaveLength(1);
    const cell = filled[0]!;
    // Its neighbours in the same row share its top and height; the next row's cell in the column shares its x and width.
    const grid = rects(out).filter((r) => r.stroke !== undefined);
    const neighbour = grid.find((r) => r !== cell && Math.abs(r.y - cell.y) < 0.01)!;
    expect(neighbour.height).toBeCloseTo(cell.height, 5);
    const below = grid.find((r) => Math.abs(r.x - cell.x) < 0.01 && r.y < cell.y)!;
    expect(below.width).toBeCloseTo(cell.width, 5);
    expect(below.fill).not.toBe("#ffcc00");
    // The rectangle is still framed (the grid line stays) and comes before the text printed over it.
    expect(cell.stroke).toBeDefined();
    const order = out.findIndex((op) => op === cell);
    const text = out.findIndex((op) => op.kind === "text" && op.text === "Cable tray");
    expect(order).toBeLessThan(text);
  });

  it("fills a cell of a grid without frames too (horizontal grid)", async () => {
    const spec = {
      ...PAGE,
      tableStyle: { grid: "horizontal" as const },
      blocks: [block({ cellStyles: { "1:2": { fill: "#00FF00" } } })],
    };
    const out = (await pageOps(await renderPdfBytes(spec)))[0]!;
    const filled = rects(out).filter((r) => r.fill === "#00ff00");
    expect(filled).toHaveLength(1);
  });

  it("never fills the heading row, whatever the column style says", async () => {
    const out = await ops(block({ columnStyles: { "1": { fill: "#FFCC00" } } }));
    const filled = rects(out).filter((r) => r.fill === "#ffcc00");
    expect(filled).toHaveLength(ROWS.length);
    const headingTop = Math.max(...rects(out).map((r) => r.y + r.height));
    expect(filled.every((r) => r.y + r.height < headingTop - 1)).toBe(true);
  });
});

describe("weight, slant and colour", () => {
  it("bold switches to the bold face; false removes the table's bold", async () => {
    const regular = await content(block({ bodyStyle: withFamily }));
    expect(body(block(), regular).font).toBe("Helvetica");
    const bold = await content(block({ bodyStyle: withFamily, cellStyles: { "0:1": { bold: true } } }));
    expect(body(block(), bold).font).toContain("Helvetica-Bold");
    const other = runsOf(bold).find((r) => r.text === "Cable")!;
    expect(other.font).toBe("Helvetica");
    const off = await content(
      block({ bodyStyle: { ...withFamily, bold: true }, columnStyles: { "1": { bold: false } } }),
    );
    expect(runsOf(off).find((r) => r.text === "Cable")!.font).toBe("Helvetica");
    expect(runsOf(off).find((r) => r.text === "1")!.font).toContain("Bold");
  });

  it("italic prints the real italic face of a standard family, and bold italic together", async () => {
    const italic = await content(block({ bodyStyle: withFamily, rowStyles: { "0": { italic: true } } }));
    expect(runsOf(italic).find((r) => r.text === "Cable tray")!.font).toBe("Helvetica-Oblique");
    expect(runsOf(italic).find((r) => r.text === "Cable")!.font).toBe("Helvetica");
    const both = await content(
      block({ bodyStyle: withFamily, cellStyles: { "0:1": { italic: true, bold: true } } }),
    );
    expect(runsOf(both).find((r) => r.text === "Cable tray")!.font).toBe("Helvetica-BoldOblique");
  });

  it("color sets the text's fill colour, only for that cell", async () => {
    const out = await content(block({ cellStyles: { "0:1": { color: "#FF0000" } } }));
    expect(runsOf(out).find((r) => r.text === "Cable tray")!.color).toBe("1 0 0");
    expect(runsOf(out).find((r) => r.text === "Cable")!.color).toBe("0 0 0");
  });
});

describe("alignment", () => {
  const place = async (style: PdfCellStyle) => {
    const table = block({ bodyStyle: withFamily, cellStyles: { "0:1": style } });
    const out = await ops(table);
    const run = runsOf(await content(table)).find((r) => r.text === "Cable tray")!;
    // The description column's cell: the rectangle that contains the text's baseline and starts left of it.
    const frame = rects(out)
      .filter((r) => run.y > r.y && run.y < r.y + r.height && run.x >= r.x && run.x <= r.x + r.width)
      .pop() as Rect;
    return { run, frame, width: (await helvetica())("Cable tray", run.size) };
  };

  it("left, centre and right put the text at the matching x inside the cell", async () => {
    const left = await place({ align: "left" });
    const pad = left.run.x - left.frame.x;
    expect(pad).toBeGreaterThan(0);
    const center = await place({ align: "center" });
    expect(center.run.x + center.width / 2).toBeCloseTo(center.frame.x + center.frame.width / 2, 3);
    const right = await place({ align: "right" });
    expect(right.run.x + right.width).toBeCloseTo(right.frame.x + right.frame.width - pad, 3);
  });

  it("wins over a column alignment and over the table's default", async () => {
    const asColumn = await place({});
    expect(asColumn.run.x).toBeGreaterThan(0);
    const table = block({
      bodyStyle: { ...withFamily, align: "right" },
      columnAlign: [null, "center", null],
      cellStyles: { "0:1": { align: "left" } },
    });
    const run = runsOf(await content(table)).find((r) => r.text === "Cable tray")!;
    const other = runsOf(await content(table)).find((r) => r.text === "Cable")!;
    const frame = rects(await ops(table)).find((r) => other.x > r.x && other.x < r.x + r.width && other.y > r.y && other.y < r.y + r.height)!;
    // The styled cell is flush left; its neighbour below still centres (the column alignment).
    expect(run.x - frame.x).toBeLessThan(8);
    expect(other.x - frame.x).toBeGreaterThan(8);
  });
});

describe("vertical alignment", () => {
  // A description that wraps onto several lines makes the row taller than the one-line amount beside it.
  const rowsTall = [["1", Array.from({ length: 40 }, () => "word").join(" "), "10"]];
  const baseline = async (valign?: "top" | "middle" | "bottom") =>
    runsOf(
      await content(
        block(
          { bodyStyle: withFamily, ...(valign ? { cellStyles: { "0:2": { valign } } } : {}) },
          rowsTall,
        ),
      ),
    ).find((r) => r.text === "10")!;

  it("top, middle and bottom move a short cell within a taller row by whole line steps", async () => {
    const top = await baseline("top");
    const middle = await baseline("middle");
    const bottom = await baseline("bottom");
    const line = top.size * 1.2;
    // The row holds n lines; a one-line cell moves by (n - 1) lines between top and bottom, half of that to the middle.
    const lines = (top.y - bottom.y) / line;
    expect(lines).toBeGreaterThanOrEqual(2);
    expect(lines).toBeCloseTo(Math.round(lines), 3);
    expect(top.y - middle.y).toBeCloseTo((top.y - bottom.y) / 2, 3);
    expect(middle.y - bottom.y).toBeCloseTo((top.y - bottom.y) / 2, 3);
    // No valign is the middle, as before.
    expect((await baseline()).y).toBeCloseTo(middle.y, 5);
  });
});

describe("precedence: cell > row > column > table", () => {
  it("resolves fill, colour and weight layer by layer", async () => {
    const table = block({
      bodyStyle: { ...withFamily, bold: true },
      columnStyles: { "1": { fill: "#111111", color: "#0000FF", bold: false } },
      rowStyles: { "0": { fill: "#222222", color: "#00FF00" } },
      cellStyles: { "0:1": { fill: "#333333" } },
    });
    const out = await ops(table);
    const fills = rects(out).filter((r) => ["#111111", "#222222", "#333333"].includes(r.fill ?? ""));
    // Row 0: cells 0 and 2 take the row's fill, cell 1 its own; row 1: cell 1 takes the column's.
    expect(fills.map((r) => r.fill)).toEqual(["#222222", "#333333", "#222222", "#111111"]);
    const runs = runsOf(await content(table));
    // Colour: the cell inherits the row's green over the column's blue; row 1 keeps the column's blue.
    expect(runs.find((r) => r.text === "Cable tray")!.color).toBe("0 1 0");
    expect(runs.find((r) => r.text === "Cable")!.color).toBe("0 0 1");
    // Weight: the column un-bolds what the table's body style made bold; other columns stay bold.
    expect(runs.find((r) => r.text === "Cable")!.font).toBe("Helvetica");
    expect(runs.find((r) => r.text === "2")!.font).toContain("Bold");
  });
});

describe("merged cells", () => {
  it("a style on the anchor of a `<<` merge fills the whole merged width", async () => {
    const rows = [["1", "Cable tray", "<<"]];
    const out = await ops(block({ cellStyles: { "0:1": { fill: "#FFCC00" } } }, rows));
    const merged = rects(out).find((r) => r.fill === "#ffcc00")!;
    const heading = rects(out).filter((r) => r.stroke !== undefined && r.fill !== "#ffcc00");
    // The merged cell is as wide as the two columns it covers (the heading cells above it).
    const widths = heading.slice(0, 3).map((r) => r.width);
    expect(merged.width).toBeCloseTo(widths[1]! + widths[2]!, 3);
  });
});

describe("layout report", () => {
  it("the table's row regions do not change with formatting", async () => {
    const regions = async (table: PdfBlock) =>
      (await renderPdfWithLayout({ ...PAGE, blocks: [{ ...table, sourceId: "t1" } as PdfBlock] })).layout.regions.filter(
        (r) => r.kind === "table_row",
      );
    const plain = await regions(block());
    const styled = await regions(
      block({
        bodyStyle: withFamily,
        columnStyles: { "1": { bold: true } },
        cellStyles: { "0:1": { fill: "#FFCC00", valign: "bottom", align: "right" } },
      }),
    );
    expect(plain).toHaveLength(ROWS.length);
    // A bold column can only widen the text; with short words the regions are those of the plain table.
    expect(styled.map((r) => [r.rowIndex, r.x, r.w])).toEqual(plain.map((r) => [r.rowIndex, r.x, r.w]));
  });
});
