import { expect, test } from "vitest";
import { stockAfter, stockStatus, stockValueMinor } from "./stock";

test("status: negative wins, low is at or below the reorder level, no level means never low", () => {
  expect(stockStatus(-1, 5000)).toBe("negative");
  expect(stockStatus(-1, null)).toBe("negative");
  expect(stockStatus(0, 5000)).toBe("low");
  expect(stockStatus(5000, 5000)).toBe("low");
  expect(stockStatus(5001, 5000)).toBe("in_stock");
  expect(stockStatus(0, null)).toBe("in_stock");
  expect(stockStatus(0, 0)).toBe("low");
});

test("value is on hand x cost in minor units, rounded half up, zero for negative stock", () => {
  expect(stockValueMinor(12500, 1000)).toBe(12500);
  expect(stockValueMinor(1500, 333)).toBe(500);
  expect(stockValueMinor(1, 500)).toBe(1);
  expect(stockValueMinor(1, 499)).toBe(0);
  expect(stockValueMinor(-250, 1000)).toBe(0);
  expect(stockValueMinor(1000, null)).toBeNull();
  expect(stockValueMinor(Number.MAX_SAFE_INTEGER, 1_000_000)).toBeNull();
});

test("after: sums signed milli quantities and stays null when unknown", () => {
  expect(stockAfter(12500, -2500)).toBe(10000);
  expect(stockAfter(4000, -6000)).toBe(-2000);
  expect(stockAfter(null, 1000)).toBeNull();
  expect(stockAfter(1000, null)).toBeNull();
  expect(stockAfter(Number.MAX_SAFE_INTEGER, 1)).toBeNull();
});
