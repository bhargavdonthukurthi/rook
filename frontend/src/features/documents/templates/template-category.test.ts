import { describe, expect, test } from "vitest";
import {
  addTemplate,
  createTemplate,
  defaultIdFor,
  deleteTemplate,
  duplicateTemplate,
  emptyLibrary,
  isDefaultTemplate,
  libraryFromRows,
  readCategory,
  readTemplate,
  renameTemplate,
  resolveInitialTemplate,
  setDefault,
  updateTemplate,
  type TemplateLibrary,
} from "./template-model";
import { LETTER_TYPES, letterTypeLabel } from "./letter-types";
import { rowsFromLibrary } from "../../../test/template-fixtures";

function must(result: { ok: boolean; library?: TemplateLibrary; message?: string }): TemplateLibrary {
  if (!result.ok || !result.library) throw new Error(result.message ?? "expected ok");
  return result.library;
}

/** Two offer letters, one experience letter and one letter without a type, plus a quote. */
function lettersLibrary(): TemplateLibrary {
  let lib = emptyLibrary();
  for (const [id, name, kind, category] of [
    ["o1", "Offer A", "letter", "offer"],
    ["o2", "Offer B", "letter", "offer"],
    ["e1", "Experience A", "letter", "experience"],
    ["l0", "Plain letter", "letter", null],
    ["q1", "Quote A", "quote", null],
  ] as const)
    lib = must(addTemplate(lib, createTemplate(name, kind, "", { id, category })));
  return lib;
}

describe("category on a template", () => {
  test("a valid category is kept, an invalid or missing one reads as none", () => {
    expect(readCategory("offer")).toBe("offer");
    expect(readCategory("salary_revision")).toBe("salary_revision");
    for (const bad of ["", "has space", "x".repeat(41), 7, null, undefined])
      expect(readCategory(bad)).toBeNull();
    expect(createTemplate("A", "letter", "", { category: "offer" }).category).toBe("offer");
    expect("category" in createTemplate("A", "letter", "", { category: "no good" })).toBe(false);
    expect("category" in createTemplate("A", "quote", "")).toBe(false);
  });

  test("rows round trip with the category and the defaults of each (kind, category)", () => {
    let lib = lettersLibrary();
    lib = must(setDefault(lib, "letter", "o1"));
    lib = must(setDefault(lib, "letter", "e1"));
    lib = must(setDefault(lib, "letter", "l0"));
    lib = must(setDefault(lib, "quote", "q1"));
    expect(lib.defaultByKind).toEqual({ letter: "l0", quote: "q1" });
    expect(lib.defaultByCategory).toEqual({ letter: { offer: "o1", experience: "e1" } });
    const rows = rowsFromLibrary(lib);
    expect(rows.find((row) => row.id === "o1")).toMatchObject({ category: "offer", is_default: true });
    expect(rows.find((row) => row.id === "o2")).toMatchObject({ category: "offer", is_default: false });
    expect(rows.find((row) => row.id === "l0")).toMatchObject({ category: null, is_default: true });
    expect(libraryFromRows(rows)).toEqual(lib);
  });

  test("a row without a category (an older server) reads as uncategorised and behaves as before", () => {
    const lib = must(setDefault(lettersLibrary(), "quote", "q1"));
    const rows = rowsFromLibrary(lib).map(({ category: _category, ...row }) => {
      void _category;
      return row;
    });
    const read = libraryFromRows(rows);
    expect(read.items.every((item) => !("category" in item))).toBe(true);
    expect(read.defaultByKind).toEqual({ quote: "q1" });
    expect(read.defaultByCategory).toBeUndefined();
  });

  test("readTemplate keeps a valid stored category only", () => {
    const base = { id: "a", name: "A", kind: "letter", basePreset: "standard", overrides: {} };
    expect(readTemplate({ ...base, category: "offer" })?.category).toBe("offer");
    expect(readTemplate({ ...base, category: "bad value" }) && "category" in readTemplate({ ...base, category: "bad value" })!).toBe(false);
  });

  test("duplicate copies the category, rename keeps it", () => {
    const lib = lettersLibrary();
    const source = lib.items.find((item) => item.id === "o1")!;
    expect(duplicateTemplate(source, lib).category).toBe("offer");
    const renamed = must(renameTemplate(lib, "o1", "Offer renamed"));
    expect(renamed.items.find((item) => item.id === "o1")?.category).toBe("offer");
  });
});

describe("one default per (kind, category)", () => {
  test("two letter defaults with different categories live side by side; a new one replaces only its own category", () => {
    let lib = must(setDefault(lettersLibrary(), "letter", "o1"));
    lib = must(setDefault(lib, "letter", "e1"));
    expect(defaultIdFor(lib, "letter", "offer")).toBe("o1");
    expect(defaultIdFor(lib, "letter", "experience")).toBe("e1");
    expect(defaultIdFor(lib, "letter", null)).toBeNull();
    lib = must(setDefault(lib, "letter", "o2"));
    expect(defaultIdFor(lib, "letter", "offer")).toBe("o2");
    expect(defaultIdFor(lib, "letter", "experience")).toBe("e1");
    expect(isDefaultTemplate(lib, lib.items.find((item) => item.id === "o1")!)).toBe(false);
    expect(isDefaultTemplate(lib, lib.items.find((item) => item.id === "o2")!)).toBe(true);
  });

  test("clearing names the category; without one it clears the uncategorised default", () => {
    let lib = must(setDefault(lettersLibrary(), "letter", "o1"));
    lib = must(setDefault(lib, "letter", "l0"));
    const clearedOffer = must(setDefault(lib, "letter", null, "offer"));
    expect(defaultIdFor(clearedOffer, "letter", "offer")).toBeNull();
    expect(clearedOffer.defaultByCategory).toBeUndefined();
    expect(clearedOffer.defaultByKind.letter).toBe("l0");
    const clearedPlain = must(setDefault(lib, "letter", null));
    expect(clearedPlain.defaultByKind.letter).toBeUndefined();
    expect(defaultIdFor(clearedPlain, "letter", "offer")).toBe("o1");
  });

  test("a category that is not the template's own is refused; the template's own is accepted", () => {
    const lib = lettersLibrary();
    const refused = setDefault(lib, "letter", "o1", "experience");
    expect(refused).toMatchObject({ ok: false, error: "category-mismatch" });
    expect(setDefault(lib, "letter", "o1", null)).toMatchObject({ ok: false, error: "category-mismatch" });
    expect(setDefault(lib, "letter", "o1", "offer").ok).toBe(true);
    expect(setDefault(lib, "quote", "q1", null).ok).toBe(true);
  });

  test("deleting the default template of a category clears that default only", () => {
    let lib = must(setDefault(lettersLibrary(), "letter", "o1"));
    lib = must(setDefault(lib, "letter", "e1"));
    const after = deleteTemplate(lib, "o1");
    expect(defaultIdFor(after, "letter", "offer")).toBeNull();
    expect(defaultIdFor(after, "letter", "experience")).toBe("e1");
  });

  test("moving a default template to another category gives the default up; the other category keeps its own", () => {
    let lib = must(setDefault(lettersLibrary(), "letter", "o1"));
    lib = must(setDefault(lib, "letter", "e1"));
    const moved = must(updateTemplate(lib, "o1", { category: "experience" }));
    expect(moved.items.find((item) => item.id === "o1")?.category).toBe("experience");
    expect(defaultIdFor(moved, "letter", "offer")).toBeNull();
    expect(defaultIdFor(moved, "letter", "experience")).toBe("e1");
    const plain = must(updateTemplate(lib, "o1", { category: null }));
    expect("category" in plain.items.find((item) => item.id === "o1")!).toBe(false);
    expect(updateTemplate(lib, "o1", { category: "not valid" })).toMatchObject({ ok: false, error: "category" });
    // an unchanged category changes nothing, including the default
    const same = must(updateTemplate(lib, "o1", { category: "offer" }));
    expect(defaultIdFor(same, "letter", "offer")).toBe("o1");
  });

  test("a null category behaves as it did: one default per kind", () => {
    let lib = must(setDefault(lettersLibrary(), "quote", "q1"));
    lib = must(addTemplate(lib, createTemplate("Quote B", "quote", "", { id: "q2" })));
    lib = must(setDefault(lib, "quote", "q2"));
    expect(lib.defaultByKind).toEqual({ quote: "q2" });
    expect(lib.defaultByCategory).toBeUndefined();
  });
});

describe("the starting template of a new document", () => {
  const org = { brand_color: "0F3284" };

  test("quotes and invoices use the uncategorised default", () => {
    const lib = must(setDefault(lettersLibrary(), "quote", "q1"));
    const start = resolveInitialTemplate(org, "quote", lib);
    expect(start.source).toBe("library");
    expect(start.templateRef).toBe("q1");
  });

  test("a letter starts from the default of its own category, and from no template when that category has none", () => {
    let lib = must(setDefault(lettersLibrary(), "letter", "o1"));
    lib = must(setDefault(lib, "letter", "l0"));
    expect(resolveInitialTemplate(org, "letter", lib, "offer").templateRef).toBe("o1");
    expect(resolveInitialTemplate(org, "letter", lib).templateRef).toBe("l0");
    expect(resolveInitialTemplate(org, "letter", lib, "experience").source).toBe("design");
  });
});

describe("letter types", () => {
  test("the list is the nine HR letters, an offer letter and other, every id valid for the backend", () => {
    expect(LETTER_TYPES.map((type) => type.id)).toEqual([
      "experience",
      "relieving",
      "recommendation",
      "warning",
      "termination",
      "appreciation",
      "promotion",
      "salary_revision",
      "undertaking",
      "offer",
      "other",
    ]);
    for (const type of LETTER_TYPES) expect(readCategory(type.id)).toBe(type.id);
    expect(letterTypeLabel("salary_revision")).toBe("Salary revision letter");
    expect(letterTypeLabel("custom-type")).toBe("custom-type");
  });
});
