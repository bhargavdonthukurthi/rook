import { afterEach, expect, test, vi } from "vitest";
import { act, render } from "@testing-library/react";
import { useRef } from "react";
import { placePopup, usePopupPlacement } from "./popup-placement";

afterEach(() => vi.restoreAllMocks());

const box = (top: number, left = 100, width = 240, height = 32) => ({
  top,
  bottom: top + height,
  left,
  right: left + width,
  width,
});
const viewport = { width: 1024, height: 768 };

test("the list opens under the anchor, as wide as it at least, capped at 320px high", () => {
  expect(placePopup(box(100), viewport)).toEqual({
    position: "fixed",
    minWidth: 240,
    maxHeight: 320,
    top: 136,
    left: 100,
  });
});

test("with little room below and more above the list flips upwards and shrinks to the room above", () => {
  const style = placePopup(box(660), viewport);
  expect(style.top).toBeUndefined();
  expect(style.bottom).toBe(768 - 660 + 4);
  expect(style.maxHeight).toBe(320);
  const cramped = placePopup(box(180), { width: 1024, height: 260 });
  expect(cramped.bottom).toBe(260 - 180 + 4);
  expect(cramped.maxHeight).toBe(172);
});

test("the list never gets shorter than 120px", () => {
  expect(placePopup(box(40), { width: 1024, height: 120 }).maxHeight).toBe(120);
});

test("an anchor near the right edge opens the list towards the left", () => {
  const style = placePopup(box(100, 900, 100), viewport);
  expect(style.left).toBeUndefined();
  expect(style.right).toBe(1024 - 1000);
});

function Harness({ open, top }: { open: boolean; top: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const style = usePopupPlacement(ref, open);
  return (
    <div ref={ref} data-top={top} data-style={JSON.stringify(style ?? null)} />
  );
}

const styleOf = (container: HTMLElement) =>
  JSON.parse((container.firstElementChild as HTMLElement).dataset.style ?? "null");

test("the hook places the list only while it is open and follows resize and scroll", () => {
  const add = vi.spyOn(window, "addEventListener");
  const remove = vi.spyOn(window, "removeEventListener");
  const top = { current: 100 };
  // The anchor needs its rectangle before the first layout effect, so stub it on the prototype for this test.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => ({ ...box(top.current), x: 0, y: top.current, height: 32, toJSON: () => ({}) }),
  );
  const { container, rerender } = render(<Harness open={false} top={0} />);
  expect(styleOf(container)).toBeNull();
  rerender(<Harness open top={0} />);
  expect(styleOf(container)).toMatchObject({ position: "fixed", top: 136, left: 100 });
  expect(add.mock.calls.map(([name]) => name)).toEqual(
    expect.arrayContaining(["resize", "scroll"]),
  );

  top.current = 200;
  act(() => {
    window.dispatchEvent(new Event("resize"));
  });
  expect(styleOf(container)).toMatchObject({ top: 236 });
  top.current = 300;
  act(() => {
    window.dispatchEvent(new Event("scroll"));
  });
  expect(styleOf(container)).toMatchObject({ top: 336 });

  rerender(<Harness open={false} top={0} />);
  expect(remove.mock.calls.map(([name]) => name)).toEqual(
    expect.arrayContaining(["resize", "scroll"]),
  );
});
