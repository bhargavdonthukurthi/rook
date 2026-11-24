import { describe, expect, it } from "vitest";
import {
  CLASSIC_PAGE,
  initialsOf as engineInitialsOf,
} from "../../../../document-engine/classic-chrome";
import {
  CLASSIC_PAGE_PT,
  initialsOf,
  ptToMm,
} from "./classic-metrics";

describe("the canvas copy of the classic page numbers", () => {
  it("reserves the same margins as the PDF engine", () => {
    expect(CLASSIC_PAGE_PT).toEqual(CLASSIC_PAGE);
    expect(CLASSIC_PAGE_PT).toEqual({
      margin: 30,
      top: 120,
      topLetterhead: 105,
      bottom: 60,
    });
  });

  it("makes the badge initials as the engine does", () => {
    for (const name of [
      "Alpha Trading LLC",
      "  nikith nova  ",
      "Solo",
      "",
      "Élan Vital Co",
    ])
      expect(initialsOf(name)).toBe(engineInitialsOf(name));
    expect(initialsOf("Alpha Trading LLC")).toBe("AT");
  });

  it("turns points into millimetres", () => {
    expect(ptToMm(72)).toBeCloseTo(25.4, 6);
    expect(ptToMm(120)).toBeCloseTo(42.333, 3);
  });
});
