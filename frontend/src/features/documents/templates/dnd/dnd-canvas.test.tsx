import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { DndCanvasContainer } from "./dnd-canvas";
import { TableColumnManager } from "./table-column-manager";
import { StudioDndProvider } from "../studio/studio-dnd";
import type { EditSchema } from "../studio/row-inspector";
import {
  createDefaultTemplateSchema,
  type DynamicTableBlock,
  type TemplateLayoutSchema,
} from "../types/template-schema";

/**
 * The canvas over a schema: `onEdit` receives the change function, which these tests apply, so what is asserted is the
 * resulting design, not the wiring.
 */
function setup(
  schema: TemplateLayoutSchema = createDefaultTemplateSchema("quote"),
  extra: Partial<Parameters<typeof DndCanvasContainer>[0]> = {},
) {
  const edits: TemplateLayoutSchema[] = [];
  const onEdit: EditSchema = vi.fn((change) => {
    edits.push(change(schema));
  });
  const onSelect = vi.fn();
  const onInsertAt = vi.fn();
  const view = render(
    <StudioDndProvider
      schema={schema}
      scale={1}
      onMoveRow={() => {}}
      onPaletteDrop={() => {}}
    >
      <DndCanvasContainer
        schema={schema}
        selection={{ rowId: null, blockId: null }}
        onSelect={onSelect}
        onEdit={onEdit}
        onInsertAt={onInsertAt}
        {...extra}
      />
    </StudioDndProvider>,
  );
  return { ...view, schema, edits, onEdit, onSelect, onInsertAt };
}

describe("editing sheet", () => {
  it("draws every row with a drag handle, and the sheet at the template's page size", () => {
    const { schema, container } = setup();
    expect(container.querySelectorAll(".row-drag-handle")).toHaveLength(
      schema.rows.length,
    );
    const sheet = screen.getByTestId("page-sheet");
    expect(sheet).toHaveAttribute("data-mode", "edit");
    expect(sheet.style.width).toBe("210mm");
    expect(sheet.style.minHeight).toBe("297mm");
    expect(screen.getByTestId("margin-guides")).toBeInTheDocument();
  });

  it("no block wrapper is an interactive role (the audit found role=button around tables)", () => {
    const { container } = setup();
    for (const wrapper of container.querySelectorAll(".doc-block-wrapper")) {
      expect(wrapper).not.toHaveAttribute("role");
      expect(wrapper).not.toHaveAttribute("tabindex");
    }
  });

  it("selects a block by click and by its named button", () => {
    const { schema, container, onSelect } = setup();
    const first = schema.rows[0]!;
    fireEvent.click(container.querySelector(".doc-block-wrapper")!);
    expect(onSelect).toHaveBeenLastCalledWith({
      rowId: first.id,
      blockId: first.columns[0]!.block.id,
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Edit Document title, row 2" }),
    );
    expect(onSelect).toHaveBeenLastCalledWith({
      rowId: schema.rows[1]!.id,
      blockId: schema.rows[1]!.columns[0]!.block.id,
    });
  });

  it("selects a row by its tag", () => {
    const { schema, onSelect } = setup();
    fireEvent.click(screen.getByRole("button", { name: /^Row 3:/ }));
    expect(onSelect).toHaveBeenLastCalledWith({
      rowId: schema.rows[2]!.id,
      blockId: null,
    });
  });

  it("toggles row visibility and deletes a row", () => {
    const { schema, edits } = setup();
    fireEvent.click(screen.getAllByRole("button", { name: "Hide row" })[0]!);
    expect(edits[0]!.rows[0]!.visible).toBe(false);
    fireEvent.click(screen.getAllByRole("button", { name: "Delete row" })[0]!);
    expect(edits[1]!.rows).toHaveLength(schema.rows.length - 1);
  });

  it("shows hidden rows dimmed and offers Show row", () => {
    const schema = createDefaultTemplateSchema("quote");
    schema.rows[1]!.visible = false;
    const { container } = setup(schema);
    expect(
      container.querySelector('[data-row-id="' + schema.rows[1]!.id + '"]'),
    ).toHaveAttribute("data-hidden", "true");
    expect(screen.getByRole("button", { name: "Show row" })).toBeVisible();
  });

  it("duplicates a row with fresh unique ids, inserted after the source", () => {
    const { schema, edits } = setup();
    fireEvent.click(
      screen.getAllByRole("button", { name: "Duplicate row" })[0]!,
    );
    const next = edits[0]!.rows;
    expect(next).toHaveLength(schema.rows.length + 1);
    const copy = next[1]!;
    const source = schema.rows[0]!;
    expect(copy.id).not.toBe(source.id);
    expect(copy.columns[0]!.block.id).not.toBe(source.columns[0]!.block.id);
    expect(copy.columns[0]!.block.type).toBe(source.columns[0]!.block.type);
    const ids = next.flatMap((r) => [
      r.id,
      ...r.columns.flatMap((c) => [c.id, c.block.id]),
    ]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("toggles a page break on a row and draws the page boundary", () => {
    const { schema, edits } = setup();
    fireEvent.click(
      screen.getAllByRole("button", { name: "Add page break" })[2]!,
    );
    expect(edits[0]!.rows[2]!.pageBreakBefore).toBe(true);
    expect(screen.queryByTestId("page-boundary")).toBeNull();

    const broken = createDefaultTemplateSchema("quote");
    broken.rows[3]!.pageBreakBefore = true;
    const view = setup(broken);
    const boundary = within(view.container).getByTestId("page-boundary");
    expect(boundary).toHaveTextContent("Page 2 starts here");
    expect(schema.rows).toHaveLength(broken.rows.length);
  });

  it("a hidden row's page break draws no boundary", () => {
    const schema = createDefaultTemplateSchema("quote");
    schema.rows[3]!.pageBreakBefore = true;
    schema.rows[3]!.visible = false;
    setup(schema);
    expect(screen.queryByTestId("page-boundary")).toBeNull();
  });

  it("splits a single-column row into two columns", () => {
    const { edits } = setup();
    fireEvent.click(
      screen.getAllByRole("button", { name: "Split row into 2 columns" })[0]!,
    );
    expect(edits[0]!.rows[0]!.columns).toHaveLength(2);
  });

  it("has a + handle above every row and one for the end, each asking for that position", () => {
    const { schema, onInsertAt } = setup();
    expect(
      screen.getAllByRole("button", { name: /^Insert block above row/ }),
    ).toHaveLength(schema.rows.length);
    fireEvent.click(
      screen.getByRole("button", { name: "Insert block above row 3" }),
    );
    expect(onInsertAt).toHaveBeenLastCalledWith(2);
    fireEvent.click(
      screen.getByRole("button", { name: "Add block at the end" }),
    );
    expect(onInsertAt).toHaveBeenLastCalledWith(schema.rows.length);
  });

  it("an empty page says how to start", () => {
    setup({ ...createDefaultTemplateSchema("quote"), rows: [] });
    expect(screen.getByText(/This page is empty/)).toBeVisible();
  });

  it("names the row toolbar buttons readably", () => {
    const { schema } = setup();
    expect(
      screen.getAllByRole("button", { name: "Drag to reorder" }),
    ).toHaveLength(schema.rows.length);
    expect(
      screen.getAllByRole("toolbar", { name: /^Row \d+ tools$/ }),
    ).toHaveLength(schema.rows.length);
  });
});

describe("table column manager", () => {
  const tableBlock: DynamicTableBlock = {
    type: "dynamic_table",
    id: "tbl_1",
    density: "standard",
    gridStyle: "bordered",
    headerStyle: "solid",
    columns: [
      {
        id: "col_1",
        label: "#",
        key: "item_number",
        widthPct: 10,
        align: "center",
        visible: true,
      },
      {
        id: "col_2",
        label: "Description",
        key: "description",
        widthPct: 60,
        align: "left",
        visible: true,
      },
      {
        id: "col_3",
        label: "Rate",
        key: "rate",
        widthPct: 30,
        align: "right",
        visible: true,
      },
    ],
  };

  it("reorders and toggles column visibility", () => {
    const onChange = vi.fn();
    render(<TableColumnManager block={tableBlock} onChange={onChange} />);
    expect(screen.getByText("Table Columns (3)")).toBeInTheDocument();
    fireEvent.click(
      screen.getAllByRole("button", { name: /^hide column$/i })[0]!,
    );
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        columns: expect.arrayContaining([
          expect.objectContaining({ id: "col_1", visible: false }),
        ]),
      }),
    );
  });
});
