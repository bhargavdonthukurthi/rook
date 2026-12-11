import { test, expect } from "vitest";
import {
  clampMark,
  clampOpacity,
  formatPageSelection,
  markRect,
  parsePageSelection,
  sanitizeSvg,
} from "./model";
test("normalized placement clamps bounds and exports same top-left geometry at each DPI", () => {
  expect(
    clampMark({ x: 0.95, y: -1, width: 0.2, height: 0.1, show: true }),
  ).toEqual({ x: 0.8, y: 0, width: 0.2, height: 0.1, show: true });
  expect(
    clampMark({
      x: 0.2,
      y: 0.3,
      width: 0.2,
      height: 0.1,
      opacity: 0.01,
      show: true,
    }),
  ).toEqual({
    x: 0.2,
    y: 0.3,
    width: 0.2,
    height: 0.1,
    opacity: 0.1,
    show: true,
  });
  expect(clampOpacity(undefined)).toBe(1);
  expect(clampOpacity(2)).toBe(1);
  expect(
    markRect(
      { x: 0.1, y: 0.2, width: 0.3, height: 0.4, show: true },
      1000,
      2000,
    ),
  ).toEqual({ x: 100, y: 400, width: 300, height: 800 });
});
test("page selection parser handles ranges, duplicates, invalid tokens, and formatting", () => {
  expect(parsePageSelection("1, 3, 5-7, 3", 10)).toEqual({
    pages: [0, 2, 4, 5, 6],
    invalid: [],
  });
  expect(parsePageSelection("7-5, 11, foo", 10)).toEqual({
    pages: [4, 5, 6],
    invalid: ["11", "foo"],
  });
  expect(formatPageSelection([0, 2, 4, 5, 6])).toBe("1, 3, 5-7");
});
test("SVG accepts inert vector marks and rejects scripts, external resources and unbounded dimensions", () => {
  expect(
    sanitizeSvg(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="M0 0L20 20"/></svg>',
    ),
  ).toContain("path");
  for (const s of [
    '<svg onload="alert(1)"/>',
    "<svg><script>x</script></svg>",
    '<svg><image href="https://x.test/a"/></svg>',
    '<svg width="100000" height="100000"/>',
  ])
    expect(() => sanitizeSvg(s)).toThrow();
});
