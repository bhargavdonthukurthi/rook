import { expect, test } from "vitest";
import {
  defaultDocumentBrand,
  documentBrandColor,
  documentBrandStyle,
} from "./document-brand-style";
import { contrastRatio } from "./theme";

test("document preview preserves valid brand seeds and rejects CSS payloads", () => {
  expect(documentBrandColor("Ab12Ef")).toBe("#Ab12Ef");
  expect(documentBrandStyle("#ffffff")).toEqual({ backgroundColor: "#ffffff" });
  for (const invalid of [
    "red",
    "#fff",
    "url(example.test)",
    "#ffffff; color:red",
  ]) {
    expect(documentBrandColor(invalid)).toBe(defaultDocumentBrand);
  }
});

test("brand badge text meets contrast for light and dark user colors", () => {
  for (const seed of ["FFFFFF", "000000", "D97706", "059669"]) {
    const style = documentBrandStyle(seed, "badge");
    expect(
      contrastRatio(String(style.backgroundColor), String(style.color)),
    ).toBeGreaterThanOrEqual(4.5);
  }
});
