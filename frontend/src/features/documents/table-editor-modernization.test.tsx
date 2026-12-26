import { useState } from "react";
import { test, expect, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { customTable, type CustomTable } from "../../domain/custom-table";
import { DocumentTableEditor } from "./table-editor";
import {
  chooseOption,
  optionLabels,
  searchAndChoose,
  shownOption,
} from "../../test/select";
function Harness({ disabled = false }: { disabled?: boolean }) {
  const [table, setTable] = useState<CustomTable>(
    customTable({
      headers: ["Scope of work\nGround floor", "Quantity", "Amount"],
      rows: [
        ["Build", "2", "10"],
        ["Build", "3", "15"],
        ["Other", "4", "20"],
      ],
      amountColumnIndex: 2,
      quantityColumnIndex: 1,
      columnWidths: [220, 75, 125],
    }),
  );
  return (
    <>
      <DocumentTableEditor
        table={table}
        currency="USD"
        onChange={setTable}
        disabled={disabled}
      />
      <output data-testid="state">{JSON.stringify(table)}</output>
    </>
  );
}
const state = () => JSON.parse(screen.getByTestId("state").textContent!);
test("multiline headers and fit controls preserve saved dimensions", async () => {
  const user = userEvent.setup();
  render(<Harness />);
  expect(screen.getByLabelText("Column 1 header").tagName).toBe("TEXTAREA");
  expect(screen.getByRole("button", { name: "Fit width" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await user.click(screen.getByRole("button", { name: "Fit content" }));
  await user.click(screen.getByRole("button", { name: "Fit width" }));
  expect(state().columnWidths).toEqual([220, 75, 125]);
});
test("column menu merges equal values, undo restores them and redo reapplies", async () => {
  const user = userEvent.setup();
  render(<Harness />);
  await user.click(screen.getByRole("button", { name: "Column 1 options" }));
  await user.click(
    screen.getByRole("menuitem", {
      name: "Auto merge consecutive equal cells",
    }),
  );
  expect(state().rows[1][0]).toBe("^^");
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(state().rows[1][0]).toBe("Build");
  await user.click(screen.getByRole("button", { name: "Redo" }));
  expect(state().rows[1][0]).toBe("^^");
});
test("shift selection merges only the chosen column and rejects distinct data", async () => {
  const user = userEvent.setup();
  render(<Harness />);
  await user.click(screen.getByLabelText("Row 1 Scope of work Ground floor"));
  fireEvent.click(screen.getByLabelText("Row 3 Scope of work Ground floor"), {
    shiftKey: true,
  });
  expect(screen.getByText(/Rows 1–3 selected in column 1/)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Column 1 options" }));
  await user.click(
    screen.getByRole("menuitem", {
      name: "Merge selected rows in this column",
    }),
  );
  expect(screen.getByRole("alert")).toHaveTextContent(/distinct|different/i);
  expect(state().rows.map((r: string[]) => r[0])).toEqual([
    "Build",
    "Build",
    "Other",
  ]);
});
test("financial columns cannot merge and expansion restores focus on Escape", async () => {
  const user = userEvent.setup();
  render(<Harness />);
  await user.click(screen.getByRole("button", { name: "Column 2 options" }));
  expect(
    screen.getByRole("menuitem", {
      name: "Auto merge consecutive equal cells",
    }),
  ).toHaveAttribute("data-disabled");
  await user.keyboard("{Escape}");
  const expand = screen.getByRole("button", { name: "Expand table" });
  await user.click(expand);
  expect(
    screen.getByRole("dialog", { name: "Expanded document table" }),
  ).toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(
    screen.queryByRole("dialog", { name: "Expanded document table" }),
  ).not.toBeInTheDocument();
  expect(expand).toHaveFocus();
});
test("keyboard row range selection merges and unmerges without changing other columns", async () => {
  const user = userEvent.setup();
  render(<Harness />);
  await user.click(screen.getByLabelText("Row 1 Scope of work Ground floor"));
  await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
  expect(screen.getByText(/Rows 1–2 selected in column 1/)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Column 1 options" }));
  await user.click(
    screen.getByRole("menuitem", {
      name: "Merge selected rows in this column",
    }),
  );
  expect(state().rows).toEqual([
    ["Build", "2", "10"],
    ["^^", "3", "15"],
    ["Other", "4", "20"],
  ]);
  await user.click(screen.getByRole("button", { name: "Column 1 options" }));
  await user.click(
    screen.getByRole("menuitem", {
      name: "Unmerge selected rows in this column",
    }),
  );
  expect(state().rows[1]).toEqual(["Build", "3", "15"]);
});
test("table keyboard history leaves native text undo alone and disabled grids cannot mutate", async () => {
  const user = userEvent.setup();
  const view = render(<Harness />);
  await user.click(screen.getByRole("button", { name: "Add row" }));
  expect(state().rows).toHaveLength(4);
  const cell = screen.getByLabelText("Row 1 Scope of work Ground floor");
  fireEvent.keyDown(cell, { key: "z", ctrlKey: true });
  expect(state().rows).toHaveLength(4);
  const grid = screen.getByRole("region", { name: "Editable document table" });
  grid.focus();
  fireEvent.keyDown(grid, { key: "z", ctrlKey: true });
  expect(state().rows).toHaveLength(3);
  fireEvent.keyDown(grid, { key: "z", ctrlKey: true, shiftKey: true });
  expect(state().rows).toHaveLength(4);
  view.unmount();
  render(<Harness disabled />);
  expect(
    screen.getByRole("button", { name: "Column 1 options" }),
  ).toBeDisabled();
  expect(screen.getByRole("button", { name: "Row 1 options" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
  const slider = screen.getByRole("slider", { name: "Resize column 1" });
  fireEvent.keyDown(slider, { key: "ArrowRight" });
  expect(state().columnWidths).toEqual([220, 75, 125]);
});
test("expanded table traps keyboard focus and closing a menu keeps it expanded", async () => {
  const user = userEvent.setup();
  render(<Harness />);
  await user.click(screen.getByRole("button", { name: "Expand table" }));
  const label = screen.getByLabelText("Table label");
  label.focus();
  await user.keyboard("{Shift>}{Tab}{/Shift}");
  expect(screen.getByRole("button", { name: "Add heading row" })).toHaveFocus();
  await user.keyboard("{Tab}");
  expect(label).toHaveFocus();
  await user.click(screen.getByRole("button", { name: "Column 1 options" }));
  await user.keyboard("{Escape}");
  expect(
    screen.getByRole("dialog", { name: "Expanded document table" }),
  ).toBeInTheDocument();
});

test("unmerging a selected group leaves unrelated column groups intact", async () => {
  const user = userEvent.setup();
  function Groups() {
    const [table, setTable] = useState<CustomTable>(
      customTable({
        headers: ["Scope"],
        rows: [["A"], ["^^"], ["B"], ["^^"], ["C"]],
      }),
    );
    return (
      <>
        <DocumentTableEditor table={table} currency="USD" onChange={setTable} />
        <output data-testid="state">{JSON.stringify(table)}</output>
      </>
    );
  }
  render(<Groups />);
  await user.click(screen.getByLabelText("Row 1 Scope"));
  fireEvent.click(screen.getByLabelText("Row 1 Scope"), { shiftKey: true });
  await user.click(screen.getByRole("button", { name: "Column 1 options" }));
  await user.click(
    screen.getByRole("menuitem", {
      name: "Unmerge selected rows in this column",
    }),
  );
  expect(state().rows).toEqual([["A"], ["A"], ["B"], ["^^"], ["C"]]);
});
test("keyboard range selection crosses merged groups without sticking on hidden cells", async () => {
  const user = userEvent.setup();
  const table = customTable({
    headers: ["Scope"],
    rows: [["A"], ["^^"], ["A"], ["^^"], ["C"]],
  });
  render(
    <DocumentTableEditor table={table} currency="USD" onChange={() => {}} />,
  );
  await user.click(screen.getByLabelText("Row 1 Scope"));
  await user.keyboard("{Shift>}{ArrowDown}{ArrowDown}{/Shift}");
  expect(screen.getByText(/Rows 1–5 selected in column 1/)).toBeInTheDocument();
  expect(screen.getByLabelText("Row 5 Scope")).toHaveFocus();
});
test("external table replacement invalidates undo before it can overwrite the replacement", async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  const first = customTable({ headers: ["Scope"], rows: [["A"]] });
  function Controlled({ external }: { external?: CustomTable }) {
    const [current, setCurrent] = useState(first);
    return (
      <DocumentTableEditor
        table={external ?? current}
        currency="USD"
        onChange={(next) => {
          onChange(next);
          setCurrent(next);
        }}
      />
    );
  }
  const view = render(<Controlled />);
  await user.click(screen.getByRole("button", { name: "Add row" }));
  const edited = onChange.mock.calls[0]![0] as CustomTable;
  expect(screen.getByRole("button", { name: "Undo" })).toBeEnabled();
  const replacement = customTable({ headers: ["Other"], rows: [["B"]] });
  view.rerender(<Controlled external={replacement} />);
  expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(onChange).toHaveBeenCalledTimes(1);
  view.rerender(<Controlled external={edited} />);
  expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
});
test("legacy horizontal merges have a safe split path that preserves heading rows and financial values", async () => {
  const user = userEvent.setup();
  function Legacy() {
    const [table, setTable] = useState<CustomTable>(
      customTable({
        headers: ["Scope", "Type", "Amount"],
        rows: [
          ["Work", "<<", "10"],
          ["Section", "<<", "<<"],
        ],
        amountColumnIndex: 2,
      }),
    );
    return (
      <>
        <DocumentTableEditor table={table} currency="USD" onChange={setTable} />
        <output data-testid="state">{JSON.stringify(table)}</output>
      </>
    );
  }
  render(<Legacy />);
  await user.click(screen.getByRole("button", { name: "Column 2 options" }));
  await user.click(
    screen.getByRole("menuitem", { name: "Remove Type column" }),
  );
  expect(screen.getByRole("alert")).toHaveTextContent(/horizontal/i);
  await user.click(screen.getByRole("button", { name: "Column 2 options" }));
  await user.click(
    screen.getByRole("menuitem", {
      name: "Split horizontal merges in this column",
    }),
  );
  expect(state().rows).toEqual([
    ["Work", "", "10"],
    ["Section", "<<", "<<"],
  ]);
  await user.click(screen.getByRole("button", { name: "Column 2 options" }));
  await user.click(
    screen.getByRole("menuitem", { name: "Remove Type column" }),
  );
  expect(state().rows).toEqual([
    ["Work", "10"],
    ["Section", "<<"],
  ]);
  expect(state().amountColumnIndex).toBe(1);
});
test("quiet toolbar keeps icon actions named and keyboard help inside a toolbar popover", async () => {
  const user = userEvent.setup();
  const onSubmit = vi.fn((event: { preventDefault: () => void }) =>
    event.preventDefault(),
  );
  render(
    <form onSubmit={onSubmit}>
      <Harness />
    </form>,
  );
  for (const name of ["Undo", "Redo", "Expand table"]) {
    const action = screen.getByRole("button", { name });
    expect(action).toHaveAttribute("title", name);
    expect(action.textContent).toBe("");
  }
  // Full-width <details> strip is removed.
  expect(document.querySelector("details.document-table-shortcuts")).toBeNull();
  const hideHeaders = screen.getByRole("button", {
    name: "Hide Headers in PDF",
  });
  const shortcuts = screen.getByRole("button", {
    name: "Keyboard shortcuts",
  });
  expect(shortcuts).toHaveAttribute("type", "button");
  expect(shortcuts).toHaveTextContent("Shortcuts");
  expect(shortcuts).toHaveAttribute("aria-expanded", "false");
  expect(
    hideHeaders.compareDocumentPosition(shortcuts) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();

  await user.click(shortcuts);
  expect(onSubmit).not.toHaveBeenCalled();
  expect(shortcuts).toHaveAttribute("aria-expanded", "true");
  const popover = screen.getByRole("region", { name: "Keyboard shortcuts" });
  expect(popover).toHaveTextContent(/Tab or Enter moves between cells/i);
  expect(popover).toHaveTextContent(/Ctrl\/Cmd\+Z to undo/i);

  await user.keyboard("{Escape}");
  expect(
    screen.queryByRole("region", { name: "Keyboard shortcuts" }),
  ).toBeNull();
  expect(shortcuts).toHaveAttribute("aria-expanded", "false");
  expect(shortcuts).toHaveFocus();

  // Representative existing table shortcut behavior (grid focus + Ctrl+Z undo) still works.
  await user.click(screen.getByRole("button", { name: "Column 1 options" }));
  await user.click(
    screen.getByRole("menuitem", {
      name: "Auto merge consecutive equal cells",
    }),
  );
  expect(state().rows[1][0]).toBe("^^");
  const grid = screen.getByRole("region", { name: "Editable document table" });
  grid.focus();
  fireEvent.keyDown(grid, { key: "z", ctrlKey: true });
  expect(state().rows[1][0]).toBe("Build");

  await user.click(screen.getByRole("button", { name: "Fit content" }));
  expect(screen.getByRole("button", { name: "Fit content" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});
test("table density is a searchable select that keeps its value semantics", async () => {
  const user = userEvent.setup();
  render(<Harness />);
  const density = screen.getByRole("combobox", { name: "Table density" });
  expect(shownOption(density)).toBe("Compact");
  expect(await optionLabels(user, density)).toEqual([
    "Document",
    "Compact",
    "Comfortable",
  ]);
  await searchAndChoose(user, density, "comf", "Comfortable");
  expect(shownOption(density)).toBe("Comfortable");
  expect(document.querySelector("[data-density]")).toHaveAttribute(
    "data-density",
    "comfortable",
  );
});
test("column settings use searchable selects for template, column roles and orientation", async () => {
  const user = userEvent.setup();
  render(<Harness />);
  await user.click(screen.getByRole("button", { name: "Columns & Settings" }));

  const quantity = await screen.findByRole("combobox", {
    name: "Quantity column",
  });
  // The value is the column index; the option label is the header text.
  expect(shownOption(quantity)).toBe("Quantity");
  // Open the list (no Escape here: inside this dialog Escape would close the dialog first).
  await user.click(quantity);
  expect(
    within(await screen.findByRole("listbox"))
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["None", "Scope of work\nGround floor", "Quantity", "Amount"]);
  await user.click(screen.getByRole("option", { name: "None" }));
  expect(state().quantityColumnIndex).toBeNull();
  await chooseOption(user, quantity, "Amount");
  expect(state().quantityColumnIndex).toBe(2);

  const orientation = screen.getByRole("combobox", { name: "PDF Orientation" });
  expect(shownOption(orientation)).toBe("Automatic");
  await chooseOption(user, orientation, "Landscape");
  expect(state().orientation).toBe("landscape");
  await chooseOption(user, orientation, "Automatic");
  expect(state().orientation).toBeNull();

  const template = screen.getByRole("combobox", { name: "Column Template" });
  await searchAndChoose(user, template, "simple", /^Simple/);
  expect(state().headers).toEqual(["#", "Item description", "Amount"]);
  expect(state().quantityColumnIndex).toBeNull();
});
