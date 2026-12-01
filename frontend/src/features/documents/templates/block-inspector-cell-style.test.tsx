/* eslint-disable local/feature-policy -- a document design carries user-chosen cell colours (#RRGGBB) as data */
import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it } from "vitest";
import { stubProseMirrorDom } from "../../../test/prosemirror-dom";
import { chooseOption } from "../../../test/select";
import { BlockInspector, findBlock } from "./block-inspector";
import { newBlock } from "./layout-ops";
import {
  CELL_FILL_PALETTE,
  TEXT_STYLE_PALETTE,
  createDefaultTemplateSchema,
  type CustomTableBlock,
  type DynamicTableBlock,
  type TemplateBlock,
  type TemplateLayoutSchema,
} from "./types/template-schema";

beforeAll(stubProseMirrorDom);

function schemaWith(block: TemplateBlock): TemplateLayoutSchema {
  const base = createDefaultTemplateSchema("quote");
  return {
    ...base,
    rows: [{ id: "r", visible: true, columns: [{ id: "c", widthPct: 100, block }] }],
  };
}
function Harness({ block }: { block: TemplateBlock }) {
  const [schema, setSchema] = useState(schemaWith(block));
  return (
    <div>
      <BlockInspector schema={schema} selectedBlockId={block.id} onChange={setSchema} />
      <output data-testid="json">{JSON.stringify(schema)}</output>
    </div>
  );
}
const current = <B extends TemplateBlock>(id: string) =>
  findBlock(JSON.parse(screen.getByTestId("json").textContent ?? "{}") as TemplateLayoutSchema, id) as B;

const customTable = (): CustomTableBlock => {
  const block = { ...newBlock("custom_table"), id: "t" } as CustomTableBlock;
  // c1 "Item", c2 "Details", c3 "Amount"; rows r1, r2.
  return block;
};
const format = () => screen.getByRole("group", { name: "Cell formatting" });
const button = (name: string) => screen.getByRole("button", { name });

describe("custom table: Cell formatting", () => {
  it("is one named group with every control, and adds no key to an untouched table", () => {
    render(<Harness block={customTable()} />);
    expect(format()).toBeInTheDocument();
    for (const label of [
      "Format",
      "Fill colour",
      "Fill hex colour",
      "Cell text colour",
      "Cell text hex colour",
      "Vertical alignment",
    ])
      expect(screen.getByLabelText(label)).toBeInTheDocument();
    for (const name of [
      "Bold cell text",
      "Italic cell text",
      "Default alignment",
      "Align left",
      "Align centre",
      "Align right",
      "Reset formatting for this selection",
    ])
      expect(button(name)).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Text emphasis" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Cell text alignment" })).toBeInTheDocument();
    // The merge is for one cell only.
    expect(screen.queryByLabelText("Merge across columns")).not.toBeInTheDocument();
    const block = current<CustomTableBlock>("t");
    for (const key of ["cellStyles", "rowStyles", "columnStyles", "tableCellStyle"])
      expect(block).not.toHaveProperty(key);
    expect(button("Reset formatting for this selection")).toBeDisabled();
  });

  it("whole table: each control writes only its own key of tableCellStyle, and Reset removes it", async () => {
    const user = userEvent.setup();
    render(<Harness block={customTable()} />);
    await chooseOption(user, screen.getByLabelText("Fill colour"), "Light blue");
    expect(current<CustomTableBlock>("t").tableCellStyle).toEqual({ fill: CELL_FILL_PALETTE.blue });
    await user.click(button("Bold cell text"));
    await user.click(button("Italic cell text"));
    expect(button("Bold cell text")).toHaveAttribute("aria-pressed", "true");
    expect(current<CustomTableBlock>("t").tableCellStyle).toEqual({
      fill: CELL_FILL_PALETTE.blue,
      bold: true,
      italic: true,
    });
    await user.click(button("Align right"));
    expect(button("Align right")).toHaveAttribute("aria-pressed", "true");
    expect(button("Default alignment")).toHaveAttribute("aria-pressed", "false");
    await chooseOption(user, screen.getByLabelText("Cell text colour"), "Red");
    await chooseOption(user, screen.getByLabelText("Vertical alignment"), "Bottom");
    expect(current<CustomTableBlock>("t").tableCellStyle).toEqual({
      fill: CELL_FILL_PALETTE.blue,
      bold: true,
      italic: true,
      align: "right",
      color: TEXT_STYLE_PALETTE.danger,
      valign: "bottom",
    });
    // Pressing the pressed button again, or choosing the default, clears just that key.
    await user.click(button("Bold cell text"));
    await user.click(button("Default alignment"));
    await chooseOption(user, screen.getByLabelText("Fill colour"), "No fill");
    expect(current<CustomTableBlock>("t").tableCellStyle).toEqual({
      italic: true,
      color: TEXT_STYLE_PALETTE.danger,
      valign: "bottom",
    });
    await user.click(button("Reset formatting for this selection"));
    expect(current<CustomTableBlock>("t")).not.toHaveProperty("tableCellStyle");
  });

  it("a hex colour is written once it is complete, in capitals or not", () => {
    render(<Harness block={customTable()} />);
    fireEvent.change(screen.getByLabelText("Fill hex colour"), { target: { value: "#33" } });
    expect(current<CustomTableBlock>("t")).not.toHaveProperty("tableCellStyle");
    fireEvent.change(screen.getByLabelText("Fill hex colour"), { target: { value: "#336699" } });
    fireEvent.change(screen.getByLabelText("Cell text hex colour"), { target: { value: "#aabbcc" } });
    expect(current<CustomTableBlock>("t").tableCellStyle).toEqual({ fill: "#336699", color: "#AABBCC" });
  });

  it("one column: writes columnStyles under the chosen column's id", async () => {
    const user = userEvent.setup();
    render(<Harness block={customTable()} />);
    await chooseOption(user, screen.getByLabelText("Format"), "One column");
    await chooseOption(user, screen.getByLabelText("Column to format"), "Column 2: Details");
    await user.click(button("Bold cell text"));
    expect(current<CustomTableBlock>("t").columnStyles).toEqual({ c2: { bold: true } });
    expect(current<CustomTableBlock>("t")).not.toHaveProperty("tableCellStyle");
    // Another column keeps its own style.
    await chooseOption(user, screen.getByLabelText("Column to format"), "Column 3: Amount");
    expect(button("Bold cell text")).toHaveAttribute("aria-pressed", "false");
    await user.click(button("Align right"));
    expect(current<CustomTableBlock>("t").columnStyles).toEqual({ c2: { bold: true }, c3: { align: "right" } });
    await user.click(button("Reset formatting for this selection"));
    expect(current<CustomTableBlock>("t").columnStyles).toEqual({ c2: { bold: true } });
  });

  it("one row: writes rowStyles under the chosen row's id", async () => {
    const user = userEvent.setup();
    render(<Harness block={customTable()} />);
    await chooseOption(user, screen.getByLabelText("Format"), "One row");
    await chooseOption(user, screen.getByLabelText("Row to format"), "Row 2");
    await chooseOption(user, screen.getByLabelText("Fill colour"), "Light grey");
    expect(current<CustomTableBlock>("t").rowStyles).toEqual({ r2: { fill: CELL_FILL_PALETTE.grey } });
    await user.click(button("Reset formatting for this selection"));
    expect(current<CustomTableBlock>("t")).not.toHaveProperty("rowStyles");
  });

  it("one cell: writes cellStyles[row][column], with a merge limited to the columns on its right", async () => {
    const user = userEvent.setup();
    render(<Harness block={customTable()} />);
    await chooseOption(user, screen.getByLabelText("Format"), "One cell");
    await chooseOption(user, screen.getByLabelText("Column to format"), "Column 2: Details");
    await chooseOption(user, screen.getByLabelText("Row to format"), "Row 2");
    await user.click(button("Italic cell text"));
    const merge = screen.getByLabelText("Merge across columns");
    // Details is the second of three columns: at most 2 columns wide.
    expect(merge).toHaveAttribute("aria-describedby");
    fireEvent.change(merge, { target: { value: "3" } });
    expect(current<CustomTableBlock>("t").cellStyles).toEqual({ r2: { c2: { italic: true } } });
    fireEvent.change(merge, { target: { value: "2" } });
    expect(current<CustomTableBlock>("t").cellStyles).toEqual({ r2: { c2: { italic: true, colSpan: 2 } } });
    fireEvent.change(merge, { target: { value: "1" } });
    expect(current<CustomTableBlock>("t").cellStyles).toEqual({ r2: { c2: { italic: true } } });
    await user.click(button("Reset formatting for this selection"));
    // The row map goes with its last cell.
    expect(current<CustomTableBlock>("t")).not.toHaveProperty("cellStyles");
  });

  it("removing a column or a row takes its formatting with it, and leaves the rest", async () => {
    const user = userEvent.setup();
    const block = customTable();
    block.columnStyles = { c2: { bold: true }, c3: { align: "right" } };
    block.rowStyles = { r1: { italic: true }, r2: { italic: true } };
    block.cellStyles = { r1: { c2: { fill: "#FFCC00" }, c3: { bold: true } }, r2: { c2: { bold: true } } };
    render(<Harness block={block} />);
    await user.click(button("Remove column 2"));
    let now = current<CustomTableBlock>("t");
    expect(now.columns.map((c) => c.id)).toEqual(["c1", "c3"]);
    expect(now.columnStyles).toEqual({ c3: { align: "right" } });
    // r2 only had a style on the removed column, so its cell map is gone.
    expect(now.cellStyles).toEqual({ r1: { c3: { bold: true } } });
    expect(now.rowStyles).toEqual({ r1: { italic: true }, r2: { italic: true } });
    await user.click(screen.getByTestId("edit-custom-table-rows"));
    await user.click(await screen.findByRole("button", { name: "Remove row 1" }));
    now = current<CustomTableBlock>("t");
    expect(now.rows.map((r) => r.id)).toEqual(["r2"]);
    expect(now.rowStyles).toEqual({ r2: { italic: true } });
    expect(now).not.toHaveProperty("cellStyles");
    expect(now.columnStyles).toEqual({ c3: { align: "right" } });
  });

  it("removing a column or row that has no formatting adds no keys", async () => {
    const user = userEvent.setup();
    render(<Harness block={customTable()} />);
    await user.click(button("Remove column 2"));
    const now = current<CustomTableBlock>("t");
    for (const key of ["cellStyles", "rowStyles", "columnStyles", "tableCellStyle"])
      expect(now).not.toHaveProperty(key);
  });

  it("a scope whose column was removed falls back to the first column", async () => {
    const user = userEvent.setup();
    render(<Harness block={customTable()} />);
    await chooseOption(user, screen.getByLabelText("Format"), "One column");
    await chooseOption(user, screen.getByLabelText("Column to format"), "Column 3: Amount");
    await user.click(button("Remove column 3"));
    await user.click(button("Bold cell text"));
    expect(current<CustomTableBlock>("t").columnStyles).toEqual({ c1: { bold: true } });
  });
});

describe("dynamic table: Column formatting", () => {
  const dynamic = (): DynamicTableBlock => {
    const block = { ...newBlock("dynamic_table"), id: "t" } as DynamicTableBlock;
    return block;
  };

  it("has a column select and no vertical alignment, merge or whole-table scope", () => {
    render(<Harness block={dynamic()} />);
    const group = screen.getByRole("group", { name: "Column formatting" });
    expect(group).toBeInTheDocument();
    expect(screen.getByLabelText("Column to format")).toBeInTheDocument();
    expect(screen.queryByLabelText("Vertical alignment")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Merge across columns")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Format")).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Cell formatting" })).not.toBeInTheDocument();
    expect(current<DynamicTableBlock>("t")).not.toHaveProperty("columnStyles");
  });

  it("writes columnStyles under the chosen column's id and resets it", async () => {
    const user = userEvent.setup();
    const block = dynamic();
    render(<Harness block={block} />);
    const second = block.columns[1]!;
    await chooseOption(
      user,
      screen.getByLabelText("Column to format"),
      `Column 2: ${second.header?.trim() || second.label}`,
    );
    await chooseOption(user, screen.getByLabelText("Fill colour"), "Light amber");
    await user.click(button("Bold cell text"));
    await user.click(button("Align centre"));
    expect(current<DynamicTableBlock>("t").columnStyles).toEqual({
      [second.id]: { fill: CELL_FILL_PALETTE.amber, bold: true, align: "center" },
    });
    await user.click(button("Reset formatting for this column"));
    expect(current<DynamicTableBlock>("t")).not.toHaveProperty("columnStyles");
  });
});
