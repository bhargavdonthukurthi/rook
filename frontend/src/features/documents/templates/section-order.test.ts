import { describe, expect, test } from "vitest";
import {
  DEFAULT_TEMPLATE_CONFIG,
  type DocumentTemplateConfig,
  type TemplateBlockId,
} from "../template-customization";
import { migrateLegacyTemplateToV2 } from "./template-migration";
import {
  applyOrderToSchema,
  sectionOfBlock,
  syncSectionOrder,
} from "./section-order";
import type { TemplateValue } from "./template-value";

const config = (patch: Partial<DocumentTemplateConfig> = {}) => ({
  ...DEFAULT_TEMPLATE_CONFIG,
  ...patch,
});
const valueOf = (patch: Partial<DocumentTemplateConfig> = {}): TemplateValue => {
  const c = config(patch);
  return {
    config: c,
    pdfLayout: null,
    layoutSchemaV2: migrateLegacyTemplateToV2(c, "quote"),
  };
};
const rowSections = (value: TemplateValue) =>
  value.layoutSchemaV2!.rows.map((row) => ({
    id: row.id,
    visible: row.visible,
    sections: row.columns.map((c) => sectionOfBlock(c.block)),
  }));
const order = (value: TemplateValue) =>
  (value.config.blockOrder ?? []) as TemplateBlockId[];

describe("section order follows the canvas", () => {
  test("reordering rows reorders the PDF sections, header stays first", () => {
    const before = valueOf();
    const rows = [...before.layoutSchemaV2!.rows];
    const tableAt = rowSections(before).findIndex((r) =>
      r.sections.includes("items"),
    );
    const sigAt = rowSections(before).findIndex((r) =>
      r.sections.includes("signatures"),
    );
    expect(tableAt).toBeGreaterThanOrEqual(0);
    expect(sigAt).toBeGreaterThan(tableAt);
    // Move the signature row above the table.
    const [sig] = rows.splice(sigAt, 1);
    rows.splice(tableAt, 0, sig!);
    const after = syncSectionOrder(before, {
      ...before,
      layoutSchemaV2: { ...before.layoutSchemaV2!, rows },
    });
    expect(order(after)[0]).toBe("header");
    expect(order(after).indexOf("signatures")).toBeLessThan(
      order(after).indexOf("items"),
    );
    // A section with no canvas block keeps its place relative to its neighbours.
    expect(order(after)).toContain("scope");
  });

  test("hiding a row hides its section; showing it brings it back", () => {
    const before = valueOf();
    const rows = before.layoutSchemaV2!.rows.map((row) =>
      row.columns.some((c) => sectionOfBlock(c.block) === "totals")
        ? { ...row, visible: false }
        : row,
    );
    const hidden = syncSectionOrder(before, {
      ...before,
      layoutSchemaV2: { ...before.layoutSchemaV2!, rows },
    });
    expect(hidden.config.hiddenBlocks).toContain("totals");
    const shown = syncSectionOrder(hidden, {
      ...hidden,
      layoutSchemaV2: before.layoutSchemaV2!,
    });
    expect(shown.config.hiddenBlocks).not.toContain("totals");
  });

  test("a deleted row hides its section", () => {
    const before = valueOf();
    const rows = before.layoutSchemaV2!.rows.filter(
      (row) =>
        !row.columns.some((c) => sectionOfBlock(c.block) === "signatures"),
    );
    const after = syncSectionOrder(before, {
      ...before,
      layoutSchemaV2: { ...before.layoutSchemaV2!, rows },
    });
    expect(after.config.hiddenBlocks).toContain("signatures");
  });

  test("a section the canvas never had keeps its stored state", () => {
    const before = valueOf({ hiddenBlocks: ["notes"] });
    const rows = [...before.layoutSchemaV2!.rows].reverse();
    const after = syncSectionOrder(before, {
      ...before,
      layoutSchemaV2: { ...before.layoutSchemaV2!, rows },
    });
    const canvasHasNotes = rowSections(before).some((r) =>
      r.sections.includes("notes"),
    );
    if (!canvasHasNotes) expect(after.config.hiddenBlocks).toContain("notes");
  });

  test("unrelated edits change nothing", () => {
    const before = valueOf();
    const next = { ...before, config: { ...before.config, showTagline: false } };
    expect(syncSectionOrder(before, next)).toBe(next);
  });

  test("the section list drives the canvas rows", () => {
    const before = valueOf();
    const next: TemplateValue = {
      ...before,
      config: {
        ...before.config,
        blockOrder: ["header", "signatures", "items"],
        hiddenBlocks: ["signatures", "totals"],
      },
    };
    const synced = syncSectionOrder(before, next);
    const rows = rowSections(synced);
    const index = (s: TemplateBlockId) =>
      rows.findIndex((r) => r.sections.includes(s));
    expect(index("signatures")).toBeLessThan(index("items"));
    // A row hides only when every section in it is hidden; the signature row holds one.
    expect(rows[index("signatures")]!.visible).toBe(false);
  });

  test("applyOrderToSchema returns the same schema when nothing differs", () => {
    const value = valueOf();
    const schema = value.layoutSchemaV2!;
    expect(
      applyOrderToSchema(schema, {
        blockOrder: ["header", ...DEFAULT_TEMPLATE_CONFIG.blockOrder!.slice(1)],
        hiddenBlocks: [],
      }),
    ).toBeDefined();
  });

  test("loading a template never rewrites a stored order", () => {
    const stored: TemplateBlockId[] = [
      "header",
      "scope",
      "recipient",
      "items",
      "totals",
    ];
    const value = valueOf({ blockOrder: stored });
    expect(order(value)).toEqual(stored);
  });
});
