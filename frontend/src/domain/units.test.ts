import { describe, expect, test } from "vitest";
import {
  DEFAULT_UNIT,
  GST_UQC_BY_UNIT,
  STANDARD_UNITS,
  gstUqcForUnit,
  normalizeUnit,
  unitOptions,
} from "./units";

describe("unitOptions", () => {
  test("lists the standard units first, then used units not already listed", () => {
    const options = unitOptions(["Crate", "KG", "bunch", "g"]);
    expect(options.slice(0, STANDARD_UNITS.length)).toEqual(STANDARD_UNITS);
    expect(options.slice(STANDARD_UNITS.length).map((o) => o.value)).toEqual([
      "bunch",
      "Crate",
      "g",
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

  test("includes first-class presets for nos, gms, ltr, pkt, mtr, and doz", () => {
    const values = STANDARD_UNITS.map((u) => u.value);
    for (const code of ["pcs", "nos", "gms", "kg", "ml", "ltr", "box", "bag", "pkt", "mtr", "doz"]) {
      expect(values).toContain(code);
    }
  });
});

describe("normalizeUnit", () => {
  test("maps common spellings to the stored unit and normalizes gm/gms to gms", () => {
    expect(normalizeUnit("Kg")).toBe("kg");
    expect(normalizeUnit("kilograms")).toBe("kg");
    expect(normalizeUnit(" Pcs. ")).toBe("pcs");
    expect(normalizeUnit("nos")).toBe("nos");
    expect(normalizeUnit("gm")).toBe("gms");
    expect(normalizeUnit("gms")).toBe("gms");
    expect(normalizeUnit("Gram")).toBe("gms");
    expect(normalizeUnit("Litre")).toBe("ltr");
    expect(normalizeUnit("pkt")).toBe("pkt");
    expect(normalizeUnit("mtr")).toBe("mtr");
    expect(normalizeUnit("doz")).toBe("doz");
  });

  test("keeps legacy g/l/m and unknown units as typed, trimmed", () => {
    expect(normalizeUnit("g")).toBe("g");
    expect(normalizeUnit("l")).toBe("l");
    expect(normalizeUnit("m")).toBe("m");
    expect(normalizeUnit("  Sack ")).toBe("Sack");
  });
});

describe("GST_UQC_BY_UNIT", () => {
  test("maps canonical codes and legacy aliases to GST UQC", () => {
    expect(GST_UQC_BY_UNIT).toMatchObject({
      pcs: "PCS",
      nos: "NOS",
      gms: "GMS",
      kg: "KGS",
      ml: "MLT",
      ltr: "LTR",
      box: "BOX",
      bag: "BAG",
      pkt: "PAC",
      mtr: "MTR",
      doz: "DOZ",
    });
    expect(gstUqcForUnit("gms")).toBe("GMS");
    expect(gstUqcForUnit("g")).toBe("GMS");
    expect(gstUqcForUnit("l")).toBe("LTR");
    expect(gstUqcForUnit("m")).toBe("MTR");
    expect(gstUqcForUnit("pack")).toBe("PAC");
    expect(gstUqcForUnit("dozen")).toBe("DOZ");
    expect(gstUqcForUnit("Bunch")).toBeNull();
  });
});
