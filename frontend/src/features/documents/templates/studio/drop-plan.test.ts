import { describe, expect, it } from "vitest";
import type { Active, Over } from "@dnd-kit/core";
import { dropLineIndex } from "./studio-actions";
import { END_DROP_ID, planDrop } from "./studio-dnd";

const rowOver = (index: number) => ({
  kind: "row" as const,
  index,
  top: 100,
  height: 60,
});

describe("dropLineIndex", () => {
  it("puts a palette block above a row when released over its upper half, below it otherwise", () => {
    expect(dropLineIndex(5, { kind: "palette" }, rowOver(2), 120)).toBe(2);
    expect(dropLineIndex(5, { kind: "palette" }, rowOver(2), 150)).toBe(3);
    expect(dropLineIndex(5, { kind: "palette" }, rowOver(2), null)).toBe(2);
  });

  it("puts a palette block over the end strip below the last row", () => {
    expect(dropLineIndex(5, { kind: "palette" }, { kind: "end" }, 0)).toBe(5);
  });

  it("puts a moved row where it will land, and nowhere when it would not move", () => {
    // Moving row 0 over row 2: it ends up below row 2, so the line sits above row 3.
    expect(dropLineIndex(5, { kind: "row", index: 0 }, rowOver(2), 0)).toBe(3);
    // Moving row 4 over row 1: it ends up above row 1.
    expect(dropLineIndex(5, { kind: "row", index: 4 }, rowOver(1), 0)).toBe(1);
    expect(dropLineIndex(5, { kind: "row", index: 2 }, rowOver(2), 0)).toBeNull();
    expect(dropLineIndex(5, { kind: "row", index: 2 }, { kind: "end" }, 0)).toBeNull();
    expect(dropLineIndex(5, { kind: "palette" }, null, 0)).toBeNull();
  });
});

describe("planDrop", () => {
  const rows = ["a", "b", "c"];
  const active = (id: string, data: unknown, top = 0): Active =>
    ({
      id,
      data: { current: data },
      rect: { current: { initial: null, translated: { top, height: 20 } } },
    }) as unknown as Active;
  const over = (id: string): Over =>
    ({ id, rect: { top: 100, height: 60 } }) as unknown as Over;

  it("plans a palette drop from the pointer's place over a row", () => {
    const palette = { kind: "palette", item: { kind: "block", type: "text" } };
    expect(planDrop(rows, active("palette:text", palette, 95), over("b"))).toEqual({
      index: 1,
      source: { kind: "palette" },
    });
    expect(planDrop(rows, active("palette:text", palette, 140), over("b"))?.index).toBe(2);
    expect(planDrop(rows, active("palette:text", palette), over(END_DROP_ID))?.index).toBe(3);
  });

  it("plans a row move, and nothing for an unknown row or target", () => {
    expect(planDrop(rows, active("a", undefined), over("c"))).toEqual({
      index: 3,
      source: { kind: "row", index: 0 },
    });
    expect(planDrop(rows, active("zzz", undefined), over("c"))).toBeNull();
    expect(planDrop(rows, active("a", undefined), over("zzz"))).toBeNull();
    expect(planDrop(rows, active("a", undefined), null)).toBeNull();
  });
});
