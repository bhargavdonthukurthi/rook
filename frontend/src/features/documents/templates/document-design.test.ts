/* eslint-disable local/feature-policy -- brand colours used as test data */
import { describe, expect, test } from "vitest";
import type { Organization } from "../../../api/contracts";
import {
  LAYOUT_SNAPSHOT_KEY,
  LAYOUT_SNAPSHOT_MAX_BYTES,
  LAYOUT_SNAPSHOT_WARN_BYTES,
  designState,
  layoutSnapshot,
  minimalLayout,
  readLayoutSnapshot,
  sameLayout,
  snapshotBytes,
  snapshotFit,
  sourceName,
} from "./document-design";
import {
  addTemplate,
  applyTemplateToDocument,
  createTemplate,
  designById,
  designSchema,
  emptyLibrary,
  updateTemplate,
  type TemplateLibrary,
} from "./template-model";
import { schemaBytes } from "./design-compact";

const org = { id: 21, name: "Alpha", brand_color: "0F3284", meta_json: {} } as unknown as Organization;

function library(): TemplateLibrary {
  const r = addTemplate(
    emptyLibrary(),
    createTemplate("Mine", "quote", "quotation", { id: "tpl" }),
  );
  if (!r.ok) throw new Error("add");
  return r.library;
}

const held = (schema: unknown) => schema as Record<string, unknown>;

describe("snapshot", () => {
  test("drops the sample rows, validates, and refuses what is over the cap", () => {
    const schema = designSchema("tax_invoice");
    const rows = schema.rows.map((row) => ({
      ...row,
      columns: row.columns.map((c) =>
        c.block.type === "dynamic_table"
          ? { ...c, block: { ...c.block, sampleRows: [{ sn: "1" }] } }
          : c,
      ),
    }));
    const withSamples = { ...schema, rows };
    expect(JSON.stringify(layoutSnapshot(withSamples))).not.toContain("sampleRows");
    expect(layoutSnapshot(null)).toBeNull();
    expect(layoutSnapshot({ ...schema, version: 3 } as never)).toBeNull();
    const huge = {
      ...schema,
      rows: [
        ...schema.rows,
        {
          id: "big",
          visible: true,
          columns: [
            {
              id: "c",
              widthPct: 100,
              block: {
                type: "rich_text_section" as const,
                id: "r",
                contentHtml: "x".repeat(LAYOUT_SNAPSHOT_MAX_BYTES),
              },
            },
          ],
        },
      ],
    };
    expect(layoutSnapshot(huge)).toBeNull();
    expect(minimalLayout(huge)).not.toBeNull();
  });

  test("every built-in design fits the cap", () => {
    for (const id of ["quotation", "tax_invoice", "ipc_payment_application", "subcontract_agreement"])
      expect(schemaBytes(layoutSnapshot(designSchema(id))!)).toBeLessThanOrEqual(LAYOUT_SNAPSHOT_MAX_BYTES);
  });

  test("a document reads its snapshot back, and a broken one as none", () => {
    const schema = designSchema("quotation");
    expect(readLayoutSnapshot({ [LAYOUT_SNAPSHOT_KEY]: layoutSnapshot(schema) })?.kind).toBe("quote");
    expect(readLayoutSnapshot({ [LAYOUT_SNAPSHOT_KEY]: { version: 9 } })).toBeNull();
    expect(readLayoutSnapshot({ [LAYOUT_SNAPSHOT_KEY]: [] })).toBeNull();
    expect(readLayoutSnapshot({ [LAYOUT_SNAPSHOT_KEY]: { ...schema, rows: [] } })).toBeNull();
    expect(readLayoutSnapshot(null)).toBeNull();
  });

  test("sameLayout ignores key order and sample rows", () => {
    const a = designSchema("quotation");
    const reverse = (v: unknown): unknown =>
      Array.isArray(v)
        ? v.map(reverse)
        : v && typeof v === "object"
          ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, reverse(x)]))
          : v;
    const reordered = reverse(a) as typeof a;
    expect(sameLayout(a, reordered)).toBe(true);
    expect(sameLayout(a, designSchema("proposal"))).toBe(false);
    expect(sameLayout(a, null)).toBe(false);
  });
});

describe("designState", () => {
  const input = (over: Partial<Parameters<typeof designState>[0]> = {}) => ({
    kind: "quote" as const,
    library: library(),
    snapshot: null as Record<string, unknown> | null,
    customization: null as Record<string, unknown> | null,
    templateRef: null as string | null,
    org,
    ...over,
  });

  test("a document with no canvas is the default state", () => {
    expect(designState(input())).toEqual({ kind: "default" });
    expect(designState(input({ snapshot: { version: 1 } }))).toEqual({ kind: "default" });
  });

  test("a snapshot equal to its template is that template", () => {
    const lib = library();
    const applied = applyTemplateToDocument(lib.items[0]!, "quote");
    const state = designState(
      input({
        library: lib,
        snapshot: held(layoutSnapshot(applied.layoutSchemaV2)),
        customization: held(applied.config),
        templateRef: "tpl",
      }),
    );
    expect(state.kind).toBe("template");
  });

  test("a snapshot equal to a built-in design is that design, also in the organization's colour", () => {
    const design = designById("proposal")!;
    const applied = applyTemplateToDocument(design, "quote");
    const plain = designState(
      input({ snapshot: held(layoutSnapshot(applied.layoutSchemaV2)), customization: held(applied.config) }),
    );
    expect(plain).toMatchObject({ kind: "design", design: { id: "proposal" } });
    const branded = designSchema(design);
    branded.brandConfig.accentColor = "#0F3284";
    const inBrand = designState(
      input({ snapshot: held(layoutSnapshot(branded)), customization: held(applied.config) }),
    );
    expect(inBrand.kind).toBe("design");
    branded.brandConfig.accentColor = "#00FF00";
    expect(
      designState(input({ snapshot: held(layoutSnapshot(branded)), customization: held(applied.config) })).kind,
    ).toBe("custom");
  });

  test("a template edited since the document took it reads as custom, with that template to name", () => {
    const lib = library();
    const applied = applyTemplateToDocument(lib.items[0]!, "quote");
    const edited = updateTemplate(lib, "tpl", { layoutSchemaV2: designSchema("proposal") });
    if (!edited.ok) throw new Error("update");
    const state = designState(
      input({
        library: edited.library,
        snapshot: held(layoutSnapshot(applied.layoutSchemaV2)),
        templateRef: "tpl",
      }),
    );
    expect(state).toMatchObject({ kind: "custom", source: { type: "template" } });
    if (state.kind === "custom" && state.source) expect(sourceName(state.source)).toBe("Mine");
  });

  test("a deleted template or an unknown canvas is custom with nothing to name", () => {
    const applied = applyTemplateToDocument(designById("quotation")!, "quote");
    const state = designState(
      input({
        library: emptyLibrary(),
        snapshot: held(layoutSnapshot(applied.layoutSchemaV2)),
        templateRef: "gone",
      }),
    );
    expect(state).toEqual({ kind: "custom", source: null });
    expect(
      designState(input({ snapshot: held(layoutSnapshot(designSchema("noc_letter"))) })),
    ).toEqual({ kind: "custom", source: null });
  });
});

describe("snapshot size", () => {
  /** A quote design with one more text block of about `chars` characters. */
  function withText(chars: number) {
    const schema = designSchema("quotation");
    schema.rows.push({
      id: "row_big",
      visible: true,
      columns: [
        {
          id: "col_big",
          widthPct: 100,
          block: { type: "rich_text_section", id: "rich_text_big", contentHtml: `<p>${"x".repeat(chars)}</p>` },
        },
      ],
    });
    return schema;
  }

  test("is the size of the stored snapshot, sample rows left out", () => {
    const schema = designSchema("quotation");
    expect(snapshotBytes(schema)).toBe(schemaBytes(layoutSnapshot(schema)!));
    expect(snapshotBytes(null)).toBe(0);
    expect(snapshotBytes(undefined)).toBe(0);
  });

  test("ok below the warning, warn up to the cap, over beyond it, matching what layoutSnapshot keeps", () => {
    expect(LAYOUT_SNAPSHOT_WARN_BYTES).toBeLessThan(LAYOUT_SNAPSHOT_MAX_BYTES);
    expect(snapshotFit(snapshotBytes(designSchema("quotation")))).toBe("ok");
    const base = snapshotBytes(designSchema("quotation"));
    const warn = withText(LAYOUT_SNAPSHOT_WARN_BYTES - base + 300);
    expect(snapshotFit(snapshotBytes(warn))).toBe("warn");
    expect(layoutSnapshot(warn)).not.toBeNull();
    const over = withText(LAYOUT_SNAPSHOT_MAX_BYTES - base + 300);
    expect(snapshotFit(snapshotBytes(over))).toBe("over");
    expect(layoutSnapshot(over)).toBeNull();
    // The boundaries themselves.
    expect(snapshotFit(LAYOUT_SNAPSHOT_WARN_BYTES)).toBe("ok");
    expect(snapshotFit(LAYOUT_SNAPSHOT_WARN_BYTES + 1)).toBe("warn");
    expect(snapshotFit(LAYOUT_SNAPSHOT_MAX_BYTES)).toBe("warn");
    expect(snapshotFit(LAYOUT_SNAPSHOT_MAX_BYTES + 1)).toBe("over");
  });
});
