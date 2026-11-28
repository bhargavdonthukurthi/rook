import { describe, expect, test } from "vitest";
import { libraryWith, templateItem } from "../../../test/template-fixtures";
import {
  MAX_TEMPLATE_FILE_BYTES,
  importedName,
  parseTemplateFile,
  templateFileBlob,
  templateFileName,
  templateToFile,
} from "./template-import-export";
import { addTemplate, createTemplate, readTemplate, TEMPLATE_TEXT_LIMITS } from "./template-model";

const quote = templateItem("q1", "Standard quote", "quote", "quotation");
const text = (value: unknown) => JSON.stringify(value);

describe("export", () => {
  test("the file holds the design only: no id, no organization, no timestamps", () => {
    const file = templateToFile(quote);
    expect(Object.keys(file).sort()).toEqual(
      ["format", "kind", "legacy", "name", "pdfLayout", "schema", "version"].sort(),
    );
    expect(file).toMatchObject({ format: "rook-template", version: 1, kind: "quote", name: "Standard quote", legacy: null });
    const raw = JSON.stringify(file);
    expect(raw).not.toContain('"q1"');
    expect(raw).not.toMatch(/org_id|orgId|updatedAt|"id":"q1"/);
    // The sample rows that only fill the editor canvas are not exported.
    expect(raw.length).toBeLessThan(MAX_TEMPLATE_FILE_BYTES);
  });

  test("the file is compact JSON in a json Blob", async () => {
    const blob = templateFileBlob(quote);
    expect(blob.type).toBe("application/json");
    const raw = await blob.text();
    expect(raw).not.toContain("\n");
    expect(JSON.parse(raw)).toEqual(JSON.parse(JSON.stringify(templateToFile(quote))));
  });

  test("the file name is <name>.rook-template.json without characters a file system refuses", () => {
    expect(templateFileName("Standard quote")).toBe("Standard quote.rook-template.json");
    expect(templateFileName('A/B: "C"?')).toBe("A B C.rook-template.json");
    expect(templateFileName("..hidden")).toBe("hidden.rook-template.json");
    expect(templateFileName("///")).toBe("template.rook-template.json");
    expect(templateFileName("عرض سعر")).toBe("عرض سعر.rook-template.json");
    expect(templateFileName("x".repeat(200)).length).toBeLessThanOrEqual(80 + ".rook-template.json".length);
  });
});

describe("import", () => {
  test("a template round-trips through its file with the same design", () => {
    const parsed = parseTemplateFile(fileText(quote));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed).toMatchObject({ kind: "quote", name: "Standard quote", pdfLayout: null });
    // The same design the library would read back from the stored template.
    const original = readTemplate({
      id: "x",
      name: quote.name,
      kind: quote.kind,
      layoutSchemaV2: templateToFile(quote).schema,
    });
    expect(parsed.layoutSchemaV2).toEqual(original?.layoutSchemaV2);
  });

  test("a page layout survives the round trip", () => {
    const withLayout = templateItem("q2", "Letterhead quote", "quote", "quotation", undefined, "letterhead");
    const parsed = parseTemplateFile(fileText(withLayout));
    expect(parsed).toMatchObject({ ok: true, pdfLayout: "letterhead" });
  });

  test.each([
    ["empty text", ""],
    ["plain words", "hello there"],
    ["truncated JSON", '{"format":"rook-template","vers'],
    ["a JSON array", "[]"],
    ["JSON null", "null"],
    ["a number", "42"],
  ])("garbage is refused with a plain message: %s", (_name, content) => {
    const parsed = parseTemplateFile(content);
    expect(parsed).toEqual({ ok: false, message: "This is not a Rook template file." });
  });

  test("a JSON file of another kind is refused", () => {
    expect(parseTemplateFile(text({ format: "something-else", version: 1 }))).toEqual({
      ok: false,
      message: "This is not a Rook template file.",
    });
    expect(parseTemplateFile(text({ name: "x", kind: "quote" }))).toMatchObject({ ok: false });
  });

  test("a newer version and an unusable version are refused", () => {
    const file = templateToFile(quote);
    const newer = parseTemplateFile(text({ ...file, version: 2 }));
    expect(newer).toMatchObject({ ok: false });
    expect(!newer.ok && newer.message).toMatch(/newer version of Rook/);
    const odd = parseTemplateFile(text({ ...file, version: "1" }));
    expect(odd).toMatchObject({ ok: false });
    expect(!odd.ok && odd.message).toMatch(/version that cannot be imported/);
    expect(parseTemplateFile(text({ ...file, version: 0 }))).toMatchObject({ ok: false });
  });

  test("an unknown document type is refused", () => {
    const file = templateToFile(quote);
    const parsed = parseTemplateFile(text({ ...file, kind: "packing_slip" }));
    expect(parsed.ok).toBe(false);
    expect(!parsed.ok && parsed.message).toMatch(/document type/);
  });

  test("a file with no name, or a design that cannot be read, is refused", () => {
    const file = templateToFile(quote);
    expect(parseTemplateFile(text({ ...file, name: "  " }))).toMatchObject({ ok: false, message: "This template file has no name." });
    expect(parseTemplateFile(text({ ...file, name: 7 }))).toMatchObject({ ok: false });
    for (const schema of [null, {}, "x", [], { rows: "no" }]) {
      expect(parseTemplateFile(text({ ...file, schema }))).toEqual({
        ok: false,
        message: "The design in this file could not be read.",
      });
    }
  });

  test("a file over the size limit is refused before it is parsed", () => {
    const big = text({ ...templateToFile(quote), padding: "x".repeat(MAX_TEMPLATE_FILE_BYTES) });
    const parsed = parseTemplateFile(big);
    expect(parsed).toEqual({
      ok: false,
      message: "This file is too large to be a template (the limit is 64 KB).",
    });
    // The size the browser reports counts, so a file is refused without decoding its text.
    expect(parseTemplateFile("{}", MAX_TEMPLATE_FILE_BYTES + 1)).toMatchObject({ ok: false });
    expect(parseTemplateFile(fileText(quote), 70 * 1024)).toMatchObject({ ok: false });
  });

  test("a very long name is shortened to the name limit; an unknown page layout is dropped", () => {
    const file = templateToFile(quote);
    const parsed = parseTemplateFile(text({ ...file, name: "N".repeat(200), pdfLayout: "not-a-layout" }));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.name).toHaveLength(TEMPLATE_TEXT_LIMITS.name);
    expect(parsed.pdfLayout).toBeNull();
  });

  test("ids and other organization fields in a hand-edited file are ignored", () => {
    const file = { ...templateToFile(quote), id: "stolen", org_id: 99 };
    const parsed = parseTemplateFile(text(file));
    expect(parsed.ok).toBe(true);
    expect(JSON.stringify(parsed)).not.toContain("stolen");
  });
});

describe("importedName", () => {
  const library = libraryWith([
    templateItem("q1", "Standard quote", "quote"),
    templateItem("q2", "Standard quote (imported)", "quote"),
    templateItem("i1", "Retainer", "invoice"),
  ]);

  test("a free name is kept", () => {
    expect(importedName("Brand new", "quote", library)).toBe("Brand new");
    // Names are per kind: an invoice may reuse a quote's name.
    expect(importedName("Retainer", "quote", library)).toBe("Retainer");
  });

  test("a clash gets (imported), then (imported 2), ignoring case and spaces", () => {
    expect(importedName("Retainer", "invoice", library)).toBe("Retainer (imported)");
    expect(importedName("  standard QUOTE ", "quote", library)).toBe("standard QUOTE (imported 2)");
  });

  test("a name that needs shortening keeps the whole tail within the limit", () => {
    const long = "L".repeat(TEMPLATE_TEXT_LIMITS.name);
    const taken = addTemplate(library, createTemplate(long, "quote", "", { id: "long" }));
    if (!taken.ok) throw new Error("add");
    const name = importedName(long, "quote", taken.library);
    expect(name.length).toBeLessThanOrEqual(TEMPLATE_TEXT_LIMITS.name);
    expect(name.endsWith(" (imported)")).toBe(true);
  });

  test("a template that needs repair still holds its name", () => {
    const withBroken = { ...library, broken: [{ id: "b", name: "Mystery", kind: "quote", version: 1 }] };
    expect(importedName("mystery", "quote", withBroken)).toBe("mystery (imported)");
  });
});

function fileText(item: Parameters<typeof templateToFile>[0]): string {
  return JSON.stringify(templateToFile(item));
}

describe("category", () => {
  test("a category travels in the file when the template has one, and only then", () => {
    const withCategory = { ...quote, category: "offer" };
    expect(templateToFile(withCategory)).toMatchObject({ category: "offer" });
    expect("category" in templateToFile(quote)).toBe(false);
    expect("category" in templateToFile({ ...quote, category: null })).toBe(false);
    expect(parseTemplateFile(fileText(withCategory))).toMatchObject({ ok: true, category: "offer" });
    expect(parseTemplateFile(fileText(quote))).toMatchObject({ ok: true, category: null });
  });

  test("a category the backend would refuse is dropped, not imported", () => {
    const file = templateToFile(quote);
    for (const category of ["has space", "", "x".repeat(41), 7, null])
      expect(parseTemplateFile(JSON.stringify({ ...file, category }))).toMatchObject({ ok: true, category: null });
  });
});
