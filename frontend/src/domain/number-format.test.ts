import { expect, test } from "vitest";
import {
  formatFileSize,
  formatHours,
  formatNumber,
  formatPercentagePoints,
} from "./number-format";

test("percentage-point labels retain two decimals without ratio conversion", () => {
  expect(formatPercentagePoints(0)).toBe("0.00%");
  expect(formatPercentagePoints(7.5)).toBe("7.50%");
  expect(formatPercentagePoints(100)).toBe("100.00%");
});

test("hours keep quarter-hour precision and ignore float noise", () => {
  expect(formatHours(7.25, { locale: "en-US" })).toBe("7.25 h");
  expect(formatHours(7.249999999, { locale: "en-US" })).toBe("7.25 h");
  expect(formatHours(8, { locale: "en-US" })).toBe("8 h");
  expect(formatHours(0.5, { locale: "en-US" })).toBe("0.5 h");
  expect(formatHours(1234.75, { locale: "en-US" })).toBe("1,234.75 h");
  expect(formatHours(-0.001, { locale: "en-US" })).toBe("0 h");
  expect(() => formatHours(Number.NaN)).toThrow(RangeError);
});

test("hours can be shown as hours and minutes", () => {
  expect(formatHours(7.25, { locale: "en-US", style: "hm" })).toBe("7 h 15 m");
  expect(formatHours(7.249999999, { locale: "en-US", style: "hm" })).toBe(
    "7 h 15 m",
  );
  expect(formatHours(8, { locale: "en-US", style: "hm" })).toBe("8 h");
  expect(formatHours(0.75, { locale: "en-US", style: "hm" })).toBe("0 h 45 m");
  expect(formatHours(1.999, { locale: "en-US", style: "hm" })).toBe("2 h");
  expect(formatHours(-1.5, { locale: "en-US", style: "hm" })).toBe("-1 h 30 m");
});

test("plain numbers group, cap at two decimals and never print negative zero", () => {
  expect(formatNumber(1234567.891, { locale: "en-US" })).toBe("1,234,567.89");
  expect(formatNumber(3, { locale: "en-US" })).toBe("3");
  expect(formatNumber(2.5, { locale: "en-US", minimumFractionDigits: 2 })).toBe(
    "2.50",
  );
  expect(formatNumber(-0.0001, { locale: "en-US" })).toBe("0");
  expect(() => formatNumber(Number.POSITIVE_INFINITY)).toThrow(RangeError);
});

test("file sizes use binary units without unit-boundary artefacts", () => {
  expect(formatFileSize(0, "en-US")).toBe("0 B");
  expect(formatFileSize(1023, "en-US")).toBe("1,023 B");
  expect(formatFileSize(1024, "en-US")).toBe("1 KB");
  expect(formatFileSize(1536, "en-US")).toBe("1.5 KB");
  expect(formatFileSize(5 * 1024 * 1024, "en-US")).toBe("5 MB");
  expect(formatFileSize(1024 * 1024 - 1, "en-US")).toBe("1 MB");
  expect(formatFileSize(250 * 1024, "en-US")).toBe("250 KB");
  expect(formatFileSize(3.5 * 1024 ** 3, "en-US")).toBe("3.5 GB");
  expect(formatFileSize(2048 * 1024 ** 3, "en-US")).toBe("2,048 GB");
  expect(() => formatFileSize(-1)).toThrow(RangeError);
});
