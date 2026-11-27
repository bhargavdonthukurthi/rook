import { describe, expect, test } from "vitest";
import {
  STARTER_CATEGORIES,
  categoryOptions,
  normalizeUnit,
  unitOptions,
  GST_SLAB_OPTIONS,
  gstBreakdownText,
} from "./item-options";
import { advanceSku, planSkus, skuPrefix } from "./sku-model";

describe("categoryOptions", () => {
  test("lists used categories first, then the unused starters, without repeats", () => {
    const values = categoryOptions(["Groceries", "Pet food"]).map(
      (option) => option.value,
    );
    expect(values.slice(0, 2)).toEqual(["Groceries", "Pet food"]);
    expect(values).toHaveLength(STARTER_CATEGORIES.length + 1);
    expect(new Set(values).size).toBe(values.length);
  });

  test("the spelling items use wins over a starter that differs only by case", () => {
    const values = categoryOptions(["dairy"]).map((option) => option.value);
    expect(values).toContain("dairy");
    expect(values).not.toContain("Dairy");
  });

  test("an extra value stays selectable and an empty one is ignored", () => {
    const values = categoryOptions([], "Garden tools", "", undefined).map(
      (option) => option.value,
    );
    expect(values.at(-1)).toBe("Garden tools");
    expect(values).toHaveLength(STARTER_CATEGORIES.length + 1);
  });
});

describe("unitOptions", () => {
  test("standard units carry the label and the stored short text", () => {
    const kilogram = unitOptions([]).find((option) => option.value === "kg");
    expect(kilogram).toEqual({ value: "kg", label: "Kilogram (kg)" });
  });

  test("other used units are added once; a case variant of a standard unit is not", () => {
    const options = unitOptions(["roll", "roll", "KG", "bag"]);
    expect(options.filter((option) => option.value === "roll")).toHaveLength(1);
    expect(options.some((option) => option.value === "KG")).toBe(false);
  });

  test("an exact extra value (the item's own unit) is kept even if it differs by case", () => {
    expect(unitOptions([], "KG").some((option) => option.value === "KG")).toBe(
      true,
    );
  });
});

describe("normalizeUnit", () => {
  test.each([
    ["Kg", "kg"],
    ["KG", "kg"],
    ["kilogram", "kg"],
    ["pcs", "pcs"],
    ["Piece", "pcs"],
    ["nos", "nos"],
    ["Nos.", "nos"],
    ["gm", "gms"],
    ["gms", "gms"],
    ["Litre", "ltr"],
    ["ltr", "ltr"],
    ["Metres", "mtr"],
    ["Packet", "pkt"],
    ["Dz", "doz"],
    ["  box ", "box"],
  ])("%s becomes %s", (text, stored) => {
    expect(normalizeUnit(text)).toBe(stored);
  });

  test("unknown text and legacy short forms are kept as given, trimmed", () => {
    expect(normalizeUnit("  Bunch ")).toBe("Bunch");
    expect(normalizeUnit("roll")).toBe("roll");
    expect(normalizeUnit("g")).toBe("g");
  });
});

describe("sku model", () => {
  test("the prefix is the first three ASCII letters, upper case, or ITM", () => {
    expect(skuPrefix("Groceries")).toBe("GRO");
    expect(skuPrefix("Fruits & Vegetables")).toBe("FRU");
    expect(skuPrefix("Meat & Fish")).toBe("MEA");
    expect(skuPrefix("12 Tools")).toBe("TOO");
    expect(skuPrefix("Ox")).toBe("OX");
    expect(skuPrefix("")).toBe("ITM");
    expect(skuPrefix(undefined)).toBe("ITM");
    expect(skuPrefix("123")).toBe("ITM");
  });

  test("advancing keeps the width of the number and grows past it", () => {
    expect(advanceSku("GRO-0007", 0)).toBe("GRO-0007");
    expect(advanceSku("GRO-0007", 3)).toBe("GRO-0010");
    expect(advanceSku("GRO-9999", 1)).toBe("GRO-10000");
  });

  test("rows of one prefix count up from the suggestion; other prefixes have their own counter", () => {
    const suggestions = new Map([
      ["DAI", "DAI-0007"],
      ["BEV", "BEV-0003"],
      ["ITM", "ITM-0001"],
    ]);
    expect(
      planSkus(["Dairy", "Beverages", "Dairy products", "", "Dairy"], suggestions),
    ).toEqual(["DAI-0007", "BEV-0003", "DAI-0008", "ITM-0001", "DAI-0009"]);
  });
});

describe("GST slabs and dynamic breakdown", () => {
  test("contains standard Indian GST slabs (0%, 5%, 12%, 18%, 28%)", () => {
    const values = GST_SLAB_OPTIONS.map((o) => o.value);
    expect(values).toContain("0");
    expect(values).toContain("5");
    expect(values).toContain("12");
    expect(values).toContain("18");
    expect(values).toContain("28");
  });

  test("calculates dynamic CGST, SGST and IGST split correctly", () => {
    expect(gstBreakdownText("18")).toBe(
      "Local sale: 9% CGST + 9% SGST · Inter-state: 18% IGST",
    );
    expect(gstBreakdownText(5)).toBe(
      "Local sale: 2.5% CGST + 2.5% SGST · Inter-state: 5% IGST",
    );
    expect(gstBreakdownText("0")).toBeNull();
    expect(gstBreakdownText("")).toBeNull();
  });
});
