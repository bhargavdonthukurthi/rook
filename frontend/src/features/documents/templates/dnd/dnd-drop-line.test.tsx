import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DndCanvasContainer } from "./dnd-canvas";
import { AddPanel } from "../studio/add-panel";
import { StudioDndProvider, type PaletteItem } from "../studio/studio-dnd";
import { createDefaultTemplateSchema } from "../types/template-schema";

const schema = createDefaultTemplateSchema("quote");
const ROW_HEIGHT = 100;

/** jsdom has no layout: rows are stacked boxes 100 high, the end strip sits below them. */
function stubLayout() {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
    this: Element,
  ) {
    const rows = [...document.querySelectorAll("[data-row-id]")];
    const at = rows.indexOf(this);
    let top = 0;
    let height = 0;
    if (at >= 0) {
      top = at * ROW_HEIGHT;
      height = ROW_HEIGHT - 10;
    } else if (this.classList.contains("studio-end-drop")) {
      top = rows.length * ROW_HEIGHT;
      height = 60;
    }
    return { top, bottom: top + height, left: 0, right: 300, width: 300, height, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
  });
}

afterEach(() => vi.restoreAllMocks());

const lines = () =>
  [...document.querySelectorAll("[data-row-id]")].map(
    (row) => row.getAttribute("data-drop-line") ?? "",
  );

function setup(scale = 1, onMoveRow = vi.fn(), onPaletteDrop = vi.fn()) {
  stubLayout();
  render(
    <StudioDndProvider
      schema={schema}
      onMoveRow={onMoveRow}
      onPaletteDrop={onPaletteDrop}
    >
      <AddPanel
        readOnly={false}
        insertAt={null}
        rowCount={schema.rows.length}
        hasSelectedRow={false}
        onAdd={() => {}}
        onPageBreak={() => {}}
        onCancelInsert={() => {}}
      />
      <DndCanvasContainer
        schema={schema}
        selection={{ rowId: null, blockId: null }}
        onSelect={() => {}}
        onEdit={() => {}}
        onInsertAt={() => {}}
        scale={scale}
      />
    </StudioDndProvider>,
  );
  return { onMoveRow, onPaletteDrop };
}

const move = (x: number, y: number) =>
  act(async () => {
    fireEvent.pointerMove(document, { clientX: x, clientY: y, pointerId: 1, isPrimary: true });
  });

const announced = () =>
  document.querySelector("[id^='DndLiveRegion']")?.textContent ?? "";

describe("drop feedback", () => {
  it("draws an insertion line at the drop position of a block dragged from the palette, and says where it goes", async () => {
    const { onPaletteDrop } = setup();
    const item = screen.getByRole("button", { name: /^Divider/ });
    // Start at the palette item, then move over the lower half of row 2 (index 1: top 100, height 90).
    fireEvent.pointerDown(item, { clientX: 5, clientY: 5, button: 0, isPrimary: true, pointerId: 1 });
    await move(60, 150); // the first move past the threshold only lifts the block
    await move(60, 190);
    expect(lines()[2]).toBe("before");
    expect(lines().filter(Boolean)).toHaveLength(1);
    expect(announced()).toMatch(/Divider\. Drop position: row 3 of \d+, between row 2, .+ and row 3, /);
    await act(async () => {
      fireEvent.pointerUp(document, { clientX: 60, clientY: 190, pointerId: 1, isPrimary: true });
    });
    expect(onPaletteDrop).toHaveBeenCalledTimes(1);
    expect(onPaletteDrop.mock.calls[0]![0]).toEqual<PaletteItem>({ kind: "block", type: "divider" });
    expect(onPaletteDrop.mock.calls[0]![1]).toBe(2);
    expect(lines().filter(Boolean)).toHaveLength(0);
  });

  it("shows the line above the row when the pointer is over its upper half", async () => {
    setup();
    const item = screen.getByRole("button", { name: /^Divider/ });
    fireEvent.pointerDown(item, { clientX: 5, clientY: 5, button: 0, isPrimary: true, pointerId: 1 });
    await move(60, 150);
    await move(60, 110);
    expect(lines()[1]).toBe("before");
    await act(async () => {
      fireEvent.pointerUp(document, { pointerId: 1, isPrimary: true });
    });
  });

  it("a keyboard row drag shows the line where the row will land and announces its position", async () => {
    const onMoveRow = vi.fn();
    setup(1, onMoveRow);
    const user = userEvent.setup();
    const grip = screen.getAllByRole("button", { name: "Drag to reorder" })[0]!;
    grip.focus();
    await user.keyboard(" ");
    await user.keyboard("{ArrowDown}");
    expect(lines().some((line) => line !== "")).toBe(true);
    expect(announced()).toMatch(/Drop position: row 2 of \d+\./);
    await user.keyboard(" ");
    expect(onMoveRow).toHaveBeenCalledWith(0, 1);
  });

  it("applies the rows' slot-to-slot movement divided by the zoom, so a row lands where the line is drawn", async () => {
    setup(0.5);
    const user = userEvent.setup();
    const grip = screen.getAllByRole("button", { name: "Drag to reorder" })[0]!;
    grip.focus();
    await user.keyboard(" ");
    await user.keyboard("{ArrowDown}");
    const row = document.querySelector<HTMLElement>("[data-row-id]")!;
    const moved = /translate3d\(([-\d.]+)px, ([-\d.]+)px/.exec(row.style.transform);
    expect(moved).not.toBeNull();
    // 100 screen pixels down is 200 sheet pixels at half zoom.
    expect(Number(moved![2])).toBeCloseTo(200, 0);
    await user.keyboard("{Escape}");
  });
});
