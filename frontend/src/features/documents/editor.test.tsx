import { test, expect } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { defaultTable, type CustomTable } from "../../domain/custom-table";
import { DocumentTableEditor } from "./table-editor";
function Harness() {
  const [table, setTable] = useState<CustomTable>(defaultTable());
  return (
    <>
      <DocumentTableEditor table={table} currency="USD" onChange={setTable} />
      <output data-testid="state">{JSON.stringify(table)}</output>
    </>
  );
}
const state = () => JSON.parse(screen.getByTestId("state").textContent!);
test("real grid edits, pastes into rows, skips computed amounts and navigates with Tab and Enter", async () => {
  const user = userEvent.setup();
  render(<Harness />);
  const cell = screen.getByLabelText("Row 1 Item description");
  await user.type(cell, "Work");
  fireEvent.paste(cell, {
    clipboardData: { getData: () => "Build\t2\t3\t999\nMore\t4\t5\t777" },
  });
  expect(state().rows[0]).toEqual(["", "Build", "2", "3", ""]);
  expect(state().rows[1]).toEqual(["", "More", "4", "5", ""]);
  cell.focus();
  await user.keyboard("{Tab}");
  expect(screen.getByLabelText("Row 1 Quantity")).toHaveFocus();
  await user.keyboard("{Enter}");
  expect(screen.getByLabelText("Row 2 Quantity")).toHaveFocus();
});
test("configuration remaps columns, heading rows and keyboard resizing", async () => {
  const user = userEvent.setup();
  render(<Harness />);
  await user.click(screen.getByRole("button", { name: "Column 3 options" }));
  await user.click(
    screen.getByRole("menuitem", { name: "Move Quantity left" }),
  );
  expect(state().quantityColumnIndex).toBe(1);
  await user.click(screen.getByRole("button", { name: "Column 2 options" }));
  await user.click(
    screen.getByRole("menuitem", { name: "Remove Quantity column" }),
  );
  expect(state().quantityColumnIndex).toBeNull();
  await user.click(screen.getByRole("button", { name: "Add column" }));
  expect(state().rows[0]).toHaveLength(5);
  await user.click(screen.getByRole("button", { name: "Row 1 options" }));
  await user.click(
    screen.getByRole("menuitem", { name: "Convert to heading" }),
  );
  expect(state().rows[0].slice(1)).toEqual(["<<", "<<", "<<", "<<"]);
  const resize = screen.getByRole("slider", { name: "Resize column 1" });
  resize.focus();
  await user.keyboard("{ArrowRight}");
  expect(state().columnWidths[0]).toBe(65);
});
test("Shift Enter retains a line break and Enter during composition does not navigate", async () => {
  const user = userEvent.setup();
  render(<Harness />);
  const cell = screen.getByLabelText("Row 1 Item description");
  await user.type(cell, "First");
  await user.keyboard("{Shift>}{Enter}{/Shift}Second");
  expect(state().rows[0][1]).toBe("First\nSecond");
  fireEvent.keyDown(cell, { key: "Enter", isComposing: true });
  expect(cell).toHaveFocus();
});
test("inserting and duplicating resized rows keeps content paired with its original height", async () => {
  const user = userEvent.setup();
  function Resized() {
    const [table, setTable] = useState<CustomTable>({
      ...defaultTable(),
      rows: [
        ["1", "First", "1", "2", ""],
        ["2", "Second", "1", "3", ""],
      ],
      rowHeights: [70, 110],
    });
    return (
      <>
        <DocumentTableEditor table={table} currency="USD" onChange={setTable} />
        <output data-testid="state">{JSON.stringify(table)}</output>
      </>
    );
  }
  render(<Resized />);
  await user.click(screen.getByRole("button", { name: "Row 2 options" }));
  await user.click(
    screen.getByRole("menuitem", { name: "Insert above row 2" }),
  );
  expect(state().rows.map((row: string[]) => row[1])).toEqual([
    "First",
    "",
    "Second",
  ]);
  expect(state().rowHeights).toEqual([70, 40, 110]);
  await user.click(screen.getByRole("button", { name: "Row 3 options" }));
  await user.click(screen.getByRole("menuitem", { name: "Duplicate row 3" }));
  expect(state().rows.map((row: string[]) => row[1])).toEqual([
    "First",
    "",
    "Second",
    "Second",
  ]);
  expect(state().rowHeights).toEqual([70, 40, 110, 110]);
});
