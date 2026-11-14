/* eslint-disable local/feature-policy -- document brand swatch hex values used as test data (design-standard §7) */
import { describe, expect, test } from "vitest";
import {
  DEFAULT_TEMPLATE_CONFIG,
  TEMPLATE_PRESETS,
  getTemplateConfig,
  presetConfig,
  type DocumentTemplateConfig,
} from "../template-customization";
import { newDocument } from "../model";
import { documentPdfSpec } from "../pdf";
import {
  LIBRARY_KEY,
  MAX_TEMPLATES,
  META_BUDGET_BYTES,
  META_CAP_BYTES,
  PRESET_IDS,
  STARTERS,
  addTemplate,
  applyTemplateToDocument,
  createTemplate,
  deleteTemplate,
  diffAgainstPreset,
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
  type PresetId,
  type TemplateKind,
  type TemplateLibrary,
} from "./template-model";

const KINDS: TemplateKind[] = ["quote", "invoice"];
const TODAY = "2026-10-22";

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
        createTemplate(name, "quote", "classic_corporate", {
          id: `id-${i}`,
          now: "2026-01-01T00:00:00.000Z",
        }),
        {},
      ),
    );
  });
  return lib;
}

/** A small deterministic generator, so the "random overrides" test is repeatable. */
function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}
const pick = <T>(r: () => number, list: readonly T[]) =>
  list[Math.floor(r() * list.length)]!;

function randomConfig(
  r: () => number,
  preset: PresetId,
  kind: TemplateKind,
): DocumentTemplateConfig {
  const config: Record<string, unknown> = {
    ...presetConfig(preset, kind)!,
  };
  const bools = Object.keys(DEFAULT_TEMPLATE_CONFIG).filter(
    (k) => typeof (DEFAULT_TEMPLATE_CONFIG as unknown as Record<string, unknown>)[k] === "boolean",
  );
  for (const key of bools) if (r() < 0.3) config[key] = r() < 0.5;
  if (r() < 0.5) config.accentColor = pick(r, ["#0f766e", "#be123c", "#123456"]);
  if (r() < 0.5) config.tableHeaderStyle = pick(r, ["solid", "charcoal", "subtle", "clean"]);
  if (r() < 0.5) config.tableGridStyle = pick(r, ["bordered", "horizontal", "minimal"]);
  if (r() < 0.5) config.tableDensity = pick(r, ["compact", "standard", "relaxed"]);
  if (r() < 0.5) config.totalsStyle = pick(r, ["boxed", "inline"]);
  if (r() < 0.5) config.documentTitle = pick(r, ["", "PROFORMA", "Quote"]);
  if (r() < 0.5) config.notesTitle = pick(r, ["", "Remarks"]);
  if (r() < 0.5)
    config.blockOrder = pick(r, [
      ["header", "items", "totals"],
      ["header", "meta", "recipient", "items", "terms", "notes", "totals"],
    ]);
  if (r() < 0.3) config.hiddenBlocks = ["notes", "scope"];
  return config as unknown as DocumentTemplateConfig;
}

describe("readLibrary", () => {
  test.each([
    ["undefined", undefined],
    ["null", null],
    ["a string", "x"],
    ["an array", []],
    ["no key", {}],
    ["null library", { [LIBRARY_KEY]: null }],
    ["a string library", { [LIBRARY_KEY]: "garbage" }],
    ["wrong version", { [LIBRARY_KEY]: { v: 2, items: [], defaultByKind: {} } }],
    ["no version", { [LIBRARY_KEY]: { items: [] } }],
    ["items not an array", { [LIBRARY_KEY]: { v: 1, items: {} } }],
  ])("%s reads as an empty library and never throws", (_name, meta) => {
    expect(readLibrary(meta)).toEqual(emptyLibrary());
  });

  test("skips broken items and keeps good ones", () => {
    const good = createTemplate("Good", "invoice", "modern_agency", { id: "g" });
    const lib = readLibrary({
      [LIBRARY_KEY]: {
        v: 1,
        defaultByKind: { invoice: "g", quote: "missing" },
        items: [
          null,
          "x",
          { id: "", name: "n", kind: "quote", basePreset: "letterhead" },
          { id: "a", name: "  ", kind: "quote", basePreset: "letterhead" },
          { id: "b", name: "n", kind: "other", basePreset: "letterhead" },
          { id: "c", name: "n", kind: "quote", basePreset: "nope" },
          good,
          { ...good, name: "duplicate id" },
        ],
      },
    });
    expect(lib.items.map((i) => i.id)).toEqual(["g"]);
    expect(lib.defaultByKind).toEqual({ invoice: "g" });
  });

  test("a default of the other kind or pointing at nothing is dropped", () => {
    const item = createTemplate("Q", "quote", "letterhead", { id: "q" });
    const lib = readLibrary({
      [LIBRARY_KEY]: { v: 1, defaultByKind: { invoice: "q" }, items: [item] },
    });
    expect(lib.defaultByKind).toEqual({});
  });

  test("invalid known override keys are dropped, valid and unknown keys survive", () => {
    const lib = readLibrary({
      [LIBRARY_KEY]: {
        v: 1,
        defaultByKind: {},
        items: [
          {
            id: "a",
            name: "A",
            kind: "quote",
            basePreset: "classic_corporate",
            updatedAt: "t",
            pdfLayout: "not-a-layout",
            overrides: {
              showLogo: "yes",
              tableDensity: "huge",
              accentColor: "red",
              showStampBox: true,
              futureKey: { nested: [1, 2] },
              documentTitle: null,
              __proto__: { polluted: true },
            },
          },
        ],
      },
    });
    const [item] = lib.items;
    expect(item!.overrides).toEqual({
      showStampBox: true,
      futureKey: { nested: [1, 2] },
    });
    expect(item!.pdfLayout).toBeUndefined();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  test("a stored library round-trips through write and read", () => {
    let lib = build("One", "Two");
    lib = must(
      updateTemplate(
        lib,
        "id-0",
        { config: { ...resolveTemplateConfig(lib.items[0]!), showStampBox: true } },
        {},
      ),
    );
    const set = setDefault(lib, "quote", "id-1");
    if (!set.ok) throw new Error("setDefault");
    expect(readLibrary(writeLibrary({}, set.library))).toEqual(set.library);
  });
});

describe("writeLibrary", () => {
  test("keeps every other meta_json key and does not mutate its input", () => {
    const meta = { default_retention_percent: 5, address_components: { a: 1 } };
    const frozen = structuredClone(meta);
    const next = writeLibrary(meta, build("A"));
    expect(next.default_retention_percent).toBe(5);
    expect(next.address_components).toEqual({ a: 1 });
    expect(next[LIBRARY_KEY]).toBeDefined();
    expect(meta).toEqual(frozen);
  });

  test("tolerates a non-object meta", () => {
    expect(Object.keys(writeLibrary(null, emptyLibrary()))).toEqual([LIBRARY_KEY]);
  });
});

describe("diffAgainstPreset / resolveTemplateConfig", () => {
  test("a starter's own design has no differences", () => {
    for (const id of PRESET_IDS)
      for (const kind of KINDS)
        expect(diffAgainstPreset(presetConfig(id, kind)!, id, kind)).toEqual({});
  });

  test("round trip: resolve(diff(config)) equals config for every starter and random overrides", () => {
    const r = rng(7);
    for (const id of PRESET_IDS)
      for (const kind of KINDS)
        for (let n = 0; n < 40; n++) {
          const config = randomConfig(r, id, kind);
          const item = createTemplate("T", kind, id, {
            overrides: diffAgainstPreset(config, id, kind),
          });
          expect(resolveTemplateConfig(item)).toEqual(config);
        }
  });

  test("stores only the differing keys", () => {
    const config = { ...presetConfig("classic_corporate", "quote")!, showStampBox: true };
    expect(diffAgainstPreset(config, "classic_corporate", "quote")).toEqual({
      showStampBox: true,
    });
  });

  test("the quote heading default differs from the invoice one and neither is stored", () => {
    expect(resolveTemplateConfig(createTemplate("Q", "quote", "modern_agency")).documentTitle).toBe(
      "QUOTATION",
    );
    expect(resolveTemplateConfig(createTemplate("I", "invoice", "modern_agency")).documentTitle).toBe(
      "TAX INVOICE",
    );
  });

  test("resolve returns copies, so editing the result never edits the stored overrides", () => {
    const item = createTemplate("T", "quote", "modern_agency", {
      overrides: { hiddenBlocks: ["notes"] },
    });
    resolveTemplateConfig(item).hiddenBlocks!.push("scope");
    expect(item.overrides.hiddenBlocks).toEqual(["notes"]);
  });
});

describe("starters", () => {
  test("are the five existing presets, read-only, in plain words", () => {
    expect(STARTERS.map((s) => s.id).sort()).toEqual(
      TEMPLATE_PRESETS.map((p) => p.id).sort(),
    );
    expect([...PRESET_IDS].sort()).toEqual(TEMPLATE_PRESETS.map((p) => p.id).sort());
    for (const s of STARTERS) {
      expect(s.readOnly).toBe(true);
      expect(s.description).not.toMatch(/\b(TRN|CR|BOQ)\b/);
      expect(s.description.length).toBeGreaterThan(10);
    }
    expect(STARTERS.find((s) => s.id === "construction_subcontractor")).toMatchObject({
      name: "Subcontracting & BOQ",
      description: "Dense table with signature and stamp, for contractors.",
    });
  });

  test("a starter's layout is the one the editor selects today", () => {
    expect(STARTERS.find((s) => s.id === "classic_corporate")!.pdfLayout).toBe("classic_corporate");
    expect(STARTERS.find((s) => s.id === "modern_agency")!.pdfLayout).toBeNull();
  });
});

describe("library operations", () => {
  test("deleting a template clears the default that pointed at it", () => {
    let lib = build("A", "B");
    const set = setDefault(lib, "quote", "id-0");
    if (!set.ok) throw new Error("setDefault");
    lib = set.library;
    expect(lib.defaultByKind.quote).toBe("id-0");
    expect(deleteTemplate(lib, "id-1").defaultByKind.quote).toBe("id-0");
    const after = deleteTemplate(lib, "id-0");
    expect(after.items.map((i) => i.id)).toEqual(["id-1"]);
    expect(after.defaultByKind.quote ?? null).toBeNull();
  });

  test("setDefault checks existence and kind, and null clears", () => {
    const lib = build("A");
    expect(setDefault(lib, "quote", "nope")).toMatchObject({ ok: false, error: "not-found" });
    expect(setDefault(lib, "invoice", "id-0")).toMatchObject({ ok: false, error: "kind-mismatch" });
    const set = setDefault(lib, "quote", "id-0");
    if (!set.ok) throw new Error("setDefault");
    const cleared = setDefault(set.library, "quote", null);
    expect(cleared.ok && cleared.library.defaultByKind.quote).toBeFalsy();
  });

  test("refuses more than MAX_TEMPLATES without throwing", () => {
    const lib = build(...Array.from({ length: MAX_TEMPLATES }, (_, i) => `T${i}`));
    const result = addTemplate(lib, createTemplate("Extra", "quote", "letterhead"), {});
    expect(result).toMatchObject({ ok: false, error: "limit" });
    expect(lib.items).toHaveLength(MAX_TEMPLATES);
  });

  test("refuses an empty or a taken name (per kind, ignoring case)", () => {
    const lib = build("Alpha");
    expect(addTemplate(lib, createTemplate("   ", "quote", "letterhead"), {})).toMatchObject({
      ok: false,
      error: "name",
    });
    expect(addTemplate(lib, createTemplate("alpha", "quote", "letterhead"), {})).toMatchObject({
      ok: false,
      error: "duplicate-name",
    });
    expect(addTemplate(lib, createTemplate("alpha", "invoice", "letterhead"), {}).ok).toBe(true);
  });

  test("names are trimmed and capped at 60 characters", () => {
    const item = createTemplate(`  ${"x".repeat(80)}  `, "quote", "letterhead");
    expect(item.name).toHaveLength(60);
  });

  test("refuses a save that would push the whole meta_json past the budget", () => {
    const lib = build("A");
    const bigMeta = { notes: "x".repeat(META_BUDGET_BYTES - 200) };
    const result = addTemplate(lib, createTemplate("B", "quote", "letterhead"), bigMeta);
    expect(result).toMatchObject({ ok: false, error: "size" });
    expect((result as { message: string }).message).toMatch(/too large/);
    expect(addTemplate(lib, createTemplate("B", "quote", "letterhead"), {}).ok).toBe(true);
  });

  test("a heavily customised template is refused when other metadata already fills the budget", () => {
    const lib = emptyLibrary();
    const item = createTemplate("Big", "quote", "letterhead", {
      overrides: { notesTitle: "n".repeat(60), termsTitle: "t".repeat(60) },
    });
    expect(addTemplate(lib, item, { filler: "x".repeat(META_BUDGET_BYTES) }).ok).toBe(false);
  });

  test("rename works and keeps names unique; duplicate gets a free name", () => {
    const lib = build("One", "Two");
    const renamed = renameTemplate(lib, "id-0", "Renamed");
    expect(renamed.ok && renamed.library.items[0]!.name).toBe("Renamed");
    expect(renameTemplate(lib, "id-0", "two")).toMatchObject({ ok: false, error: "duplicate-name" });
    expect(renameTemplate(lib, "missing", "x")).toMatchObject({ ok: false, error: "not-found" });
    const copy = duplicateTemplate(lib.items[0]!, lib);
    expect(copy.name).toBe("One copy");
    expect(copy.id).not.toBe("id-0");
    const lib2 = must(addTemplate(lib, copy, {}));
    expect(duplicateTemplate(lib.items[0]!, lib2).name).toBe("One copy 2");
  });

  test("a rename is allowed even when the library is full", () => {
    const lib = build(...Array.from({ length: MAX_TEMPLATES }, (_, i) => `T${i}`));
    expect(renameTemplate(lib, "id-0", "Fresh").ok).toBe(true);
  });

  test("updateTemplate stores a diff, can change the layout, and does not touch the other templates", () => {
    const lib = build("A", "B");
    const config = { ...resolveTemplateConfig(lib.items[0]!), tableDensity: "relaxed" as const };
    const result = updateTemplate(lib, "id-0", { config, pdfLayout: "compact_clean" }, {});
    if (!result.ok) throw new Error("update");
    expect(result.library.items[0]!.overrides).toEqual({ tableDensity: "relaxed" });
    expect(result.library.items[0]!.pdfLayout).toBe("compact_clean");
    expect(result.library.items[1]).toEqual(lib.items[1]);
    const cleared = updateTemplate(result.library, "id-0", { pdfLayout: null }, {});
    expect(cleared.ok && cleared.library.items[0]!.pdfLayout).toBeUndefined();
  });

  test("the library for a full set of customised templates stays well inside the cap", () => {
    let lib = emptyLibrary();
    for (let i = 0; i < MAX_TEMPLATES; i++) {
      const config = {
        ...presetConfig("construction_subcontractor", "invoice")!,
        accentColor: "#123456",
        showStampBox: false,
        signatoryName: "A signatory name",
        notesTitle: "Remarks",
        blockOrder: ["header", "items", "totals"] as DocumentTemplateConfig["blockOrder"],
      };
      lib = must(
        addTemplate(
          lib,
          createTemplate(`Template ${i}`, "invoice", "construction_subcontractor", {
            overrides: diffAgainstPreset(config, "construction_subcontractor", "invoice"),
          }),
          {},
        ),
      );
    }
    expect(libraryBytes(lib)).toBeLessThan(META_BUDGET_BYTES / 2);
  });
});

describe("usageHint", () => {
  test("measures the whole meta_json against the 16 KB backend cap", () => {
    const lib = build("A");
    const small = usageHint(lib, {});
    expect(small.limit).toBe(META_CAP_BYTES);
    expect(small.nearLimit).toBe(false);
    expect(small.used).toBeGreaterThan(libraryBytes(lib) - 1);
    const big = usageHint(lib, { other: "x".repeat(13 * 1024) });
    expect(big.nearLimit).toBe(true);
    expect(big.used).toBeGreaterThan(small.used + 13 * 1024 - 100);
  });

  test("counts bytes, not characters", () => {
    const ascii = usageHint(emptyLibrary(), { a: "x".repeat(100) });
    const multibyte = usageHint(emptyLibrary(), { a: "€".repeat(100) });
    expect(multibyte.used - ascii.used).toBe(200);
  });
});

describe("applyTemplateToDocument", () => {
  test("a library template gives a full copy, its layout and its id", () => {
    const item = createTemplate("Mine", "invoice", "construction_subcontractor", {
      id: "tpl-1",
      overrides: { showStampBox: false },
    });
    const applied = applyTemplateToDocument(item, "invoice");
    expect(applied.templateRef).toBe("tpl-1");
    expect(applied.pdfLayout).toBe("construction_subcontractor");
    expect(applied.config.showStampBox).toBe(false);
    expect(applied.config).toEqual(resolveTemplateConfig(item));
  });

  test("a starter has no template id and keeps the editor's layout rule", () => {
    const starter = STARTERS.find((s) => s.id === "modern_agency")!;
    const applied = applyTemplateToDocument(starter, "quote");
    expect(applied).toEqual({
      config: presetConfig("modern_agency", "quote"),
      pdfLayout: null,
      templateRef: null,
    });
    expect(applyTemplateToDocument(STARTERS.find((s) => s.id === "letterhead")!, "invoice").pdfLayout).toBe(
      "letterhead",
    );
  });

  test("is a snapshot: later edits to the template do not change a document that already took it", () => {
    let lib = must(
      addTemplate(
        emptyLibrary(),
        createTemplate("Mine", "quote", "classic_corporate", { id: "t" }),
        {},
      ),
    );
    const applied = applyTemplateToDocument(lib.items[0]!, "quote");
    const before = structuredClone(applied.config);
    const config = { ...resolveTemplateConfig(lib.items[0]!), accentColor: "#be123c", showStampBox: true };
    lib = must(updateTemplate(lib, "t", { config }, {}));
    expect(deleteTemplate(lib, "t").items).toEqual([]);
    expect(applied.config).toEqual(before);
    // and the other way: editing the document's copy leaves the template alone
    applied.config.accentColor = "#000000";
    applied.config.blockOrder!.length = 0;
    expect(resolveTemplateConfig(createTemplate("x", "quote", "classic_corporate")).blockOrder).toHaveLength(9);
  });
});

describe("resolveInitialTemplate", () => {
  type TestOrg = {
    id: number;
    name: string;
    currency: string;
    brand_color?: string;
    default_pdf_template?: string;
    meta_json: Record<string, unknown>;
  };
  const orgs: Record<string, TestOrg> = {
    bare: { id: 1, name: "", currency: "AED", meta_json: {} },
    brand: { id: 1, name: "Acme", currency: "AED", brand_color: "BE123C", meta_json: {} },
    layoutClassic: {
      id: 1,
      name: "Acme",
      currency: "AED",
      default_pdf_template: "classic_corporate",
      meta_json: {},
    },
    layoutModern: {
      id: 1,
      name: "Acme",
      currency: "USD",
      brand_color: "0F3284",
      default_pdf_template: "modern",
      meta_json: {},
    },
    layoutBlank: { id: 1, name: "Acme", currency: "AED", default_pdf_template: "", meta_json: {} },
  };

  /** What the editor does today for a NEW document: document-form-page sets pdfLayout from `default_pdf_template`, and a draft with no saved design reads `getTemplateConfig(null, org, kind)`. */
  function today(org: TestOrg, kind: TemplateKind) {
    const draft = newDocument(org, kind === "invoice" ? "invoice" : "quote", TODAY);
    if (typeof org.default_pdf_template === "string")
      draft.pdfLayout = org.default_pdf_template;
    return draft;
  }

  describe.each(Object.entries(orgs))("org %s without a library", (_name, org) => {
    test.each(KINDS)("%s: same design and layout as today", (kind) => {
      const initial = resolveInitialTemplate(org, kind);
      const draft = today(org, kind);
      expect(initial.source).toBe("plain");
      expect(initial.templateRef).toBeNull();
      expect(initial.config).toEqual(getTemplateConfig(null, org as never, kind));
      // An empty stored value reads as "letterhead" everywhere (`pdfLayout || "letterhead"`), so null is equivalent.
      expect(initial.pdfLayout ?? "letterhead").toBe(draft.pdfLayout || "letterhead");
    });

    test.each(KINDS)("%s: storing the snapshot renders the same PDF as storing nothing", (kind) => {
      const initial = resolveInitialTemplate(org, kind);
      const draft = today(org, kind);
      draft.clientName = "Client";
      draft.items = [{ description: "Work", quantity: 2, unitPrice: 10, type: "standard" }];
      const snapshot = structuredClone(draft);
      snapshot.metaJson = { ...snapshot.metaJson, template_customization: initial.config };
      expect(documentPdfSpec(org, snapshot)).toEqual(documentPdfSpec(org, draft));
    });
  });

  test("a default template wins and falls back to the org layout when it sets none", () => {
    const item = createTemplate("Agency", "quote", "modern_agency", { id: "ag" });
    const lib = must(addTemplate(emptyLibrary(), item, {}));
    const set = setDefault(lib, "quote", "ag");
    if (!set.ok) throw new Error("setDefault");
    const org = {
      ...orgs.layoutClassic,
      meta_json: writeLibrary({ keep: 1 }, set.library),
    };
    const quote = resolveInitialTemplate(org, "quote");
    expect(quote).toMatchObject({ source: "library", templateRef: "ag", pdfLayout: "classic_corporate" });
    expect(quote.config).toEqual(resolveTemplateConfig(item));
    // the invoice has no default template: today's behaviour
    expect(resolveInitialTemplate(org, "invoice").source).toBe("plain");
  });

  test("a default template's own layout beats the org default layout", () => {
    const item = createTemplate("Corp", "invoice", "classic_corporate", { id: "c" });
    const set = setDefault(must(addTemplate(emptyLibrary(), item, {})), "invoice", "c");
    if (!set.ok) throw new Error("setDefault");
    const org = { ...orgs.layoutModern, meta_json: writeLibrary({}, set.library) };
    expect(resolveInitialTemplate(org, "invoice").pdfLayout).toBe("classic_corporate");
  });

  test("a broken library behaves like no library", () => {
    const org = { ...orgs.brand, meta_json: { [LIBRARY_KEY]: "garbage" } };
    expect(resolveInitialTemplate(org, "quote").source).toBe("plain");
  });
});
