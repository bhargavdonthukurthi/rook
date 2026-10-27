import { expect, test } from "vitest";
import { formatPercentagePoints } from "./number-format";

test("percentage-point labels retain two decimals without ratio conversion", () => {
  expect(formatPercentagePoints(0)).toBe("0.00%");
  expect(formatPercentagePoints(7.5)).toBe("7.50%");
  expect(formatPercentagePoints(100)).toBe("100.00%");
});
