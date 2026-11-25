import { describe, expect, it } from "vitest";
import { classicMarginsMm, marginLabelMm, resolveMarginsMm } from "./page-settings";

const PT = 25.4 / 72;

describe("resolveMarginsMm", () => {
  it("the standard page prints the stored margins as they are, 15 mm when it has none", () => {
    expect(resolveMarginsMm(undefined, false)).toEqual({ top: 15, right: 15, bottom: 15, left: 15 });
    expect(resolveMarginsMm({ top: 15, right: 15, bottom: 15, left: 15 }, false)).toEqual({
      top: 15,
      right: 15,
      bottom: 15,
      left: 15,
    });
    expect(resolveMarginsMm({ top: 12, right: 30, bottom: 18, left: 6 }, false)).toEqual({
      top: 12,
      right: 30,
      bottom: 18,
      left: 6,
    });
  });

  it("the classic page gives each side still at the canvas default its own margin: 120 / 30 / 60 / 30 pt", () => {
    const resolved = resolveMarginsMm({ top: 15, right: 15, bottom: 15, left: 15 }, true);
    expect(resolved.top).toBeCloseTo(120 * PT, 10);
    expect(resolved.right).toBeCloseTo(30 * PT, 10);
    expect(resolved.bottom).toBeCloseTo(60 * PT, 10);
    expect(resolved.left).toBeCloseTo(30 * PT, 10);
    expect(resolveMarginsMm(undefined, true)).toEqual(classicMarginsMm());
  });

  it("the classic page honours a chosen side exactly and leaves the other sides on its own margins", () => {
    const top = resolveMarginsMm({ top: 50, right: 15, bottom: 15, left: 15 }, true);
    expect(top.top).toBe(50);
    expect(top.right).toBeCloseTo(30 * PT, 10);
    expect(top.bottom).toBeCloseTo(60 * PT, 10);
    expect(top.left).toBeCloseTo(30 * PT, 10);
    const bottom = resolveMarginsMm({ top: 15, right: 15, bottom: 8, left: 15 }, true);
    expect(bottom).toMatchObject({ bottom: 8 });
    expect(bottom.top).toBeCloseTo(120 * PT, 10);
    const sides = resolveMarginsMm({ top: 15, right: 20, bottom: 15, left: 5 }, true);
    expect(sides).toMatchObject({ right: 20, left: 5 });
  });

  it("shows a margin to one decimal", () => {
    expect(marginLabelMm(120 * PT)).toBe(42.3);
    expect(marginLabelMm(60 * PT)).toBe(21.2);
    expect(marginLabelMm(30 * PT)).toBe(10.6);
  });
});
