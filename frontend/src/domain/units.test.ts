import { describe, expect, test } from "vitest";
import { DEFAULT_UNIT, STANDARD_UNITS, normalizeUnit, unitOptions } from "./units";

describe("unitOptions", () => {
  test("lists the standard units first, then used units not already listed", () => {
    const options = unitOptions(["Crate", "KG", "bunch"]);
    expect(options.slice(0, STANDARD_UNITS.length)).toEqual(STANDARD_UNITS);
    expect(options.slice(STANDARD_UNITS.length).map((o) => o.value)).toEqual([
      "bunch",
      "Crate",
    ]);
  });

  test("an extra value stays selectable and blanks are ignored", () => {
    const options = unitOptions([], "sack", "", null, undefined, "kg");
    expect(options.at(-1)).toEqual({ value: "sack", label: "sack" });
    expect(options).toHaveLength(STANDARD_UNITS.length + 1);
  });

  test("the default unit is a standard unit", () => {
    expect(STANDARD_UNITS.map((u) => u.value)).toContain(DEFAULT_UNIT);
  });
});

describe("normalizeUnit", () => {
  test("maps common spellings to the stored unit", () => {
    expect(normalizeUnit("Kg")).toBe("kg");
    expect(normalizeUnit("kilograms")).toBe("kg");
    expect(normalizeUnit(" Pcs. ")).toBe("pcs");
    expect(normalizeUnit("nos")).toBe("pcs");
    expect(normalizeUnit("Litre")).toBe("l");
  });

  test("keeps an unknown unit as typed, trimmed", () => {
    expect(normalizeUnit("  Sack ")).toBe("Sack");
  });
});
