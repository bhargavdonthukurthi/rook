import { describe, expect, it } from "vitest";
import { classifyEdit } from "./edit-class";

interface Block {
  type: string;
  id: string;
  title?: string;
  terms?: string[];
}
const design = () => ({
  pageConfig: { size: "A4", orientation: "portrait" },
  brandConfig: { accentColor: "accent-base" },
  rows: [
    {
      id: "r1",
      visible: true,
      columns: [{ id: "c1", widthPct: 100, block: { type: "document_title", id: "b1", title: "Invoice" } as Block }],
    },
    {
      id: "r2",
      visible: true,
      columns: [
        {
          id: "c2",
          widthPct: 100,
          block: { type: "payment_terms", id: "b2", terms: ["Net 30", "Late fee 2%"] } as Block,
        },
      ],
    },
  ],
});

describe("how urgently an edit is wanted", () => {
  it("treats a first value, and no change at all, as now", () => {
    const value = design();
    expect(classifyEdit(undefined, value)).toBe("now");
    expect(classifyEdit(value, value)).toBe("now");
  });

  it("treats a change to typed text as typing", () => {
    const before = design();
    const after = design();
    after.rows[0]!.columns[0]!.block.title = "Invoic";
    expect(classifyEdit([null, before], [null, after])).toBe("typing");
  });

  it("treats a change to one of a list of typed strings as typing", () => {
    const before = design();
    const after = design();
    after.rows[1]!.columns[0]!.block.terms![1] = "Late fee 3%";
    expect(classifyEdit(before, after)).toBe("typing");
  });

  it("treats a select, a colour, a number or a switch as now", () => {
    const colour = design();
    colour.brandConfig.accentColor = "accent-red";
    expect(classifyEdit(design(), colour)).toBe("now");
    const choice = design();
    choice.pageConfig.size = "Letter";
    expect(classifyEdit(design(), choice)).toBe("now");
    const width = design();
    width.rows[0]!.columns[0]!.widthPct = 60;
    expect(classifyEdit(design(), width)).toBe("now");
    const hidden = design();
    hidden.rows[0]!.visible = false;
    expect(classifyEdit(design(), hidden)).toBe("now");
  });

  it("treats a page layout choice change as now", () => {
    expect(classifyEdit(["modern", design()], ["letterhead", design()])).toBe("now");
  });

  it("treats a row or a block added, deleted or moved as now, even when text changed with it", () => {
    const deleted = design();
    deleted.rows.pop();
    expect(classifyEdit(design(), deleted)).toBe("now");
    const moved = design();
    moved.rows.reverse();
    expect(classifyEdit(design(), moved)).toBe("now");
    const added = design();
    added.rows[1]!.columns[0]!.block.terms!.push("More");
    expect(classifyEdit(design(), added)).toBe("now");
    const both = design();
    both.rows[0]!.columns[0]!.block.title = "Changed";
    both.brandConfig.accentColor = "accent-black";
    expect(classifyEdit(design(), both)).toBe("now");
  });
});
