import { it, expect } from "vitest";
import { brandTokens, contrastRatio } from "./theme";
it("provides a distinct accessible hover color for a valid organization seed", () => {
  const tokens = brandTokens("#006B54");
  expect(tokens.hover).not.toBe(tokens.brand);
  expect(contrastRatio(tokens.brand, tokens.onBrand)).toBeGreaterThanOrEqual(
    4.5,
  );
  expect(contrastRatio(tokens.hover, tokens.onBrand)).toBeGreaterThanOrEqual(
    4.5,
  );
});
it.each(["#FFFFFF", "#FDBA74", "not-a-color"])(
  "keeps %s branding on a contrast-safe UI pair",
  (seed) => {
    const tokens = brandTokens(seed);
    expect(contrastRatio(tokens.brand, tokens.onBrand)).toBeGreaterThanOrEqual(
      4.5,
    );
  },
);
