/* eslint-disable local/feature-policy -- a document design carries user-chosen box colours (#RRGGBB) as data */
import { describe, expect, it } from "vitest";
import { BOX_STYLE_LIMITS as ENGINE_LIMITS } from "../../../../document-engine/box-style-limits";
import { newBlock } from "../layout-ops";
import {
  BOX_STYLE_LIMITS,
  boxStyleSchema,
  templateBlockSchema,
  type TemplateBlock,
} from "./template-schema";

/** `boxStyle`: its keys and ranges (shared with the PDF engine), and which blocks keep it through validation. */
const KINDS = [
  "company_header",
  "document_title",
  "party_card",
  "key_value_grid",
  "rich_text_section",
  "dynamic_table",
  "custom_table",
  "waterfall_totals",
  "signature_matrix",
  "bank_details",
  "payment_terms",
  "text",
  "image",
  "divider",
  "spacer",
] as const;

const valid = (box: unknown) => boxStyleSchema.safeParse(box).success;

describe("boxStyle ranges", () => {
  it("shares the engine's limits", () => {
    expect(BOX_STYLE_LIMITS).toBe(ENGINE_LIMITS);
    expect(BOX_STYLE_LIMITS).toEqual({
      paddingMm: { min: 0, max: 30 },
      borderWidthPt: { min: 0, max: 6 },
      marginBeforeMm: { min: 0, max: 30 },
      marginAfterMm: { min: 0, max: 30 },
    });
  });

  it("accepts the edges of every range and nothing outside", () => {
    expect(valid({})).toBe(true);
    expect(valid({ paddingMm: 0 })).toBe(true);
    expect(valid({ paddingMm: 30 })).toBe(true);
    expect(valid({ paddingMm: -0.1 })).toBe(false);
    expect(valid({ paddingMm: 30.1 })).toBe(false);
    expect(valid({ borderWidthPt: 0 })).toBe(true);
    expect(valid({ borderWidthPt: 6 })).toBe(true);
    expect(valid({ borderWidthPt: 6.1 })).toBe(false);
    expect(valid({ borderWidthPt: -1 })).toBe(false);
    expect(valid({ marginBeforeMm: 30 })).toBe(true);
    expect(valid({ marginBeforeMm: 31 })).toBe(false);
    expect(valid({ marginAfterMm: 0 })).toBe(true);
    expect(valid({ marginAfterMm: -1 })).toBe(false);
  });

  it("padding is one number or all four sides, each in range", () => {
    expect(valid({ paddingMm: { top: 1, right: 2, bottom: 3, left: 4 } })).toBe(true);
    expect(valid({ paddingMm: { top: 1, right: 2, bottom: 3 } })).toBe(false);
    expect(valid({ paddingMm: { top: 1, right: 2, bottom: 3, left: 31 } })).toBe(false);
    expect(valid({ paddingMm: "4" })).toBe(false);
  });

  it("colours are #RRGGBB only", () => {
    expect(valid({ borderColor: "#00ff7F", backgroundColor: "#FFFFFF" })).toBe(true);
    for (const bad of ["red", "#FFF", "#GGGGGG", "FFFFFF", "#FFFFFFFF"]) {
      expect(valid({ borderColor: bad }), bad).toBe(false);
      expect(valid({ backgroundColor: bad }), bad).toBe(false);
    }
  });

  it("border style is solid or dashed, sides are the four sides", () => {
    expect(valid({ borderStyle: "solid" })).toBe(true);
    expect(valid({ borderStyle: "dashed" })).toBe(true);
    expect(valid({ borderStyle: "dotted" })).toBe(false);
    expect(valid({ borderSides: ["top", "left"] })).toBe(true);
    expect(valid({ borderSides: [] })).toBe(true);
    expect(valid({ borderSides: ["middle"] })).toBe(false);
    expect(valid({ borderSides: ["top", "right", "bottom", "left", "top"] })).toBe(false);
  });

  it("drops keys it does not know", () => {
    expect(boxStyleSchema.parse({ paddingMm: 3, radiusPt: 4 })).toEqual({ paddingMm: 3 });
  });
});

describe("boxStyle on the blocks", () => {
  const box = { paddingMm: 3, borderWidthPt: 1, backgroundColor: "#EEF2FF" };

  it.each(KINDS)("a %s block keeps its boxStyle through validation", (type) => {
    const parsed = templateBlockSchema.parse({ ...newBlock(type), id: "x", boxStyle: box }) as TemplateBlock;
    expect((parsed as { boxStyle?: unknown }).boxStyle).toEqual(box);
  });

  it.each(KINDS)("a %s block without one has no boxStyle key", (type) => {
    const parsed = templateBlockSchema.parse({ ...newBlock(type), id: "x" });
    expect(parsed).not.toHaveProperty("boxStyle");
  });

  it.each(KINDS)("a %s block with an out-of-range boxStyle is refused", (type) => {
    const result = templateBlockSchema.safeParse({
      ...newBlock(type),
      id: "x",
      boxStyle: { paddingMm: 99 },
    });
    expect(result.success).toBe(false);
  });

  it("a page break takes no box (nothing to draw): the key is dropped", () => {
    const parsed = templateBlockSchema.parse({ ...newBlock("page_break"), id: "x", boxStyle: box });
    expect(parsed).not.toHaveProperty("boxStyle");
  });
});
