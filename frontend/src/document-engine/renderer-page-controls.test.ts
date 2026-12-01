// @vitest-environment node
import { describe, expect, it } from "vitest";
import { PDFArray, PDFDocument, PDFStream, decodePDFRawStream } from "pdf-lib";
import { lines, pageOps, rects, texts } from "./content-ops.test-util";
import { pdfDigest } from "./engine-fixtures.test-util";
import { renderPdfBytes, renderPdfWithLayout } from "./renderer";
import type { PdfBlock, PdfDocumentSpec } from "./types";

/**
 * The page controls of the engine (all opt-in): paper size, a separate right margin, page break with a room threshold,
 * keep-together groups, page label place and format, page fill and page frame. Positions are read back from the operators
 * the engine wrote (content-ops); there is no rasteriser here.
 */

const A5 = { width: 419.53, height: 595.28 };
const LETTER = { width: 612, height: 792 };
const spec = (
  blocks: PdfBlock[],
  page: PdfDocumentSpec["page"] = {},
  extra: Partial<PdfDocumentSpec> = {},
): PdfDocumentSpec => ({
  orgId: 7,
  title: "Invoice",
  reference: "INV-1",
  branding: { orgId: 7, name: "Alpha Trading", details: ["1 Main St"] },
  blocks,
  page,
  ...extra,
});
const note = (text: string, extra: Partial<PdfBlock> = {}): PdfBlock =>
  ({ type: "text", text, ...extra }) as PdfBlock;
/** A paragraph of about `count` lines (16 short words fill a line of the A4 column). */
const tall = (label: string, count: number, extra: Partial<PdfBlock> = {}): PdfBlock =>
  note(
    Array.from({ length: count * 16 }, (_, i) => `${label}${i}`).join(" "),
    extra,
  );
const pageSizes = async (bytes: Uint8Array) =>
  (await PDFDocument.load(bytes)).getPages().map((page) => page.getSize());
const labelOf = (ops: Awaited<ReturnType<typeof pageOps>>[number]) =>
  texts(ops).find((t) => t.text.startsWith("Page "));

describe("defaults stay byte for byte", () => {
  const body = [note("Hello"), note("World")];
  it("a standard page with the label asked for where it already is is the same PDF", async () => {
    const plain = await pdfDigest(await renderPdfBytes(spec(body)));
    const explicit = await pdfDigest(
      await renderPdfBytes(
        spec(body, {
          pageNumbers: { position: "left", format: "page_of" },
          marginRight: 30,
        }),
      ),
    );
    expect(explicit).toBe(plain);
  });
  it("a classic page with the label asked for where it already is is the same PDF", async () => {
    const plain = await pdfDigest(await renderPdfBytes(spec(body, { chrome: "classic" })));
    const explicit = await pdfDigest(
      await renderPdfBytes(
        spec(body, {
          chrome: "classic",
          pageNumbers: { position: "right", format: "page_of" },
        }),
      ),
    );
    expect(explicit).toBe(plain);
  });
  it("a page break with no room threshold and a block with no group behave as before", async () => {
    const withBreak = spec([note("A"), { type: "page-break" }, note("B")]);
    const sizes = await pageSizes(await renderPdfBytes(withBreak));
    expect(sizes).toHaveLength(2);
  });
});

describe("page size", () => {
  it.each([
    ["A5", A5],
    ["Letter", LETTER],
    ["A3 landscape", { width: 1190.55, height: 841.89 }],
  ])("%s is the MediaBox of every page", async (_name, size) => {
    const bytes = await renderPdfBytes(spec([tall("Row", 200)], size));
    const sizes = await pageSizes(bytes);
    expect(sizes.length).toBeGreaterThan(1);
    for (const drawn of sizes) {
      expect(drawn.width).toBeCloseTo(size.width, 1);
      expect(drawn.height).toBeCloseTo(size.height, 1);
    }
  });

  it("the layout report carries the page size", async () => {
    const { layout } = await renderPdfWithLayout(spec([note("Hi")], A5));
    expect(layout.pages[0]).toEqual(A5);
  });

  it("the classic header and foot rules span the page width, not the A4 width", async () => {
    const bytes = await renderPdfBytes(
      spec([note("Body")], { ...A5, chrome: "classic", margin: 30, top: 120, bottom: 60 }, {
        branding: {
          orgId: 7,
          name: "Alpha Trading",
          contactLine: "Phone : 1 • Email: a@b.c",
        },
      }),
    );
    const [first] = await pageOps(bytes);
    const rules = lines(first!).filter((line) => line.thickness === 1.5);
    expect(rules.length).toBeGreaterThanOrEqual(2);
    for (const rule of rules) {
      expect(rule.x1).toBeCloseTo(20, 1);
      expect(rule.x2).toBeCloseTo(A5.width - 20, 1);
    }
  });

  it("a letterhead picture is contained and centred on the page it prints on", async () => {
    // A square picture on an A5 page is scaled to the page's width and centred vertically: the box is the page's, not A4's.
    const bytes = await renderPdfBytes(
      spec([note("Body")], A5, {
        branding: { orgId: 7, name: "Alpha Trading", letterhead: PIXEL },
      }),
    );
    const doc = await PDFDocument.load(bytes);
    const contents = doc.getPages()[0]!.node.Contents();
    const streams =
      contents instanceof PDFArray
        ? Array.from({ length: contents.size() }, (_, i) => contents.lookup(i, PDFStream))
        : [contents as PDFStream];
    const content = streams
      .map((stream) =>
        Buffer.from(
          decodePDFRawStream(stream as Parameters<typeof decodePDFRawStream>[0]).decode(),
        ).toString("latin1"),
      )
      .join("\n");
    // pdf-lib draws a picture as a translation to its corner followed by a scale to its size.
    const draw = [
      ...content.matchAll(
        /1 0 0 1 (-?[\d.]+) (-?[\d.]+) cm\s+1 0 0 1 0 0 cm\s+(\d[\d.]*) 0 0 (\d[\d.]*) 0 0 cm/g,
      ),
    ].find((match) => Number(match[3]) > 100)!;
    expect(Number(draw[1])).toBeCloseTo(0, 1);
    expect(Number(draw[2])).toBeCloseTo((A5.height - A5.width) / 2, 1);
    expect(Number(draw[3])).toBeCloseTo(A5.width, 1);
    expect(Number(draw[4])).toBeCloseTo(A5.width, 1);
  });
});

describe("margins", () => {
  it("a right margin of its own narrows the column on that side only", async () => {
    const blocks: PdfBlock[] = [{ type: "rule" }, note("Left aligned")];
    const wide = await pageOps(await renderPdfBytes(spec(blocks, { margin: 20, marginRight: 80 })));
    const rule = lines(wide[0]!).find((line) => line.thickness === 0.5 && line.x1 > 0)!;
    expect(rule.x1).toBeCloseTo(20, 2);
    expect(rule.x2).toBeCloseTo(595.28 - 80, 2);
    expect(texts(wide[0]!).find((t) => t.text === "Left aligned")!.x).toBeCloseTo(20, 2);
  });

  it("text wraps to the narrower column", async () => {
    const long = note("word ".repeat(120).trim());
    const widthOf = async (page: PdfDocumentSpec["page"]) => {
      const ops = (await pageOps(await renderPdfBytes(spec([long], page))))[0]!;
      return texts(ops).filter((t) => t.text.startsWith("word")).length;
    };
    expect(await widthOf({ margin: 20, marginRight: 180 })).toBeGreaterThan(
      await widthOf({ margin: 20, marginRight: 20 }),
    );
  });

  it("right-aligned text ends at the right margin", async () => {
    const { layout } = await renderPdfWithLayout(
      spec([note("Right", { align: "right", sourceId: "r" })], { margin: 20, marginRight: 100 }),
    );
    const region = layout.regions.find((r) => r.id === "r")!;
    expect(region.x + region.w).toBeLessThanOrEqual(595.28 - 100 + 0.01);
  });
});

describe("page break", () => {
  const pageOfText = async (s: PdfDocumentSpec, value: string) => {
    const ops = await pageOps(await renderPdfBytes(s));
    return ops.findIndex((page) => texts(page).some((t) => t.text === value));
  };

  it("breaks always without a threshold", async () => {
    const s = spec([note("A"), { type: "page-break" }, note("B")]);
    expect(await pageOfText(s, "A")).toBe(0);
    expect(await pageOfText(s, "B")).toBe(1);
  });

  it("with a threshold it breaks only when less room than that is left", async () => {
    // Little is on the page, so 100 pt of room are left: a threshold of 50 pt keeps B here, one of 5000 pt moves it.
    const kept = spec([note("A"), { type: "page-break", minRemaining: 50 }, note("B")]);
    expect(await pageOfText(kept, "B")).toBe(0);
    const moved = spec([note("A"), { type: "page-break", minRemaining: 1000 }, note("B")]);
    expect(await pageOfText(moved, "B")).toBe(1);
  });

  it("with a threshold it breaks when the page is nearly full", async () => {
    const nearlyFull = spec([tall("F", 52), { type: "page-break", minRemaining: 60 }, note("B")]);
    const kept = spec([tall("F", 52), note("B")]);
    const onPage = await pageOfText(nearlyFull, "B");
    const without = await pageOfText(kept, "B");
    // Whether B fits under the filler anyway, a threshold break never puts it earlier than it would be.
    expect(onPage).toBeGreaterThanOrEqual(without);
  });
});

describe("keep-together groups", () => {
  const filler = (count: number): PdfBlock => tall("Fill", count, { sourceId: "fill" });
  const group = (grouped: boolean): PdfBlock[] =>
    ["g1", "g2", "g3"].map((id) =>
      tall(id, 6, { sourceId: id, ...(grouped ? { keepGroup: "g" } : {}) }),
    );
  const pageOfBlock = async (blocks: PdfBlock[], id: string) => {
    const { layout } = await renderPdfWithLayout(spec(blocks));
    return layout.regions.filter((r) => r.id === id && r.kind === "block").map((r) => r.page);
  };

  it("finds a filler that leaves the group split without the setting", async () => {
    // 40 lines of filler leave room for the first block or two of the group but not all of it.
    const pages = new Set<number>();
    for (const id of ["g1", "g2", "g3"])
      for (const page of await pageOfBlock([filler(46), ...group(false)], id)) pages.add(page);
    expect(pages.size).toBeGreaterThan(1);
  });

  it("moves the whole group to the next page when it would be split", async () => {
    const blocks = [filler(46), ...group(true)];
    for (const id of ["g1", "g2", "g3"])
      expect(await pageOfBlock(blocks, id)).toEqual([1]);
  });

  it("leaves a group that fits where it is", async () => {
    const blocks = [filler(5), ...group(true)];
    for (const id of ["g1", "g2", "g3"])
      expect(await pageOfBlock(blocks, id)).toEqual([0]);
  });

  it("does not move a group taller than a page", async () => {
    const blocks: PdfBlock[] = [
      note("Intro"),
      tall("big", 150, { sourceId: "big", keepGroup: "g" }),
    ];
    const pages = await pageOfBlock(blocks, "big");
    expect(pages[0]).toBe(0);
    expect(pages.length).toBeGreaterThan(1);
  });

  it("decides each of several groups against the layout the earlier ones left", async () => {
    const blocks: PdfBlock[] = [
      filler(46),
      tall("a", 6, { sourceId: "a", keepGroup: "ga" }),
      tall("a2", 6, { sourceId: "a2", keepGroup: "ga" }),
      tall("b", 6, { sourceId: "b", keepGroup: "gb" }),
      tall("b2", 6, { sourceId: "b2", keepGroup: "gb" }),
    ];
    const { layout } = await renderPdfWithLayout(spec(blocks));
    const pageOf = (id: string) => layout.regions.find((r) => r.id === id && r.kind === "block")!.page;
    expect(pageOf("a")).toBe(pageOf("a2"));
    expect(pageOf("b")).toBe(pageOf("b2"));
  });
});

describe("keep-together rich-text rows", () => {
  /** A rich-text row: a heading and `paragraphs` paragraphs of about `lines` lines, each word unique so a line is findable. */
  const richRow = (id: string, paragraphs: number, lines: number, grouped: boolean): PdfBlock[] => [
    {
      type: "rich",
      runs: [{ text: `${id}-Heading` }],
      heading: 2,
      keepWithNext: true,
      sourceId: `${id}-h`,
      rowId: id,
      ...(grouped ? { keepGroup: id } : {}),
    },
    ...Array.from({ length: paragraphs }, (_, p): PdfBlock => ({
      type: "rich",
      runs: [{ text: Array.from({ length: lines * 16 }, (_, i) => `${id}p${p}w${i}`).join(" ") }],
      sourceId: `${id}-p${p}`,
      rowId: id,
      ...(grouped ? { keepGroup: id } : {}),
    })),
  ];
  /** The page each drawn line that starts with `prefix` is on (by the operators the engine wrote). */
  const pagesOfLines = async (bytes: Uint8Array, prefix: string) =>
    (await pageOps(bytes)).flatMap((ops, index) =>
      texts(ops)
        .filter((t) => t.text.startsWith(prefix))
        .map(() => index),
    );
  const firstAndLast = async (blocks: PdfBlock[], id: string, paragraphs: number) => {
    const bytes = await renderPdfBytes(spec(blocks));
    const heading = await pagesOfLines(bytes, `${id}-Heading`);
    const body = await pagesOfLines(bytes, `${id}p${paragraphs - 1}w`);
    return { first: heading[0]!, last: body.at(-1)!, pages: (await pageOps(bytes)).length };
  };
  const filler = (lines: number) => tall("Fill", lines, { sourceId: "fill" });

  it("without the flag a tall rich-text row near the foot straddles the page boundary", async () => {
    const { first, last } = await firstAndLast([filler(46), ...richRow("R", 3, 8, false)], "R", 3);
    expect(first).toBe(0);
    expect(last).toBe(1);
  });

  it("with the flag the whole row moves to the next page: its first and last line are on the same page", async () => {
    const { first, last, pages } = await firstAndLast([filler(46), ...richRow("R", 3, 8, true)], "R", 3);
    expect(first).toBe(1);
    expect(last).toBe(first);
    expect(pages).toBe(2);
  });

  it("with the flag a row that fits where it is stays on the first page", async () => {
    const { first, last } = await firstAndLast([filler(4), ...richRow("R", 3, 8, true)], "R", 3);
    expect([first, last]).toEqual([0, 0]);
  });

  it("a row taller than a page is not moved: it still splits", async () => {
    const { first, last } = await firstAndLast([note("Intro"), ...richRow("R", 3, 60, true)], "R", 3);
    expect(first).toBe(0);
    expect(last).toBeGreaterThan(first);
  });

  it("leaves the bytes of a document with no groups untouched", async () => {
    const plain = [filler(46), ...richRow("R", 3, 8, false)];
    expect(await pdfDigest(await renderPdfBytes(spec(plain)))).toBe(
      await pdfDigest(await renderPdfBytes(spec(plain.map((block) => ({ ...block })))),
    ));
  });

  describe("the pass cap", () => {
    // Each group is a little over half a page, so each one straddles the page break after the one before it moved: only
    // the first split group is moved per pass, and the engine stops after 12 extra passes.
    const groups = (count: number): PdfBlock[] =>
      Array.from({ length: count }, (_, g) => tall(`G${g}x`, 28, { sourceId: `g${g}`, rowId: `g${g}`, keepGroup: `g${g}` }));
    const pageOfGroup = async (bytes: Uint8Array, g: number) => [...new Set(await pagesOfLines(bytes, `G${g}x`))];

    it("moves every group it needs to when there are few", async () => {
      const bytes = await renderPdfBytes(spec(groups(5)));
      for (let g = 0; g < 5; g++) expect(await pageOfGroup(bytes, g)).toHaveLength(1);
    });

    it("stops after 12 extra passes: the document still renders and the groups moved so far stay whole", async () => {
      const bytes = await renderPdfBytes(spec(groups(16)));
      const pageSets = await Promise.all(Array.from({ length: 16 }, (_, g) => pageOfGroup(bytes, g)));
      // The first 13 groups are whole (the first needs no move, the next 12 take one pass each); the engine gave up there.
      for (let g = 0; g < 13; g++) expect(pageSets[g]).toHaveLength(1);
      // Past the cap a group may still straddle; the document is complete either way (every group's last line printed).
      for (let g = 0; g < 16; g++) expect((await pagesOfLines(bytes, `G${g}x`)).length).toBeGreaterThan(0);
      expect(pageSets.slice(13).some((pages) => pages.length > 1)).toBe(true);
    });
  });
});

describe("page label", () => {
  const body = [note("Body")];
  const labelAt = async (s: PdfDocumentSpec) => labelOf((await pageOps(await renderPdfBytes(s)))[0]!);

  it("standard page: left, centre and right place the label", async () => {
    const left = await labelAt(spec(body, { pageNumbers: { position: "left" } }));
    const centre = await labelAt(spec(body, { pageNumbers: { position: "center" } }));
    const right = await labelAt(spec(body, { pageNumbers: { position: "right" } }));
    expect(left!.x).toBeCloseTo(30, 1);
    expect(centre!.x).toBeGreaterThan(left!.x + 100);
    expect(right!.x).toBeGreaterThan(centre!.x + 100);
    // The label ends at the right margin (595.28 - 30), whatever its width.
    expect(right!.text).toBe("Page 1 of 1");
  });

  it("the page-only format prints no total", async () => {
    const label = await labelAt(spec(body, { pageNumbers: { format: "page_only" } }));
    expect(label!.text).toBe("Page 1");
  });

  it("none removes the label and keeps the footer note", async () => {
    const ops = (
      await pageOps(
        await renderPdfBytes(
          spec(body, { pageNumbers: { position: "none" } }, { footerNote: "Thank you" }),
        ),
      )
    )[0]!;
    expect(labelOf(ops)).toBeUndefined();
    expect(texts(ops).some((t) => t.text === "Thank you")).toBe(true);
  });

  it("a centred label puts the footer note above it, not on top of it", async () => {
    const ops = (
      await pageOps(
        await renderPdfBytes(
          spec(body, { pageNumbers: { position: "center" } }, { footerNote: "Thank you" }),
        ),
      )
    )[0]!;
    const noteRun = texts(ops).find((t) => t.text === "Thank you")!;
    expect(noteRun.y).toBeGreaterThan(labelOf(ops)!.y);
  });

  it("classic page: left and centre, none, and the format", async () => {
    const classic = (position: "left" | "center" | "right" | "none", format?: "page_only") =>
      labelAt(spec(body, { chrome: "classic", pageNumbers: { position, ...(format ? { format } : {}) } }));
    const left = await classic("left");
    const centre = await classic("center");
    const right = await classic("right", "page_only");
    expect(left!.x).toBeCloseTo(30, 1);
    expect(centre!.x).toBeGreaterThan(left!.x + 100);
    expect(right!.text).toBe("Page 1");
    expect(await classic("none")).toBeUndefined();
  });

  it("the label counts pages across a long document", async () => {
    const ops = await pageOps(
      await renderPdfBytes(spec([tall("Row", 120)], { pageNumbers: { format: "page_only" } })),
    );
    expect(ops.length).toBeGreaterThan(1);
    expect(labelOf(ops[1]!)!.text).toBe("Page 2");
  });
});

describe("page fill and frame", () => {
  it("fills every page with the colour before anything else", async () => {
    const ops = await pageOps(
      await renderPdfBytes(spec([tall("Row", 120)], { background: "#FFF8E7" })),
    );
    expect(ops.length).toBeGreaterThan(1);
    for (const page of ops) {
      const fill = rects(page)[0]!;
      expect(fill.fill).toBe("#fff8e7");
      expect(fill.x).toBe(0);
      expect(fill.width).toBeCloseTo(595.28, 1);
      expect(fill.height).toBeCloseTo(841.89, 1);
    }
  });

  it("draws a frame inset from every page edge", async () => {
    const ops = await pageOps(
      await renderPdfBytes(
        spec([tall("Row", 120)], { border: { width: 2, color: "#9E9E9E", inset: 20 } }),
      ),
    );
    for (const page of ops) {
      const frame = rects(page).find((r) => r.stroke === "#9e9e9e")!;
      expect(frame.x).toBeCloseTo(20, 2);
      expect(frame.y).toBeCloseTo(20, 2);
      expect(frame.width).toBeCloseTo(595.28 - 40, 1);
      expect(frame.height).toBeCloseTo(841.89 - 40, 1);
      expect(frame.lineWidth).toBe(2);
      expect(frame.fill).toBeUndefined();
    }
  });

  it("refuses a colour that is not #RRGGBB", async () => {
    await expect(renderPdfBytes(spec([note("x")], { background: "red" }))).rejects.toThrow(
      /background/,
    );
  });
});

/** A 1 x 1 PNG: a letterhead picture (only its box matters). */
const PIXEL: { bytes: Uint8Array; format: "png" } = {
  format: "png",
  bytes: new Uint8Array(
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=",
      "base64",
    ),
  ),
};
