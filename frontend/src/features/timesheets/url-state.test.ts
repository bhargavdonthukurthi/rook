import { expect, test } from "vitest";
import { parseMonthParam, parseWeekParam, patchParams } from "./url-state";

test("week param resolves to that week's Monday and falls back safely", () => {
  expect(parseWeekParam("2026-10-14", "2026-10-27")).toBe("2026-10-12");
  expect(parseWeekParam("2026-10-12", "2026-10-27")).toBe("2026-10-12");
  for (const bad of [null, "", "garbage", "2026-13-40", "2026-02-30"])
    expect(parseWeekParam(bad, "2026-10-27")).toBe("2026-10-26");
});

test("month param keeps real YYYY-MM months only", () => {
  expect(parseMonthParam("2026-09", "2026-10-27")).toBe("2026-09");
  for (const bad of [null, "2026-13", "2026-9", "x", "2026-09-01"])
    expect(parseMonthParam(bad, "2026-10-27")).toBe("2026-10");
});

test("patchParams applies several changes at once and removes null keys", () => {
  const next = patchParams(new URLSearchParams("view=monthly&keep=1"), {
    view: "weekly",
    week: "2026-10-12",
    keep: null,
  });
  expect(next.toString()).toBe("view=weekly&week=2026-10-12");
});
