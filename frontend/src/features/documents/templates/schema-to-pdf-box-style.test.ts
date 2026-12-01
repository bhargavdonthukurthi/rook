// @vitest-environment node
/* eslint-disable local/feature-policy -- a document design carries user-chosen box colours (#RRGGBB) as data */
import { describe, expect, it } from "vitest";
import type { PdfBlock, PdfCellBlock, PdfFrame } from "../../../document-engine/types";
import { renderPdfWithLayout } from "../../../document-engine/renderer";
import { pageOps, rects, texts } from "../../../document-engine/content-ops.test-util";
import { newDocument } from "../model";
import { getTemplateConfig } from "../template-customization";
import { newBlock } from "./layout-ops";
import { schemaToPdfBlocks } from "./schema-to-pdf";
import { withoutSource } from "./source-ids.test-util";
import {
  createDefaultTemplateSchema,
  type BoxStyle,
  type LayoutGridRow,
  type TemplateBlock,
  type TemplateLayoutSchema,
} from "./types/template-schema";
import { buildVariableContext } from "./variables";

/** Per-block box controls: the design's `boxStyle` becomes an engine `frame` around the block's blocks, and only then. */
const org = { id: 21, name: "Alpha Contracting", currency: "AED", address: "Business Bay, Dubai", meta_json: {} };

function draft() {
  const d = newDocument(org, "invoice", "2026-10-10");
  d.reference = "DOC-1";
  d.clientName = "Client Co";
  d.items = [{ description: "Cable tray", quantity: 10, unitPrice: 100, type: "standard" }];
  d.paymentTerms = "";
  return d;
}
const row = (id: string, widths: number[], ...blocks: TemplateBlock[]): LayoutGridRow => ({
  id,
  visible: true,
  columns: blocks.map((block, i) => ({ id: `c_${id}_${i}`, widthPct: widths[i] ?? 100, block })),
});
const schemaOf = (rows: LayoutGridRow[]): TemplateLayoutSchema => ({
  ...createDefaultTemplateSchema("quote"),
  rows,
});
const run = (schema: TemplateLayoutSchema) => {
  const d = draft();
  return schemaToPdfBlocks({
    schema,
    draft: d,
    org,
    tmpl: getTemplateConfig(d.metaJson, null, "invoice"),
    ctx: buildVariableContext(org, d),
  });
};
const textBlock = (extra: object = {}): TemplateBlock =>
  ({ type: "text", id: "t", text: "Hello there", ...extra }) as TemplateBlock;
const blocksOf = (block: TemplateBlock) => run(schemaOf([row("r", [100], block)])).blocks;

const box: BoxStyle = {
  paddingMm: 4,
  borderWidthPt: 1,
  borderColor: "#112233",
  borderStyle: "dashed",
  borderSides: ["top", "bottom"],
  backgroundColor: "#EEF2FF",
  marginBeforeMm: 2,
  marginAfterMm: 3,
};

describe("a block without a box", () => {
  it("prints exactly what it printed before, whether boxStyle is absent, empty or undefined", () => {
    const plain = blocksOf(textBlock());
    expect(plain).toEqual([{ type: "text", text: "Hello there", sourceId: "t", rowId: "r" }]);
    expect(blocksOf(textBlock({ boxStyle: {} }))).toEqual(plain);
    expect(blocksOf(textBlock({ boxStyle: undefined }))).toEqual(plain);
  });
});

describe("a block with a box", () => {
  it("wraps what the block printed in one frame that carries the block's ids", () => {
    const out = blocksOf(textBlock({ boxStyle: box }));
    expect(out).toEqual([
      {
        type: "frame",
        style: box,
        sourceId: "t",
        rowId: "r",
        blocks: [{ type: "text", text: "Hello there", sourceId: "t", rowId: "r" }],
      },
    ]);
  });

  it("copies only the keys that are set, and the padding of each side", () => {
    const out = blocksOf(
      textBlock({ boxStyle: { paddingMm: { top: 1, right: 2, bottom: 3, left: 4 }, backgroundColor: "#FFFFFF" } }),
    ) as PdfFrame[];
    expect(out[0]!.style).toEqual({
      paddingMm: { top: 1, right: 2, bottom: 3, left: 4 },
      backgroundColor: "#FFFFFF",
    });
  });

  it("combines with the text style: the text style is on the text inside the frame", () => {
    const out = blocksOf(
      textBlock({ boxStyle: { backgroundColor: "#EEF2FF" }, textStyle: { fontSize: 14, uppercase: true } }),
    ) as PdfFrame[];
    expect(out).toHaveLength(1);
    expect(out[0]!.blocks).toEqual([
      { type: "text", text: "HELLO THERE", style: { fontSize: 14 }, sourceId: "t", rowId: "r" },
    ]);
  });

  it("wraps every block a design block makes (a section's heading and body) in the same frame", () => {
    const out = blocksOf({
      type: "rich_text_section",
      id: "n",
      title: "Notes:",
      contentHtml: "<p>Pay soon</p>",
      boxStyle: { paddingMm: 2 },
    } as TemplateBlock) as PdfFrame[];
    expect(out).toHaveLength(1);
    expect(out[0]!.blocks.map((b) => b.type)).toEqual(["text", "rich"]);
  });

  it("a table in a box is a frame around the table", () => {
    const out = blocksOf({
      ...newBlock("custom_table"),
      id: "ct",
      boxStyle: { borderWidthPt: 1 },
    } as TemplateBlock) as PdfFrame[];
    expect(out).toHaveLength(1);
    expect(out[0]!.type).toBe("frame");
    expect(out[0]!.blocks.some((b) => b.type === "table")).toBe(true);
  });

  it("a divider, a spacer and the company header draw no box", () => {
    for (const type of ["divider", "spacer", "company_header"] as const) {
      const block = { ...newBlock(type), id: "x", boxStyle: box } as TemplateBlock;
      const out = run(schemaOf([row("r", [100], block, textBlock())])).blocks;
      expect(out.some((b) => b.type === "frame"), type).toBe(false);
    }
  });

  it("a row kept together keeps its frame as the kept block", () => {
    const schema = schemaOf([{ ...row("r", [100], textBlock({ boxStyle: box })), keepTogether: true }]);
    const out = run(schema).blocks;
    expect(out[0]).toMatchObject({ type: "frame", keepGroup: "r" });
  });

  it("a block beside another in a row becomes a framed cell of the side-by-side row", () => {
    const schema = schemaOf([
      row("r", [50, 50], textBlock({ id: "a", boxStyle: box }), textBlock({ id: "b", text: "Right" })),
    ]);
    const out = run(schema).blocks;
    expect(out).toHaveLength(1);
    const columns = out[0] as Extract<PdfBlock, { type: "columns" }>;
    expect(columns.type).toBe("columns");
    const [left, right] = columns.cells as { blocks: PdfCellBlock[] }[];
    expect(left!.blocks).toHaveLength(1);
    expect(left!.blocks[0]).toMatchObject({ type: "frame", sourceId: "a" });
    expect(right!.blocks[0]).toMatchObject({ type: "text", text: "Right" });
  });
});

describe("what the PDF draws for a boxed block", () => {
  const specOf = (blocks: PdfBlock[]) => ({
    orgId: 21,
    title: "DOC",
    reference: "DOC-1",
    branding: { orgId: 21, name: "Alpha Contracting" },
    blocks,
  });

  it("fills the block's whole box and reports it as the block's region", async () => {
    const schema = schemaOf([
      row("r1", [100], textBlock({ id: "a", text: "Above" })),
      row("r2", [100], textBlock({ id: "b", boxStyle: { backgroundColor: "#EEF2FF", paddingMm: 5 } })),
    ]);
    const { bytes, layout } = await renderPdfWithLayout(specOf(run(schema).blocks));
    const [first] = await pageOps(bytes);
    const fill = rects(first!).find((r) => r.fill === "#eef2ff")!;
    expect(fill).toBeDefined();
    const region = layout.regions.find((r) => r.kind === "block" && r.id === "b")!;
    expect(region.w).toBeCloseTo(fill.width, 1);
    expect(region.h).toBeCloseTo(fill.height, 1);
    // Padding is inside the region: the text starts below the box's top edge by the padding.
    const hello = texts(first!).find((t) => t.text === "Hello there")!;
    expect(hello.y + hello.size).toBeLessThan(fill.y + fill.height);
    expect(texts(first!).find((t) => t.text === "Above")).toBeDefined();
  });

  it("a design with no box at all lays out exactly as a design whose boxes are all empty", async () => {
    const plain = schemaOf([row("r", [100], textBlock())]);
    const empty = schemaOf([row("r", [100], textBlock({ boxStyle: {} }))]);
    const a = await renderPdfWithLayout(specOf(run(plain).blocks));
    const b = await renderPdfWithLayout(specOf(run(empty).blocks));
    expect(Buffer.from(b.bytes).equals(Buffer.from(a.bytes))).toBe(true);
    expect(withoutSource(run(plain).blocks)).toEqual(withoutSource(run(empty).blocks));
  });
});
