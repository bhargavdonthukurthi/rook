/* eslint-disable local/feature-policy -- a document design carries user-chosen box colours (#RRGGBB) as data */
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AtomicBlockRenderer, type BlockRenderContext } from "./atomic-blocks";
import { newBlock } from "../layout-ops";
import { createDefaultTemplateSchema, type TemplateBlock } from "../types/template-schema";

/**
 * The classic canvas does not draw a block's `boxStyle` (the Page view is the editor that shows the real PDF), but a
 * block that carries one must render exactly as the same block without it.
 */
const context: BlockRenderContext = {
  brand: createDefaultTemplateSchema("quote").brandConfig,
  organization: { name: "Acme Ltd" } as BlockRenderContext["organization"],
};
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

describe("a block with a boxStyle on the classic canvas", () => {
  it.each(KINDS)("%s renders the same with and without one", (type) => {
    const plain = { ...newBlock(type), id: "x" } as TemplateBlock;
    const boxed = {
      ...plain,
      boxStyle: {
        paddingMm: { top: 1, right: 2, bottom: 3, left: 4 },
        borderWidthPt: 2,
        borderColor: "#112233",
        borderStyle: "dashed",
        borderSides: ["top"],
        backgroundColor: "#EEF2FF",
        marginBeforeMm: 5,
        marginAfterMm: 6,
      },
    } as TemplateBlock;
    const a = render(<AtomicBlockRenderer block={plain} context={context} />);
    const before = a.container.innerHTML;
    a.unmount();
    const b = render(<AtomicBlockRenderer block={boxed} context={context} />);
    expect(b.container.innerHTML).toBe(before);
  });
});
