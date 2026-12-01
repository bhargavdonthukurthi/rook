/* eslint-disable local/feature-policy -- the tests set user-chosen document colours (user data, not theme colours) */
// @vitest-environment node
import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { reserveLetterheadSpace } from "../../../api/letterhead-asset";
import { lines, pageOps, rects, texts } from "../../../document-engine/content-ops.test-util";
import { pdfDigest } from "../../../document-engine/engine-fixtures.test-util";
import { renderPdfBytes, renderPdfWithLayout } from "../../../document-engine/renderer";
import { newDocument } from "../model";
import { documentPdfSpec } from "../pdf";
import { LAYOUT_SNAPSHOT_KEY } from "./document-design";
import { newBlock } from "./layout-ops";
import {
  PAPERS,
  pageNumbersSpec,
  paperSizeMm,
  paperSizePt,
  resolvePaper,
} from "./page-settings";
import {
  createDefaultTemplateSchema,
  templateLayoutSchemaValidator,
  type LayoutGridRow,
  type TemplateLayoutSchema,
} from "./types/template-schema";

// The page controls of a design (paper size, margins, page break, keep together, page numbers, fill, border), from the
// schema through the PDF spec to the operators the engine wrote. No rasteriser: positions are read from the content.

const org = {
  id: 21,
  name: "Alpha Contracting",
  currency: "AED",
  brand_color: "0F3284",
  address: "Business Bay, Dubai",
  email: "billing@alpha.test",
  phone: "+971 4 000 0000",
  meta_json: {},
};
const MM = 72 / 25.4;
const A4 = { width: 595.28, height: 841.89 };

/** Header, title and item table only, as the other PDF tests use (nothing standard Helvetica cannot encode). */
function design(edit: (schema: TemplateLayoutSchema) => void = () => {}): TemplateLayoutSchema {
  const schema = createDefaultTemplateSchema("quote");
  schema.rows = schema.rows.filter((row) =>
    row.columns.every((c) => ["company_header", "document_title", "dynamic_table"].includes(c.block.type)),
  );
  edit(schema);
  return schema;
}
const textRow = (id: string, words: number, extra: Partial<LayoutGridRow> = {}): LayoutGridRow => ({
  id,
  visible: true,
  columns: [
    {
      id: `${id}-c`,
      widthPct: 100,
      block: {
        type: "text",
        id: `${id}-b`,
        text: Array.from({ length: words }, (_, i) => `${id}${i}`).join(" "),
      },
    },
  ],
  ...extra,
});
const draftOf = (schema: TemplateLayoutSchema) => {
  const d = newDocument(org, "quote", "2026-11-24");
  d.reference = "Q-1";
  d.clientName = "Client Co";
  d.items = [{ description: "Supply and install", quantity: 1, unitPrice: 1000, type: "standard" as const }];
  d.metaJson = { ...d.metaJson, [LAYOUT_SNAPSHOT_KEY]: schema };
  return d;
};
const specOf = (schema: TemplateLayoutSchema) => documentPdfSpec(org, draftOf(schema));
const pagesOf = async (schema: TemplateLayoutSchema) =>
  (await PDFDocument.load(await renderPdfBytes(specOf(schema)))).getPages();

describe("a design without page controls prints as before", () => {
  it("adds none of the new keys to the engine page", () => {
    const page = specOf(design()).page!;
    for (const key of ["width", "height", "marginRight", "pageNumbers", "background", "border"])
      expect(key in page).toBe(false);
  });

  it("an explicit A4 is the same PDF as no paper size", async () => {
    const plain = await pdfDigest(await renderPdfBytes(specOf(design())));
    const explicit = await pdfDigest(
      await renderPdfBytes(specOf(design((s) => (s.pageConfig.paperSize = "a4")))),
    );
    expect(explicit).toBe(plain);
  });

  it("the page numbers asked for where the page style already puts them are the same PDF", async () => {
    const plain = await pdfDigest(await renderPdfBytes(specOf(design())));
    const explicit = await pdfDigest(
      await renderPdfBytes(
        specOf(
          design((s) => {
            s.pageConfig.pageNumbers = "footer_left";
            s.pageConfig.pageNumberFormat = "page_of";
          }),
        ),
      ),
    );
    expect(explicit).toBe(plain);
  });
});

describe("paper size", () => {
  const SIZES = {
    a4: [595.28, 841.89],
    a5: [419.53, 595.28],
    a3: [841.89, 1190.55],
    letter: [612, 792],
    legal: [612, 1008],
  } as const;

  it.each(Object.entries(SIZES))("%s: portrait and landscape MediaBox", async (id, [w, h]) => {
    for (const landscape of [false, true]) {
      const pages = await pagesOf(
        design((s) => {
          s.pageConfig.paperSize = id as keyof typeof SIZES;
          s.pageConfig.orientation = landscape ? "landscape" : "portrait";
        }),
      );
      const size = pages[0]!.getSize();
      expect(size.width).toBeCloseTo(landscape ? h : w, 1);
      expect(size.height).toBeCloseTo(landscape ? w : h, 1);
    }
  });

  it("the table lists A4, A5, A3, Letter and Legal and agrees with the sheet in millimetres", () => {
    expect(PAPERS.map((paper) => paper.id)).toEqual(["a4", "a5", "a3", "letter", "legal"]);
    expect(paperSizeMm({ size: "A4", orientation: "portrait", paperSize: "a5" })).toEqual({ width: 148, height: 210 });
    expect(paperSizeMm({ size: "A4", orientation: "landscape", paperSize: "legal" })).toEqual({
      width: 355.6,
      height: 215.9,
    });
    for (const paper of PAPERS) {
      expect(paper.widthPt).toBeCloseTo(paper.widthMm * MM, 0);
      expect(paper.heightPt).toBeCloseTo(paper.heightMm * MM, 0);
    }
  });

  it("paperSize wins over the older size; size alone still means A4 or Letter", () => {
    expect(resolvePaper({ size: "LETTER", paperSize: "a5" }).id).toBe("a5");
    expect(resolvePaper({ size: "LETTER" }).id).toBe("letter");
    expect(resolvePaper({ size: "A4" }).id).toBe("a4");
    expect(paperSizePt({ size: "LETTER", orientation: "portrait" })).toEqual({ width: 612, height: 792 });
    expect(paperSizePt({ size: "A4", orientation: "landscape" })).toBeUndefined();
  });

  it("the layout report carries the A5 and landscape page sizes", async () => {
    const a5 = await renderPdfWithLayout(specOf(design((s) => (s.pageConfig.paperSize = "a5"))));
    expect(a5.layout.pages[0]).toEqual({ width: 419.53, height: 595.28 });
    const wide = await renderPdfWithLayout(
      specOf(
        design((s) => {
          s.pageConfig.paperSize = "a5";
          s.pageConfig.orientation = "landscape";
        }),
      ),
    );
    expect(wide.layout.pages[0]).toEqual({ width: 595.28, height: 419.53 });
  });

  it("a classic page on A5 and on Letter draws its rules across the page width", async () => {
    for (const [paperSize, width] of [
      ["a5", 419.53],
      ["letter", 612],
    ] as const) {
      const schema = design((s) => {
        s.pageConfig.chrome = "classic";
        s.pageConfig.paperSize = paperSize;
      });
      const [first] = await pageOps(await renderPdfBytes(specOf(schema)));
      const rules = lines(first!).filter((line) => line.thickness === 1.5);
      expect(rules.length).toBeGreaterThanOrEqual(2);
      for (const rule of rules) {
        expect(rule.x1).toBeCloseTo(20, 1);
        expect(rule.x2).toBeCloseTo(width - 20, 1);
      }
    }
  });
});

describe("margins per side", () => {
  const widths = (schema: TemplateLayoutSchema) => specOf(schema).page!;

  it("the left margin is the engine margin and a different right margin is its own", () => {
    const page = widths(design((s) => (s.pageConfig.marginsMm = { top: 20, right: 40, bottom: 18, left: 10 })));
    expect(page.margin).toBeCloseTo(10 * MM);
    expect(page.marginRight).toBeCloseTo(40 * MM);
    expect(page.top).toBeCloseTo(20 * MM);
    expect(page.bottom).toBeCloseTo(18 * MM);
  });

  it("equal sides add no right margin", () => {
    expect("marginRight" in widths(design((s) => (s.pageConfig.marginsMm = { top: 10, right: 12, bottom: 10, left: 12 })))).toBe(
      false,
    );
  });

  it("the content keeps to the left and right margins the design chose", async () => {
    const schema = design((s) => {
      s.pageConfig.marginsMm = { top: 20, right: 40, bottom: 20, left: 10 };
      s.rows.push(textRow("note", 400));
    });
    const bytes = await renderPdfBytes(specOf(schema));
    const [first] = await pageOps(bytes);
    const left = 10 * MM;
    const right = A4.width - 40 * MM;
    for (const run of texts(first!)) {
      if (run.text.startsWith("Page ")) continue;
      expect(run.x).toBeGreaterThanOrEqual(left - 0.01);
    }
    const { layout } = await renderPdfWithLayout(specOf(schema));
    const blocks = layout.regions.filter((r) => r.kind === "block");
    expect(blocks.length).toBeGreaterThan(0);
    for (const region of blocks) {
      expect(region.x).toBeGreaterThanOrEqual(left - 0.01);
      expect(region.x + region.w).toBeLessThanOrEqual(right + 0.01);
    }
  });

  it("a letterhead page widens a right margin too, never narrows it", () => {
    expect(reserveLetterheadSpace({ margin: 10, marginRight: 12 })).toMatchObject({ margin: 30, marginRight: 30 });
    expect(reserveLetterheadSpace({ margin: 10, marginRight: 90 })).toMatchObject({ margin: 30, marginRight: 90 });
    expect("marginRight" in reserveLetterheadSpace({ margin: 10 })).toBe(false);
  });
});

describe("page break block and keep-together rows", () => {
  const withBreak = (minRemainingMm?: number) =>
    design((s) => {
      const block = newBlock("page_break");
      if (block.type === "page_break" && minRemainingMm !== undefined) block.minRemainingMm = minRemainingMm;
      s.rows.push({ id: "brk", visible: true, columns: [{ id: "brk-c", widthPct: 100, block }] });
      s.rows.push(textRow("after", 20));
    });

  it("a page break block starts a new page", async () => {
    expect(await pagesOf(withBreak())).toHaveLength(2);
    expect(await pagesOf(design((s) => s.rows.push(textRow("after", 20))))).toHaveLength(1);
  });

  it("maps to a page-break block, with the room threshold in points when it has one", () => {
    const plain = specOf(withBreak()).blocks.find((b) => b.type === "page-break");
    // It carries the ids of its design block and row (the layout report names it); nothing else.
    expect(plain).toEqual({ type: "page-break", sourceId: expect.any(String), rowId: "brk" });
    const conditional = specOf(withBreak(40)).blocks.find((b) => b.type === "page-break");
    expect(conditional).toMatchObject({ type: "page-break", minRemaining: 40 * MM });
  });

  it("a conditional break leaves the page when plenty of room is left and breaks when little is", async () => {
    // Only the header, the title and a table are above it, so far more than 20 mm is left: no new page.
    expect(await pagesOf(withBreak(20))).toHaveLength(1);
    // A threshold taller than any page's remaining room always breaks.
    expect(await pagesOf(withBreak(250))).toHaveLength(2);
  });

  it("a new page break block is in the palette and starts with no settings", async () => {
    const block = newBlock("page_break");
    expect(block).toMatchObject({ type: "page_break" });
    expect("minRemainingMm" in block).toBe(false);
  });

  const rowPages = async (schema: TemplateLayoutSchema, rowId: string) => {
    const { layout } = await renderPdfWithLayout(specOf(schema));
    return layout.regions.filter((r) => r.kind === "row" && r.id === rowId).map((r) => r.page);
  };
  const keepDesign = (keep: boolean) =>
    design((s) => {
      // The filler leaves room for a few lines of the next row but not all of it.
      s.rows.push(textRow("fill", 800));
      s.rows.push(textRow("kept", 160, keep ? { keepTogether: true } : {}));
    });

  it("without keepTogether the row splits between the pages", async () => {
    const pages = await rowPages(keepDesign(false), "kept");
    expect(pages.length).toBeGreaterThan(1);
  });

  it("keepTogether moves the whole row to the next page when it fits on one", async () => {
    expect(await rowPages(keepDesign(true), "kept")).toEqual([1]);
  });

  describe("a rich-text row (heading and paragraphs) near the foot of the page", () => {
    const paragraph = (tag: string) =>
      "<p>" + Array.from({ length: 8 * 16 }, (_, i) => `${tag}w${i}`).join(" ") + "</p>";
    const richDesign = (keep: boolean) =>
      design((s) => {
        s.rows.push(textRow("fill", 800));
        s.rows.push({
          id: "notes-row",
          visible: true,
          ...(keep ? { keepTogether: true } : {}),
          columns: [
            {
              id: "notes-c",
              widthPct: 100,
              block: {
                type: "rich_text_section",
                id: "notes-b",
                title: "Scope notes",
                contentHtml: [paragraph("a"), paragraph("b"), paragraph("c")].join(""),
              },
            },
          ],
        });
      });

    it("straddles the page boundary without the flag", async () => {
      const pages = await rowPages(richDesign(false), "notes-row");
      expect(pages).toEqual([0, 1]);
    });

    it("moves whole to the next page with the flag: one region, on page 2", async () => {
      expect(await rowPages(richDesign(true), "notes-row")).toEqual([1]);
    });
  });

  it("keepTogether leaves a row that fits where it is", async () => {
    const schema = design((s) => {
      s.rows.push(textRow("kept", 30, { keepTogether: true }));
    });
    expect(await rowPages(schema, "kept")).toEqual([0]);
  });

  it("tags every block of the row with the row id as its keep group, and only that row", () => {
    const blocks = specOf(keepDesign(true)).blocks;
    const kept = blocks.filter((b) => "keepGroup" in b);
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.every((b) => (b as { keepGroup: string }).keepGroup === "kept")).toBe(true);
    expect(specOf(keepDesign(false)).blocks.some((b) => "keepGroup" in b)).toBe(false);
  });
});

describe("page numbers", () => {
  const label = async (edit: (s: TemplateLayoutSchema) => void) => {
    const [first] = await pageOps(await renderPdfBytes(specOf(design(edit))));
    return texts(first!).find((t) => t.text.startsWith("Page "));
  };

  it("maps the two keys to the engine's position and format", () => {
    expect(pageNumbersSpec({})).toBeUndefined();
    expect(pageNumbersSpec({ pageNumbers: "footer_center" })).toEqual({ position: "center" });
    expect(pageNumbersSpec({ pageNumberFormat: "page_only" })).toEqual({ format: "page_only" });
    expect(pageNumbersSpec({ pageNumbers: "none", pageNumberFormat: "page_of" })).toEqual({
      position: "none",
      format: "page_of",
    });
  });

  it("standard page: left, centre and right", async () => {
    const left = await label((s) => (s.pageConfig.pageNumbers = "footer_left"));
    const centre = await label((s) => (s.pageConfig.pageNumbers = "footer_center"));
    const right = await label((s) => (s.pageConfig.pageNumbers = "footer_right"));
    expect(left!.x).toBeLessThan(centre!.x);
    expect(centre!.x).toBeLessThan(right!.x);
    expect(centre!.x + 20).toBeLessThan(A4.width / 2);
    expect(centre!.x + 80).toBeGreaterThan(A4.width / 2);
  });

  it("classic page: left, centre and right", async () => {
    const at = (pageNumbers: "footer_left" | "footer_center" | "footer_right") =>
      label((s) => {
        s.pageConfig.chrome = "classic";
        s.pageConfig.pageNumbers = pageNumbers;
      });
    const [left, centre, right] = [await at("footer_left"), await at("footer_center"), await at("footer_right")];
    expect(left!.x).toBeLessThan(centre!.x);
    expect(centre!.x).toBeLessThan(right!.x);
  });

  it("page only prints no total, on both pages", async () => {
    expect((await label((s) => (s.pageConfig.pageNumberFormat = "page_only")))!.text).toBe("Page 1");
    expect(
      (
        await label((s) => {
          s.pageConfig.chrome = "classic";
          s.pageConfig.pageNumberFormat = "page_only";
        })
      )!.text,
    ).toBe("Page 1");
    expect((await label(() => {}))!.text).toBe("Page 1 of 1");
  });

  it("none removes only the page label: the footer text stays", async () => {
    for (const chrome of [undefined, "classic"] as const) {
      const [first] = await pageOps(
        await renderPdfBytes(
          specOf(
            design((s) => {
              if (chrome) s.pageConfig.chrome = chrome;
              s.pageConfig.pageNumbers = "none";
              s.pageConfig.footerText = "Thank you";
            }),
          ),
        ),
      );
      expect(texts(first!).some((t) => t.text.startsWith("Page "))).toBe(false);
      expect(texts(first!).some((t) => t.text === "Thank you")).toBe(true);
    }
  });
});

describe("page fill and border", () => {
  it("maps the fill and the border (inset in points)", () => {
    const page = specOf(
      design((s) => {
        s.pageConfig.pageBackground = "#FFF8E7";
        s.pageConfig.pageBorder = { widthPt: 1.5, color: "#9E9E9E", insetMm: 8 };
      }),
    ).page!;
    expect(page.background).toBe("#FFF8E7");
    expect(page.border).toEqual({ width: 1.5, color: "#9E9E9E", inset: 8 * MM });
  });

  it("the fill is the first thing on every page and the border is a frame inset from the edge", async () => {
    const schema = design((s) => {
      s.pageConfig.pageBackground = "#FFF8E7";
      s.pageConfig.pageBorder = { widthPt: 1.5, color: "#9E9E9E", insetMm: 8 };
      s.rows.push(textRow("long", 2200));
    });
    const ops = await pageOps(await renderPdfBytes(specOf(schema)));
    expect(ops.length).toBeGreaterThan(1);
    for (const page of ops) {
      const [fill] = rects(page);
      expect(fill).toMatchObject({ fill: "#fff8e7", x: 0, y: 0 });
      const frame = rects(page).find((r) => r.stroke === "#9e9e9e")!;
      expect(frame.x).toBeCloseTo(8 * MM, 2);
      expect(frame.width).toBeCloseTo(A4.width - 16 * MM, 1);
      expect(frame.lineWidth).toBe(1.5);
    }
  });
});

describe("schema validation", () => {
  const parse = (edit: (pageConfig: Record<string, unknown>) => void) => {
    const schema = JSON.parse(JSON.stringify(design())) as { pageConfig: Record<string, unknown> };
    edit(schema.pageConfig);
    return templateLayoutSchemaValidator.safeParse(schema);
  };

  it("accepts every paper size, page number setting, fill and border", () => {
    for (const paperSize of ["a4", "a5", "a3", "letter", "legal"])
      expect(parse((p) => (p.paperSize = paperSize)).success).toBe(true);
    for (const pageNumbers of ["footer_left", "footer_center", "footer_right", "none"])
      expect(parse((p) => (p.pageNumbers = pageNumbers)).success).toBe(true);
    for (const pageNumberFormat of ["page_of", "page_only"])
      expect(parse((p) => (p.pageNumberFormat = pageNumberFormat)).success).toBe(true);
    expect(parse((p) => (p.pageBackground = "#FFF8E7")).success).toBe(true);
    expect(parse((p) => (p.pageBorder = { widthPt: 1, color: "#000000", insetMm: 10 })).success).toBe(true);
  });

  it("keeps the new keys on a round trip", () => {
    const result = parse((p) => {
      p.paperSize = "a5";
      p.pageNumbers = "none";
      p.pageBackground = "#FFF8E7";
    });
    expect(result.success && result.data.pageConfig).toMatchObject({
      paperSize: "a5",
      pageNumbers: "none",
      pageBackground: "#FFF8E7",
    });
  });

  it("refuses values outside the ranges", () => {
    expect(parse((p) => (p.paperSize = "b5")).success).toBe(false);
    expect(parse((p) => (p.pageNumbers = "top")).success).toBe(false);
    expect(parse((p) => (p.pageBackground = "red")).success).toBe(false);
    expect(parse((p) => (p.pageBorder = { widthPt: 0, color: "#000000", insetMm: 10 })).success).toBe(false);
    expect(parse((p) => (p.pageBorder = { widthPt: 1, color: "#000000", insetMm: 31 })).success).toBe(false);
    expect(parse((p) => (p.pageBorder = { widthPt: 1, color: "black", insetMm: 10 })).success).toBe(false);
  });

  it("accepts a page break block and a keep-together row, and refuses a negative or huge threshold", () => {
    const row = (block: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
      id: "r",
      visible: true,
      ...extra,
      columns: [{ id: "c", widthPct: 100, block }],
    });
    const parseRow = (block: Record<string, unknown>, extra?: Record<string, unknown>) => {
      const schema = JSON.parse(JSON.stringify(design()));
      schema.rows = [row(block, extra)];
      return templateLayoutSchemaValidator.safeParse(schema);
    };
    expect(parseRow({ type: "page_break", id: "b" }).success).toBe(true);
    expect(parseRow({ type: "page_break", id: "b", minRemainingMm: 40 }, { keepTogether: true }).success).toBe(true);
    expect(parseRow({ type: "page_break", id: "b", minRemainingMm: -1 }).success).toBe(false);
    expect(parseRow({ type: "page_break", id: "b", minRemainingMm: 251 }).success).toBe(false);
  });
});
