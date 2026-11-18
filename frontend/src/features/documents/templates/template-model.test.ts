/* eslint-disable local/feature-policy -- document brand swatch hex values used as test data (design-standard §7) */
import { describe, expect, test } from "vitest";
import {
  LIBRARY_KEY,
  MAX_TEMPLATES,
  META_BUDGET_BYTES,
  META_CAP_BYTES,
  DESIGNS,
  addTemplate,
  applyTemplateToDocument,
  blankDesignForKind,
  createTemplate,
  defaultDesignForKind,
  deleteTemplate,
  designById,
  designSchema,
  designsForKind,
  duplicateTemplate,
  emptyLibrary,
  libraryBytes,
  readLibrary,
  renameTemplate,
  resolveInitialTemplate,
  resolveTemplateConfig,
  setDefault,
  updateTemplate,
  usageHint,
  writeLibrary,
  type TemplateKind,
  type TemplateLibrary,
} from "./template-model";
import { layoutSnapshot } from "./document-design";
import { templateLayoutSchemaValidator } from "./types/template-schema";

const KINDS: TemplateKind[] = ["quote", "invoice", "letter"];

function must(result: ReturnType<typeof addTemplate>): TemplateLibrary {
  if (!result.ok) throw new Error(`expected ok, got ${result.error}`);
  return result.library;
}
function build(...names: string[]): TemplateLibrary {
  let lib = emptyLibrary();
  names.forEach((name, i) => {
    lib = must(
      addTemplate(
        lib,
        createTemplate(name, "quote", "quotation", {
          id: `id-${i}`,
          now: "2026-01-01T00:00:00.000Z",
        }),
        {},
      ),
    );
  });
  return lib;
}

describe("readLibrary", () => {
  test.each([
    ["no meta", undefined],
    ["a string", "x"],
    ["no key", {}],
    ["a wrong version", { [LIBRARY_KEY]: { v: 2, items: [] } }],
    ["items that are not a list", { [LIBRARY_KEY]: { v: 1, items: {} } }],
    ["an array instead of an object", { [LIBRARY_KEY]: [] }],
  ])("%s reads as an empty library", (_label, meta) => {
    expect(readLibrary(meta)).toEqual(emptyLibrary());
  });

  test("skips broken items and keeps good ones", () => {
    const good = writeLibrary({}, build("Good"))[LIBRARY_KEY] as { items: unknown[] };
    const lib = readLibrary({
      [LIBRARY_KEY]: {
        v: 1,
        defaultByKind: {},
        items: [
          good.items[0],
          null,
          "x",
          { id: "", name: "n", kind: "quote", layoutSchemaV2: {} },
          { id: "a", name: " ", kind: "quote" },
          { id: "b", name: "n", kind: "memo", basePreset: "classic_corporate" },
          { id: "c", name: "no design at all", kind: "quote" },
          good.items[0],
        ],
      },
    });
    expect(lib.items.map((i) => i.name)).toEqual(["Good"]);
  });

  test("a default of the other kind or pointing at nothing is dropped", () => {
    const written = writeLibrary({}, build("A", "B"))[LIBRARY_KEY] as Record<string, unknown>;
    const lib = readLibrary({
      [LIBRARY_KEY]: { ...written, defaultByKind: { quote: "id-1", invoice: "id-0", letter: "nope" } },
    });
    expect(lib.defaultByKind).toEqual({ quote: "id-1" });
  });

  test("a stored library round-trips through write and read, designs included", () => {
    let lib = build("A");
    lib = must(
      addTemplate(lib, createTemplate("Inv", "invoice", "tax_invoice", { id: "inv" }), {}),
    );
    const after = setDefault(lib, "invoice", "inv");
    if (!after.ok) throw new Error("setDefault");
    const again = readLibrary(writeLibrary({}, after.library));
    expect(again.defaultByKind).toEqual({ invoice: "inv" });
    expect(again.items.map((i) => [i.id, i.name, i.kind])).toEqual([
      ["id-0", "A", "quote"],
      ["inv", "Inv", "invoice"],
    ]);
    expect(again.items[1]!.layoutSchemaV2).toEqual(
      templateLayoutSchemaValidator.parse(designSchema("tax_invoice")),
    );
  });
});

describe("writeLibrary", () => {
  test("keeps every other meta_json key and does not mutate its input", () => {
    const meta = { brand: { a: 1 }, other: [1, 2] };
    const copy = structuredClone(meta);
    const next = writeLibrary(meta, build("A"));
    expect(next.brand).toEqual({ a: 1 });
    expect(next.other).toEqual([1, 2]);
    expect(meta).toEqual(copy);
    expect(LIBRARY_KEY in meta).toBe(false);
  });

  test("tolerates a non-object meta and stores only the canvas fields", () => {
    const out = writeLibrary("junk", build("A"))[LIBRARY_KEY] as { items: Record<string, unknown>[] };
    expect(Object.keys(out.items[0]!).sort()).toEqual(["id", "kind", "layoutSchemaV2", "name", "updatedAt"]);
  });

  test("leaves out the sample rows of tables, which only fill the editor canvas", () => {
    const item = createTemplate("S", "quote", "quotation", { id: "s" });
    const rows = item.layoutSchemaV2.rows.map((row) => ({
      ...row,
      columns: row.columns.map((c) =>
        c.block.type === "dynamic_table"
          ? { ...c, block: { ...c.block, sampleRows: [{ sn: "1", description: "x" }] } }
          : c,
      ),
    }));
    const lib = { ...emptyLibrary(), items: [{ ...item, layoutSchemaV2: { ...item.layoutSchemaV2, rows } }] };
    expect(JSON.stringify(writeLibrary({}, lib))).not.toContain("sampleRows");
  });
});

describe("designs", () => {
  test("every document type has a blank design and a default design", () => {
    for (const kind of KINDS) {
      expect(blankDesignForKind(kind).blank).toBe(true);
      expect(defaultDesignForKind(kind).kind).toBe(kind);
      expect(designsForKind(kind).every((d) => d.kind === kind)).toBe(true);
    }
    expect(DESIGNS.every((d) => d.readOnly && d.pdfLayout === null)).toBe(true);
  });

  test("a design gives a fresh canvas every time", () => {
    const a = designSchema("quotation");
    a.brandConfig.accentColor = "#000000";
    expect(designSchema("quotation").brandConfig.accentColor).not.toBe("#000000");
  });

  test("createTemplate of an unknown design, or one of another type, uses the default of its kind", () => {
    const unknown = createTemplate("A", "invoice", "gone", { id: "a" });
    expect(unknown.layoutSchemaV2).toEqual(designSchema(defaultDesignForKind("invoice")));
    const other = createTemplate("B", "invoice", "quotation", { id: "b" });
    expect(other.layoutSchemaV2.kind).toBe("tax_invoice");
    const own = createTemplate("C", "quote", "quotation", {
      id: "c",
      layoutSchemaV2: designSchema("proposal"),
    });
    expect(own.layoutSchemaV2).toEqual(designSchema("proposal"));
  });
});

describe("resolveTemplateConfig", () => {
  test("derives the flat settings from the canvas and never stores them", () => {
    const item = createTemplate("A", "quote", "boq_quote", { id: "a" });
    const config = resolveTemplateConfig(item);
    expect(config.accentColor.toLowerCase()).toBe(item.layoutSchemaV2.brandConfig.accentColor.toLowerCase());
    expect(config.tableDensity).toBe("compact");
    expect(config.showStampBox).toBe(true);
    expect(config.showRetention).toBe(true);
    expect(JSON.stringify(writeLibrary({}, { ...emptyLibrary(), items: [item] }))).not.toContain("tableDensity");
  });
});

describe("library operations", () => {
  test("deleting a template clears the default that pointed at it", () => {
    const lib = build("A", "B");
    const withDefault = setDefault(lib, "quote", "id-1");
    if (!withDefault.ok) throw new Error("setDefault");
    const next = deleteTemplate(withDefault.library, "id-1");
    expect(next.items.map((i) => i.id)).toEqual(["id-0"]);
    expect(next.defaultByKind.quote).toBeUndefined();
  });

  test("setDefault checks existence and kind, and null clears", () => {
    const lib = build("A");
    expect(setDefault(lib, "quote", "nope")).toMatchObject({ ok: false, error: "not-found" });
    expect(setDefault(lib, "invoice", "id-0")).toMatchObject({ ok: false, error: "kind-mismatch" });
    const set = setDefault(lib, "quote", "id-0");
    if (!set.ok) throw new Error("set");
    const cleared = setDefault(set.library, "quote", null);
    expect(cleared.ok && cleared.library.defaultByKind.quote).toBeUndefined();
  });

  test("refuses more than MAX_TEMPLATES without throwing", () => {
    const names = Array.from({ length: MAX_TEMPLATES }, (_, i) => `T${i}`);
    // small blank designs keep eight inside the byte budget
    let lib = emptyLibrary();
    names.forEach((name, i) => {
      lib = must(addTemplate(lib, createTemplate(name, "quote", "blank_quote", { id: `i${i}` }), {}));
    });
    expect(addTemplate(lib, createTemplate("Extra", "quote", "blank_quote"), {})).toMatchObject({
      ok: false,
      error: "limit",
    });
  });

  test("refuses an empty or a taken name (per kind, ignoring case)", () => {
    const lib = build("Standard");
    expect(addTemplate(lib, createTemplate("  ", "quote", "quotation"), {})).toMatchObject({ error: "name" });
    expect(addTemplate(lib, createTemplate("STANDARD", "quote", "quotation"), {})).toMatchObject({
      error: "duplicate-name",
    });
    expect(addTemplate(lib, createTemplate("standard", "invoice", "tax_invoice"), {}).ok).toBe(true);
  });

  test("names are trimmed and capped at 60 characters", () => {
    const item = createTemplate(`  ${"x".repeat(80)}  `, "quote", "quotation");
    expect(item.name).toBe("x".repeat(60));
  });

  test("refuses a save that would push the whole meta_json past the budget", () => {
    const filler = { filler: "x".repeat(META_BUDGET_BYTES) };
    expect(addTemplate(emptyLibrary(), createTemplate("A", "quote", "quotation"), filler)).toMatchObject({
      ok: false,
      error: "size",
    });
  });

  test("rename works and keeps names unique; duplicate gets a free name", () => {
    const lib = build("A", "B");
    expect(renameTemplate(lib, "id-0", "B")).toMatchObject({ ok: false, error: "duplicate-name" });
    const renamed = renameTemplate(lib, "id-0", "  C  ");
    expect(renamed.ok && renamed.library.items[0]!.name).toBe("C");
    const copy = duplicateTemplate(lib.items[0]!, lib, { id: "copy" });
    expect(copy.name).toBe("A copy");
    const lib2 = must(addTemplate(lib, copy, {}));
    expect(duplicateTemplate(lib2.items[0]!, lib2, { id: "c2" }).name).toBe("A copy 2");
  });

  test("a rename is allowed even when the library is full", () => {
    let lib = emptyLibrary();
    for (let i = 0; i < MAX_TEMPLATES; i += 1)
      lib = must(addTemplate(lib, createTemplate(`T${i}`, "quote", "blank_quote", { id: `i${i}` }), {}));
    expect(renameTemplate(lib, "i0", "Renamed").ok).toBe(true);
  });

  test("updateTemplate stores the canvas, ignores the retired flat settings and leaves other templates alone", () => {
    const lib = build("A", "B");
    const schema = designSchema("proposal");
    const next = updateTemplate(
      lib,
      "id-0",
      {
        layoutSchemaV2: schema,
        pdfLayout: "letterhead",
        config: { accentColor: "#123456" } as never,
      },
      {},
      "2026-02-02T00:00:00.000Z",
    );
    if (!next.ok) throw new Error("update");
    expect(next.library.items[0]!.layoutSchemaV2).toEqual(schema);
    expect(next.library.items[0]!.pdfLayout).toBe("letterhead");
    expect(next.library.items[0]!.updatedAt).toBe("2026-02-02T00:00:00.000Z");
    expect(next.library.items[1]).toEqual(lib.items[1]);
    expect(updateTemplate(lib, "zzz", {}, {})).toMatchObject({ error: "not-found" });
    const cleared = updateTemplate(next.library, "id-0", { pdfLayout: null }, {});
    expect(cleared.ok && cleared.library.items[0]!.pdfLayout).toBeUndefined();
  });

  test("how many purpose-built templates fit the 14 KB budget", () => {
    let lib = emptyLibrary();
    let count = 0;
    for (const design of designsForKind("invoice").filter((d) => !d.blank)) {
      const added = addTemplate(lib, createTemplate(design.name, "invoice", design.id), {});
      if (!added.ok) break;
      lib = added.library;
      count += 1;
    }
    expect(count).toBeGreaterThanOrEqual(3);
    expect(libraryBytes(lib)).toBeLessThanOrEqual(META_BUDGET_BYTES);
  });
});

describe("usageHint", () => {
  test("measures the whole meta_json against the 16 KB backend cap", () => {
    const lib = build("A");
    const hint = usageHint(lib, { keep: "x".repeat(11000) });
    expect(hint.limit).toBe(META_CAP_BYTES);
    expect(hint.used).toBeGreaterThan(11000);
    expect(hint.nearLimit).toBe(true);
    expect(usageHint(emptyLibrary(), {}).nearLimit).toBe(false);
  });

  test("counts bytes, not characters", () => {
    const ascii = usageHint(emptyLibrary(), { a: "aaaa" }).used;
    const wide = usageHint(emptyLibrary(), { a: "ääää" }).used;
    expect(wide - ascii).toBe(4);
  });
});

describe("applyTemplateToDocument", () => {
  test("a library template gives a full copy of its canvas, flat settings derived from it, and its id", () => {
    const item = createTemplate("A", "invoice", "commercial_invoice", { id: "tpl" });
    const applied = applyTemplateToDocument(item, "invoice");
    expect(applied.templateRef).toBe("tpl");
    expect(applied.layoutSchemaV2).toEqual(item.layoutSchemaV2);
    expect(applied.layoutSchemaV2).not.toBe(item.layoutSchemaV2);
    expect(applied.config.showRetention).toBe(true);
    expect(applied.pdfLayout).toBeNull();
  });

  test("a built-in design has no template id and remembers itself in the settings", () => {
    const applied = applyTemplateToDocument(designById("purchase_order")!, "quote");
    expect(applied.templateRef).toBeNull();
    expect(applied.config.presetId).toBe("purchase_order");
    expect(applied.layoutSchemaV2.kind).toBe("purchase_order");
    expect(layoutSnapshot(applied.layoutSchemaV2)).not.toBeNull();
  });

  test("a design for a letterhead page asks for the letterhead layout", () => {
    const schema = designSchema("quotation");
    schema.pageConfig.isPreprintedLetterhead = true;
    const item = createTemplate("L", "quote", "quotation", { id: "l", layoutSchemaV2: schema });
    expect(applyTemplateToDocument(item, "quote").pdfLayout).toBe("letterhead");
  });

  test("is a snapshot: later edits to the template do not change a document that already took it", () => {
    const lib = build("A");
    const applied = applyTemplateToDocument(lib.items[0]!, "quote");
    const before = structuredClone(applied.layoutSchemaV2);
    const edited = updateTemplate(lib, "id-0", { layoutSchemaV2: designSchema("proposal") }, {});
    expect(edited.ok).toBe(true);
    expect(applied.layoutSchemaV2).toEqual(before);
  });
});

describe("resolveInitialTemplate", () => {
  test("without a default template a new document starts from the default design of its kind, in the brand colour", () => {
    const quote = resolveInitialTemplate({ meta_json: {}, brand_color: "0F3284" }, "quote");
    expect(quote.source).toBe("design");
    expect(quote.layoutSchemaV2.kind).toBe("quote");
    expect(quote.layoutSchemaV2.brandConfig.accentColor).toBe("#0F3284");
    expect(quote.config.accentColor).toBe("#0F3284");
    expect(quote.config.presetId).toBe(defaultDesignForKind("quote").id);
    expect(quote.templateRef).toBeNull();
    expect(quote.pdfLayout).toBeNull();
    const invoice = resolveInitialTemplate({ meta_json: {} }, "invoice");
    expect(invoice.layoutSchemaV2.kind).toBe("tax_invoice");
    expect(invoice.layoutSchemaV2.brandConfig.accentColor).toBe(
      designSchema("tax_invoice").brandConfig.accentColor,
    );
  });

  test("the organization's default page layout still applies when the design implies none", () => {
    expect(resolveInitialTemplate({ meta_json: {}, default_pdf_template: "modern" }, "quote").pdfLayout).toBe("modern");
  });

  test("a default template wins, is copied, and falls back to the org layout when it sets none", () => {
    let lib = build("Mine");
    const set = setDefault(lib, "quote", "id-0");
    if (!set.ok) throw new Error("set");
    lib = set.library;
    const org = { meta_json: writeLibrary({}, lib), brand_color: "FF0000", default_pdf_template: "modern" };
    const start = resolveInitialTemplate(org, "quote");
    expect(start.source).toBe("library");
    expect(start.templateRef).toBe("id-0");
    expect(start.pdfLayout).toBe("modern");
    // the template's own colour, not the organization's
    expect(start.layoutSchemaV2.brandConfig.accentColor).toBe(designSchema("quotation").brandConfig.accentColor);
  });

  test("a default template's own letterhead page beats the org default layout", () => {
    const schema = designSchema("quotation");
    schema.pageConfig.isPreprintedLetterhead = true;
    let lib = emptyLibrary();
    lib = must(addTemplate(lib, createTemplate("L", "quote", "quotation", { id: "l", layoutSchemaV2: schema }), {}));
    const set = setDefault(lib, "quote", "l");
    if (!set.ok) throw new Error("set");
    const org = { meta_json: writeLibrary({}, set.library), default_pdf_template: "modern" };
    expect(resolveInitialTemplate(org, "quote").pdfLayout).toBe("letterhead");
  });

  test("a broken library behaves like no library", () => {
    const start = resolveInitialTemplate({ meta_json: { [LIBRARY_KEY]: "junk" } }, "quote");
    expect(start.source).toBe("design");
  });
});
