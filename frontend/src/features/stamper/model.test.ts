import { test, expect } from "vitest";
import { clampMark, markRect, sanitizeSvg } from "./model";
test("normalized placement clamps bounds and exports same top-left geometry at each DPI", () => {
  expect(
    clampMark({ x: 0.95, y: -1, width: 0.2, height: 0.1, show: true }),
  ).toEqual({ x: 0.8, y: 0, width: 0.2, height: 0.1, show: true });
  expect(
    markRect(
      { x: 0.1, y: 0.2, width: 0.3, height: 0.4, show: true },
      1000,
      2000,
    ),
  ).toEqual({ x: 100, y: 400, width: 300, height: 800 });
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
