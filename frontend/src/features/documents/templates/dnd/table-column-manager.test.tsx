import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TableColumnManager } from "./table-column-manager";
import type { DynamicTableBlock } from "../types/template-schema";

const block: DynamicTableBlock = {
  type: "dynamic_table",
  id: "tbl_1",
  density: "standard",
  gridStyle: "bordered",
  headerStyle: "solid",
  columns: [
    { id: "c1", label: "#", key: "item_number", widthPct: 10, align: "center", visible: true },
    { id: "c2", label: "Description", key: "description", widthPct: 60, align: "left", visible: true },
    { id: "c3", label: "Rate", key: "rate", widthPct: 30, align: "right", visible: false },
  ],
};

afterEach(() => vi.restoreAllMocks());

const order = (onChange: ReturnType<typeof vi.fn>) =>
  (onChange.mock.lastCall![0].columns as { id: string }[]).map((c) => c.id);

describe("TableColumnManager", () => {
  it("names every input and every icon button, the buttons by their column", () => {
    render(<TableColumnManager block={block} onChange={() => {}} />);
    for (const name of [
      "Column 1 heading",
      "Column 2 heading",
      "Column 3 heading",
      "Column 1 width (%)",
      "Column 3 width (%)",
    ])
      expect(screen.getByRole("textbox", { name })).toBeInTheDocument();
    for (const name of [
      "Move Description up",
      "Move Description down",
      "Move # down",
      "Hide Description",
      "Show Rate",
      "Drag Description to reorder",
    ])
      expect(screen.getByRole("button", { name })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Move # up" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Move Rate down" })).toBeDisabled();
  });

  it("falls back to the position for a column with no heading", () => {
    const empty = {
      ...block,
      columns: block.columns.map((c, i) => (i === 1 ? { ...c, label: "" } : c)),
    };
    render(<TableColumnManager block={empty} onChange={() => {}} />);
    expect(screen.getByRole("button", { name: "Move column 2 up" })).toBeInTheDocument();
  });

  it("moves a column with its arrows, and keeps hide and show", () => {
    const onChange = vi.fn();
    render(<TableColumnManager block={block} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Move Description up" }));
    expect(order(onChange)).toEqual(["c2", "c1", "c3"]);
    fireEvent.click(screen.getByRole("button", { name: "Hide Description" }));
    expect(onChange.mock.lastCall![0].columns[1]).toMatchObject({ id: "c2", visible: false });
    fireEvent.click(screen.getByRole("button", { name: "Show Rate" }));
    expect(onChange.mock.lastCall![0].columns[2]).toMatchObject({ id: "c3", visible: true });
  });

  it("the grip is a real drag handle: Space lifts, the arrow keys move, Space drops", async () => {
    // jsdom has no layout: give each column a box so the drag has somewhere to go.
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      const items = [...document.querySelectorAll(".table-col-item")];
      const at = items.indexOf(this as Element);
      const top = at < 0 ? 0 : at * 40;
      return { top, bottom: top + 36, left: 0, right: 200, width: 200, height: 36, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
    });
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<TableColumnManager block={block} onChange={onChange} />);
    const grip = screen.getByRole("button", { name: "Drag # to reorder" });
    grip.focus();
    await user.keyboard(" ");
    await user.keyboard("{ArrowDown}");
    await user.keyboard(" ");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(order(onChange)).toEqual(["c2", "c1", "c3"]);
  });

  it("never stores 0 for an empty width, and keeps what is typed", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<TableColumnManager block={block} onChange={onChange} />);
    const width = screen.getByRole("textbox", { name: "Column 2 width (%)" });
    await user.clear(width);
    expect(onChange).not.toHaveBeenCalled();
    await user.type(width, "45");
    expect(onChange.mock.lastCall![0].columns[1].widthPct).toBe(45);
    for (const call of onChange.mock.calls)
      for (const col of call[0].columns as { widthPct: number }[])
        expect(col.widthPct).toBeGreaterThan(0);
  });
});
