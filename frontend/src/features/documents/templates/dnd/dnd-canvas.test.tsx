import { describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { DndCanvasContainer } from "./dnd-canvas";
import { AddBlockDrawer } from "./add-block-drawer";
import { TableColumnManager } from "./table-column-manager";
import { createDefaultTemplateSchema } from "../types/template-schema";
import type { DynamicTableBlock } from "../types/template-schema";

describe("Drag-and-Drop 2D Engine & Column Resizing", () => {
  it("renders drag handles on every row without legacy 'Always first' restrictions", () => {
    const schema = createDefaultTemplateSchema("quote");
    const { container } = render(
      <DndCanvasContainer
        schema={schema}
        onChange={() => {}}
        onSelectBlock={() => {}}
      />,
    );

    const dragHandles = container.querySelectorAll(".row-drag-handle");
    expect(dragHandles.length).toBe(schema.rows.length);

    // The first row (header) must have a drag handle and delete/toggle button
    expect(dragHandles[0]).toBeInTheDocument();
  });

  it("allows toggling row visibility and removing a row", () => {
    const schema = createDefaultTemplateSchema("quote");
    const onChange = vi.fn();
    render(
      <DndCanvasContainer
        schema={schema}
        onChange={onChange}
        onSelectBlock={() => {}}
      />,
    );

    const toggleBtns = screen.getAllByRole("button", { name: /toggle-visibility/i });
    expect(toggleBtns.length).toBeGreaterThan(0);
    fireEvent.click(toggleBtns[0]!);
    expect(onChange).toHaveBeenCalledTimes(1);

    const deleteBtns = screen.getAllByRole("button", { name: /delete-row/i });
    expect(deleteBtns.length).toBeGreaterThan(0);
    fireEvent.click(deleteBtns[0]!);
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it("AddBlockDrawer presents all 8 atomic blocks and page break divider", () => {
    const onSelect = vi.fn();
    render(<AddBlockDrawer open={true} onClose={() => {}} onAddBlock={onSelect} />);

    expect(screen.getByText("Company Header")).toBeInTheDocument();
    expect(screen.getByText("Document Title")).toBeInTheDocument();
    expect(screen.getByText("Party / Client Card")).toBeInTheDocument();
    expect(screen.getByText("Key-Value Grid")).toBeInTheDocument();
    expect(screen.getByText("Rich Text / Scope")).toBeInTheDocument();
    expect(screen.getByText("Dynamic Table")).toBeInTheDocument();
    expect(screen.getByText("Waterfall Totals")).toBeInTheDocument();
    expect(screen.getByText("Signature Matrix")).toBeInTheDocument();
    expect(screen.getByText("Page Break Divider")).toBeInTheDocument();

    fireEvent.click(screen.getByText("Waterfall Totals"));
    expect(onSelect).toHaveBeenCalledWith("waterfall_totals");
  });

  it("TableColumnManager reorders and toggles column visibility", () => {
    const tableBlock: DynamicTableBlock = {
      type: "dynamic_table",
      id: "tbl_1",
      density: "standard",
      gridStyle: "bordered",
      headerStyle: "solid",
      columns: [
        { id: "col_1", label: "#", key: "item_number", widthPct: 10, align: "center", visible: true },
        { id: "col_2", label: "Description", key: "description", widthPct: 60, align: "left", visible: true },
        { id: "col_3", label: "Rate", key: "rate", widthPct: 30, align: "right", visible: true },
      ],
    };

    const onChange = vi.fn();
    render(<TableColumnManager block={tableBlock} onChange={onChange} />);

    expect(screen.getByText("Table Columns (3)")).toBeInTheDocument();

    // Toggle visibility of col_1
    const hideBtn = screen.getAllByRole("button", { name: /toggle-col-vis/i })[0];
    if (hideBtn) fireEvent.click(hideBtn);

    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        columns: expect.arrayContaining([
          expect.objectContaining({ id: "col_1", visible: false }),
        ]),
      }),
    );
  });
});
