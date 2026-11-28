/* eslint-disable local/feature-policy -- document brand swatch hex values used as test data (design-standard §7) */
import { describe, expect, test } from "vitest";
import {
  MAX_TEMPLATES,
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
  libraryFromRows,
  renameTemplate,
  resolveInitialTemplate,
  resolveTemplateConfig,
  setDefault,
  templateCount,
  updateTemplate,
  templateBody,
  type TemplateKind,
  type TemplateLibrary,
} from "./template-model";
import { layoutSnapshot } from "./document-design";
import { rowsFromLibrary } from "../../../test/template-fixtures";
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
      ),
    );
  });
  return lib;
}

describe("libraryFromRows", () => {
  test("no rows read as an empty library", () => {
    expect(libraryFromRows([])).toEqual(emptyLibrary());
  });

  test("skips broken rows and keeps good ones", () => {
    const [good] = rowsFromLibrary(build("Good"));
    const lib = libraryFromRows([
      good!,
      { ...good!, id: "", name: "n" },
      { ...good!, id: "a", name: " " },
      { ...good!, id: "b", kind: "memo" },
      { ...good!, id: "c", name: "no design at all", schema: {}, legacy: null },
      good!,
    ]);
    expect(lib.items.map((i) => i.name)).toEqual(["Good"]);
  });

  test("rows it cannot read are kept raw in \"broken\", never in items, and a clean library has no such field", () => {
    const [good] = rowsFromLibrary(build("Good"));
    expect(libraryFromRows([good!])).not.toHaveProperty("broken");
    const lib = libraryFromRows([
      good!,
      { ...good!, id: "c", name: "No design", schema: {}, legacy: null, version: 7 },
      { ...good!, id: "d", name: "Odd kind", kind: "memo", version: 2 },
    ]);
    expect(lib.items.map((i) => i.id)).toEqual([good!.id]);
    expect(lib.broken).toEqual([
      { id: "c", name: "No design", kind: "quote", version: 7 },
      { id: "d", name: "Odd kind", kind: "memo", version: 2 },
    ]);
    expect(templateCount(lib)).toBe(3);
  });

  test("a row that needs repair still takes a slot and its name", () => {
    const [good] = rowsFromLibrary(build("Good"));
    const lib = libraryFromRows([
      good!,
      { ...good!, id: "c", name: "Old quote", schema: {}, legacy: null },
    ]);
    const same = addTemplate(lib, createTemplate("old QUOTE", "quote", "", { id: "n1" }));
    expect(same).toMatchObject({ ok: false, error: "duplicate-name" });
    // Another kind may reuse the name.
    expect(addTemplate(lib, createTemplate("Old quote", "invoice", "", { id: "n2" })).ok).toBe(true);
    // 99 readable templates + 1 that needs repair = the 100 slots.
    let full = lib;
    for (let i = 0; i < MAX_TEMPLATES - 2; i += 1)
      full = must(addTemplate(full, createTemplate(`T${i}`, "quote", "", { id: `t${i}` })));
    expect(templateCount(full)).toBe(MAX_TEMPLATES);
    expect(addTemplate(full, createTemplate("One more", "quote", "", { id: "z" }))).toMatchObject({
      ok: false,
      error: "limit",
    });
  });

  test("a template saved before canvas designs opens as a canvas", () => {
    const [good] = rowsFromLibrary(build("Old"));
    const lib = libraryFromRows([
      { ...good!, schema: {}, legacy: { basePreset: "classic_corporate", overrides: { documentTitle: "Offer" } } },
    ]);
    expect(lib.items).toHaveLength(1);
    expect(templateLayoutSchemaValidator.safeParse(lib.items[0]!.layoutSchemaV2).success).toBe(true);
  });

  test("a default row of the right kind becomes the default; a second one for a kind keeps the last", () => {
    const rows = rowsFromLibrary(build("A", "B")).map((row) => ({ ...row, is_default: row.id === "id-1" }));
    expect(libraryFromRows(rows).defaultByKind).toEqual({ quote: "id-1" });
  });

  test("a stored library round-trips through rows and back, designs included", () => {
    let lib = build("A");
    lib = must(addTemplate(lib, createTemplate("Inv", "invoice", "tax_invoice", { id: "inv" })));
    const after = setDefault(lib, "invoice", "inv");
    if (!after.ok) throw new Error("setDefault");
    const again = libraryFromRows(rowsFromLibrary(after.library));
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

describe("templateBody", () => {
  test("stores the canvas and page layout only", () => {
    const body = templateBody(build("A").items[0]!);
    expect(Object.keys(body).sort()).toEqual(["pdf_layout", "schema"]);
    expect(body.pdf_layout).toBeNull();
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
    const full = { ...item, layoutSchemaV2: { ...item.layoutSchemaV2, rows } };
    expect(JSON.stringify(full)).toContain("sampleRows");
    expect(JSON.stringify(templateBody(full))).not.toContain("sampleRows");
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
    expect(JSON.stringify(templateBody(item))).not.toContain("tableDensity");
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
    let lib = emptyLibrary();
    names.forEach((name, i) => {
      lib = must(addTemplate(lib, createTemplate(name, "quote", "blank_quote", { id: `i${i}` })));
    });
    expect(addTemplate(lib, createTemplate("Extra", "quote", "blank_quote"))).toMatchObject({
      ok: false,
      error: "limit",
    });
  });

  test("refuses an empty or a taken name (per kind, ignoring case)", () => {
    const lib = build("Standard");
    expect(addTemplate(lib, createTemplate("  ", "quote", "quotation"))).toMatchObject({ error: "name" });
    expect(addTemplate(lib, createTemplate("STANDARD", "quote", "quotation"))).toMatchObject({
      error: "duplicate-name",
    });
    expect(addTemplate(lib, createTemplate("standard", "invoice", "tax_invoice")).ok).toBe(true);
  });

  test("names are trimmed and capped at 60 characters", () => {
    const item = createTemplate(`  ${"x".repeat(80)}  `, "quote", "quotation");
    expect(item.name).toBe("x".repeat(60));
  });

  test("rename works and keeps names unique; duplicate gets a free name", () => {
    const lib = build("A", "B");
    expect(renameTemplate(lib, "id-0", "B")).toMatchObject({ ok: false, error: "duplicate-name" });
    const renamed = renameTemplate(lib, "id-0", "  C  ");
    expect(renamed.ok && renamed.library.items[0]!.name).toBe("C");
    const copy = duplicateTemplate(lib.items[0]!, lib, { id: "copy" });
    expect(copy.name).toBe("A copy");
    const lib2 = must(addTemplate(lib, copy));
    expect(duplicateTemplate(lib2.items[0]!, lib2, { id: "c2" }).name).toBe("A copy 2");
  });

  test("a rename is allowed even when the library is full", () => {
    let lib = emptyLibrary();
    for (let i = 0; i < MAX_TEMPLATES; i += 1)
      lib = must(addTemplate(lib, createTemplate(`T${i}`, "quote", "blank_quote", { id: `i${i}` })));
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
      "2026-02-02T00:00:00.000Z",
    );
    if (!next.ok) throw new Error("update");
    expect(next.library.items[0]!.layoutSchemaV2).toEqual(schema);
    expect(next.library.items[0]!.pdfLayout).toBe("letterhead");
    expect(next.library.items[0]!.updatedAt).toBe("2026-02-02T00:00:00.000Z");
    expect(next.library.items[1]).toEqual(lib.items[1]);
    expect(updateTemplate(lib, "zzz", {})).toMatchObject({ error: "not-found" });
    const cleared = updateTemplate(next.library, "id-0", { pdfLayout: null });
    expect(cleared.ok && cleared.library.items[0]!.pdfLayout).toBeUndefined();
  });

  test("every purpose-built design fits in one organization far beyond the old 14 KB budget", () => {
    let lib = emptyLibrary();
    let count = 0;
    for (const design of DESIGNS) {
      const added = addTemplate(lib, createTemplate(`${design.kind} ${design.name}`, design.kind, design.id, { id: design.id }));
      if (!added.ok) break;
      lib = added.library;
      count += 1;
    }
    expect(count).toBe(DESIGNS.length);
    expect(JSON.stringify(lib.items.map(templateBody)).length).toBeGreaterThan(14 * 1024);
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
    const edited = updateTemplate(lib, "id-0", { layoutSchemaV2: designSchema("proposal") });
    expect(edited.ok).toBe(true);
    expect(applied.layoutSchemaV2).toEqual(before);
  });
});

describe("resolveInitialTemplate", () => {
  test("without a default template a new document starts from the default design of its kind, in the brand colour", () => {
    const quote = resolveInitialTemplate({ brand_color: "0F3284" }, "quote");
    expect(quote.source).toBe("design");
    expect(quote.layoutSchemaV2.kind).toBe("quote");
    expect(quote.layoutSchemaV2.brandConfig.accentColor).toBe("#0F3284");
    expect(quote.config.accentColor).toBe("#0F3284");
    expect(quote.config.presetId).toBe(defaultDesignForKind("quote").id);
    expect(quote.templateRef).toBeNull();
    expect(quote.pdfLayout).toBeNull();
    const invoice = resolveInitialTemplate({}, "invoice");
    expect(invoice.layoutSchemaV2.kind).toBe("tax_invoice");
    expect(invoice.layoutSchemaV2.brandConfig.accentColor).toBe(
      designSchema("tax_invoice").brandConfig.accentColor,
    );
  });

  test("the organization's default page layout still applies when the design implies none", () => {
    expect(resolveInitialTemplate({ default_pdf_template: "modern" }, "quote").pdfLayout).toBe("modern");
  });

  test("a default template wins, is copied, and falls back to the org layout when it sets none", () => {
    let lib = build("Mine");
    const set = setDefault(lib, "quote", "id-0");
    if (!set.ok) throw new Error("set");
    lib = set.library;
    const org = { brand_color: "FF0000", default_pdf_template: "modern" };
    const start = resolveInitialTemplate(org, "quote", lib);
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
    lib = must(addTemplate(lib, createTemplate("L", "quote", "quotation", { id: "l", layoutSchemaV2: schema })));
    const set = setDefault(lib, "quote", "l");
    if (!set.ok) throw new Error("set");
    const org = { default_pdf_template: "modern" };
    expect(resolveInitialTemplate(org, "quote", set.library).pdfLayout).toBe("letterhead");
  });

  test("an empty library behaves like no library", () => {
    const start = resolveInitialTemplate({}, "quote", emptyLibrary());
    expect(start.source).toBe("design");
  });

  test("subcontracting pack starter filtering respects project, milestone, and payment_application gates", () => {
    const noProjects = {
      modules: ["dashboard", "clients", "quotes", "invoices"],
      organization: { meta_json: {} },
    };
    const projectsOnly = {
      modules: ["dashboard", "clients", "projects", "quotes", "invoices"],
      organization: { meta_json: {} },
    };
    const projectsAndMilestones = {
      modules: ["dashboard", "clients", "projects", "quotes", "invoices"],
      organization: { meta_json: { features: { milestone_billing: true } } },
    };
    expect(designsForKind("quote", noProjects).map((d) => d.id)).not.toContain("subcontractor_boq_quote");
    expect(designsForKind("quote", projectsOnly).map((d) => d.id)).toContain("subcontractor_boq_quote");
    expect(designsForKind("quote", projectsOnly).map((d) => d.id)).toContain("tm_variation_quote");
    expect(designsForKind("invoice", projectsOnly).map((d) => d.id)).toContain("tm_change_order_invoice");
    expect(designsForKind("invoice", projectsOnly).map((d) => d.id)).not.toContain("subcontractor_progress_invoice");
    expect(designsForKind("invoice", projectsOnly).map((d) => d.id)).not.toContain("aia_g702_g703_pay_app");
    expect(designsForKind("invoice", projectsAndMilestones).map((d) => d.id)).toContain("subcontractor_progress_invoice");
  });
});
