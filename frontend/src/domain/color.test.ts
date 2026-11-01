import { describe, expect, it } from "vitest";
import {
  contrastLevel,
  contrastOnWhite,
  contrastRatio,
  hexToRgb,
  normalizeHex,
  readableInk,
  relativeLuminance,
} from "./color";

describe("normalizeHex", () => {
  it.each([
    ["#1a73e8", "#1A73E8"],
    ["1a73e8", "#1A73E8"],
    ["A1B2C3", "#A1B2C3"],
    ["#abc", "#AABBCC"],
    ["f0a", "#FF00AA"],
    ["  #0f766e  ", "#0F766E"],
  ])("accepts %s", (input, expected) => {
    expect(normalizeHex(input)).toBe(expected);
  });
  it.each([
    "",
    "#",
    "#12",
    "#1234",
    "#12345",
    "#1234567",
    "#gggggg",
    "teal",
    "rgb(1,2,3)",
    "##123456",
  ])("rejects %j", (input) => {
    expect(normalizeHex(input)).toBeNull();
  });
});

describe("hexToRgb", () => {
  it("reads channels from any accepted form", () => {
    expect(hexToRgb("#1A73E8")).toEqual([26, 115, 232]);
    expect(hexToRgb("fff")).toEqual([255, 255, 255]);
    expect(hexToRgb("#000")).toEqual([0, 0, 0]);
  });
  it("is null for non-hex text", () => {
    expect(hexToRgb("navy")).toBeNull();
  });
});

describe("contrast", () => {
  it("has the WCAG anchors: black 0, white 1, black on white 21:1", () => {
    expect(relativeLuminance("#000000")).toBe(0);
    expect(relativeLuminance("#FFFFFF")).toBeCloseTo(1, 10);
    expect(contrastOnWhite("#000000")).toBeCloseTo(21, 5);
    expect(contrastOnWhite("#FFFFFF")).toBeCloseTo(1, 10);
  });
  it("matches known ratios", () => {
    // #767676 is the lightest grey that passes AA on white (4.54:1).
    expect(contrastOnWhite("#767676")).toBeCloseTo(4.54, 2);
    expect(contrastOnWhite("#777777")).toBeCloseTo(4.48, 2);
    expect(contrastRatio("#FFFF00", "#FFFFFF")).toBeCloseTo(1.07, 2);
  });
  it("is symmetric and null for non-hex input", () => {
    expect(contrastRatio("#123456", "#FEDCBA")).toBeCloseTo(
      contrastRatio("#FEDCBA", "#123456")!,
      10,
    );
    expect(contrastRatio("navy", "#FFFFFF")).toBeNull();
    expect(contrastOnWhite("")).toBeNull();
  });
  it("classifies with 4.5 good and 3 low", () => {
    expect(contrastLevel("#767676")).toBe("good");
    expect(contrastLevel("#777777")).toBe("low");
    expect(contrastLevel("#949494")).toBe("low"); // 3.03:1
    expect(contrastLevel("#959595")).toBe("poor"); // 2.99:1
    expect(contrastLevel("#FFFF00")).toBe("poor");
    expect(contrastLevel("nope")).toBeNull();
  });
});

describe("readableInk", () => {
  it("picks white on dark and black on light", () => {
    expect(readableInk("#0F3284")).toBe("#FFFFFF");
    expect(readableInk("#FFFF00")).toBe("#000000");
    expect(readableInk("junk")).toBe("#000000");
  });
});
