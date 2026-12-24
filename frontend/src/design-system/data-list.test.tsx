import { useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ColumnDef, RowSelectionState } from "@tanstack/react-table";
import { BulkActionBar } from "./bulk-action-bar";
import { Button } from "./controls";
import { DataTable, selectionColumn, type DataTableProps } from "./data-table";
import { FilterChips, ListHeader } from "./list-header";
import { AdvancedFilterSection, ListingPanel } from "./operational-columns";
import { RowActions } from "./row-actions";
import { chooseOption, optionLabels, shownOption } from "../test/select";

type Row = { id: string; name: string; amount: number; note: string };
const rows: Row[] = [
  { id: "1", name: "Cedar", amount: 30, note: "n1" },
  { id: "2", name: "Birch", amount: 20, note: "n2" },
  { id: "3", name: "Alder", amount: 10, note: "n3" },
];
const columns: ColumnDef<Row>[] = [
  { accessorKey: "name", header: "Name" },
  {
    accessorKey: "amount",
    header: "Amount",
    meta: { align: "right", mobileLabel: "Total" },
  },
  { accessorKey: "note", header: "Note" },
];
type Extra = Partial<Omit<DataTableProps<Row>, "mode">> & { pageSize?: number };
const table = (props: Extra = {}) => (
  <DataTable<Row>
    mode="client"
    label="trees"
    data={rows}
    columns={columns}
    getRowId={(row) => row.id}
    {...props}
  />
);

/** The element carrying the table's variant classes (the wrapper has no landmark name of its own). */
const wrapper = () => screen.getByRole("table", { name: "trees" }).closest("section");

describe("DataTable list additions", () => {
  it("keeps the default variant unchanged: search, rows per page and pager", () => {
    render(table());
    expect(screen.getByRole("searchbox")).toBeInTheDocument();
    expect(screen.getByLabelText("Rows per page")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next page" })).toBeDisabled();
    expect(wrapper()).toHaveClass(
      "data-table-sticky",
    );
  });

  it("does not name the table wrapper, so a panel or tile titled the same stays the only landmark with that name", () => {
    render(
      <section aria-label="trees">
        {table()}
      </section>,
    );
    expect(screen.getAllByRole("region", { name: "trees" })).toHaveLength(1);
    // The table is still reachable by name: its scroll region and its caption.
    expect(screen.getByRole("region", { name: "trees table" })).toBeVisible();
    expect(screen.getByRole("table", { name: "trees" })).toBeVisible();
  });

  it("changes the page size through the Rows per page dropdown", async () => {
    const user = userEvent.setup();
    render(table({ pageSize: 2 }));
    const control = screen.getByLabelText("Rows per page");
    expect(shownOption(control)).toBe("2");
    expect(screen.getByText("1–2 of 3")).toBeInTheDocument();
    expect(await optionLabels(user, control)).toEqual(["2", "10", "20", "50"]);
    await chooseOption(user, control, "10");
    expect(shownOption(screen.getByLabelText("Rows per page"))).toBe("10");
    expect(screen.getByText("1–3 of 3")).toBeInTheDocument();
  });

  it("embedded variant drops search and rows-per-page and shows the pager only with several pages", async () => {
    const user = userEvent.setup();
    const { unmount } = render(table({ variant: "embedded" }));
    expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Rows per page")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Next page" }),
    ).not.toBeInTheDocument();
    expect(wrapper()).not.toHaveClass("data-table-sticky");
    unmount();
    render(table({ variant: "embedded", pageSize: 2 }));
    await user.click(screen.getByRole("button", { name: "Next page" }));
    expect(screen.getByText("3–3 of 3")).toBeInTheDocument();
    expect(screen.queryByLabelText("Rows per page")).not.toBeInTheDocument();
  });

  it("renders the filtered empty state with a Clear filters action", async () => {
    const user = userEvent.setup();
    const onResetFilters = vi.fn();
    render(table({ data: [], isFiltered: true, onResetFilters }));
    expect(screen.getByText("No matching results")).toBeInTheDocument();
    expect(screen.queryByText("No trees yet")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(onResetFilters).toHaveBeenCalledTimes(1);
  });

  it("treats a search term as filtered and offers Clear filters", async () => {
    const user = userEvent.setup();
    render(table());
    await user.type(screen.getByRole("searchbox"), "zzz");
    expect(screen.getByText("No matching results")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByRole("searchbox")).toHaveValue("");
    expect(screen.getByText("Cedar")).toBeInTheDocument();
  });

  it("shows a first-use empty state with overrides and the CTA", () => {
    render(
      table({
        data: [],
        emptyTitle: "Add your first tree",
        emptyDescription: "Trees you plant appear here.",
        emptyAction: <button>Plant tree</button>,
      }),
    );
    expect(screen.getByText("Add your first tree")).toBeInTheDocument();
    expect(screen.getByText("Trees you plant appear here.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Plant tree" })).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Clear filters" }),
    ).not.toBeInTheDocument();
  });

  it("announces a result count with the sort description", async () => {
    const user = userEvent.setup();
    render(table({ resultCount: true, itemLabel: ["tree", "trees"] }));
    const line = screen.getByText("3 trees");
    expect(line).toHaveAttribute("aria-live", "polite");
    await user.click(screen.getByRole("button", { name: "Sort by Name" }));
    expect(
      screen.getByText("3 trees · Sorted by Name (ascending)"),
    ).toBeInTheDocument();
  });

  it("toggles density through the optional control", async () => {
    const user = userEvent.setup();
    render(table({ showDensityToggle: true }));
    const region = wrapper();
    const toggle = screen.getByRole("button", { name: "Comfortable rows" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(region).toHaveClass("data-table-comfortable");
  });

  it("honours a controlled density", () => {
    render(table({ density: "comfortable" }));
    expect(wrapper()).toHaveClass(
      "data-table-comfortable",
    );
  });

  it("labels cells for card mode from mobileLabel, falling back to the header text", () => {
    render(table());
    const cells = within(screen.getAllByRole("row")[1]!).getAllByRole("cell");
    expect(cells.map((cell) => cell.getAttribute("data-label"))).toEqual([
      "Name",
      "Total",
      "Note",
    ]);
    expect(wrapper()).toHaveClass(
      "data-table-cards",
    );
    expect(screen.getAllByRole("columnheader")).toHaveLength(3);
  });

  it("can opt out of card mode", () => {
    render(table({ mobileCards: false }));
    expect(wrapper()).not.toHaveClass(
      "data-table-cards",
    );
  });

  it("applies defaultColumnVisibility and keeps the chooser opt-in", async () => {
    const user = userEvent.setup();
    render(
      table({
        showColumnVisibility: true,
        defaultColumnVisibility: { note: false },
      }),
    );
    expect(
      screen.queryByRole("columnheader", { name: "Note" }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByText("Columns"));
    await user.click(screen.getByRole("checkbox", { name: "Note" }));
    expect(
      screen.getByRole("columnheader", { name: "Note" }),
    ).toBeInTheDocument();
  });

  it("limits the sticky scroll container with maxBodyHeight", () => {
    const { container } = render(table({ maxBodyHeight: 240 }));
    const scroll = container.querySelector<HTMLElement>(".table-scroll");
    expect(scroll?.style.getPropertyValue("--table-body-max-height")).toBe(
      "240px",
    );
  });

  it("renders bulk actions for selected ids and clears the selection", async () => {
    const user = userEvent.setup();
    const onBulk = vi.fn();
    function Example() {
      const [selection, setSelection] = useState<RowSelectionState>({});
      return table({
        columns: [selectionColumn<Row>((row) => row.name), ...columns],
        rowSelection: selection,
        onRowSelectionChange: setSelection,
        bulkActions: (ids) => (
          <button onClick={() => onBulk(ids)}>Archive</button>
        ),
      });
    }
    render(<Example />);
    expect(
      screen.queryByRole("region", { name: "Bulk actions" }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: "Select Cedar" }));
    await user.click(screen.getByRole("checkbox", { name: "Select Alder" }));
    const bar = screen.getByRole("region", { name: "Bulk actions" });
    expect(within(bar).getByText("2 selected")).toHaveAttribute(
      "aria-live",
      "polite",
    );
    await user.click(within(bar).getByRole("button", { name: "Archive" }));
    expect(onBulk).toHaveBeenCalledWith(["1", "3"]);
    await user.click(
      within(bar).getByRole("button", { name: "Clear selection" }),
    );
    expect(
      screen.queryByRole("region", { name: "Bulk actions" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("checkbox", { name: "Select Cedar" }),
    ).not.toBeChecked();
  });
});

describe("BulkActionBar", () => {
  it("renders nothing without a selection", () => {
    const { container } = render(<BulkActionBar count={0} onClear={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("RowActions", () => {
  it("labels the kebab with its subject and places destructive items last after a separator", async () => {
    const user = userEvent.setup();
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    render(
      <RowActions
        subject="Acme Ltd"
        items={[
          { label: "Delete", destructive: true, onSelect: onDelete },
          { label: "Edit", onSelect: onEdit },
          { label: "Duplicate", onSelect: vi.fn() },
        ]}
      />,
    );
    await user.click(
      screen.getByRole("button", { name: "Actions for Acme Ltd" }),
    );
    const menu = screen.getByRole("menu");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["Edit", "Duplicate", "Delete"]);
    expect(within(menu).getAllByRole("separator")).toHaveLength(1);
    await user.click(within(menu).getByRole("menuitem", { name: "Edit" }));
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("runs one inline primary action and keeps the subject in its name", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <RowActions
        subject="Acme Ltd"
        primary={{ label: "Edit", onSelect }}
        items={[{ label: "Delete", destructive: true, onSelect: vi.fn() }]}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Edit Acme Ltd" }));
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("exposes why an item is disabled and does not run it", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <RowActions
        subject="Last owner"
        items={[
          {
            label: "Remove member",
            destructive: true,
            disabled: true,
            disabledReason: "An organization needs at least one owner.",
            onSelect,
          },
        ]}
      />,
    );
    await user.click(
      screen.getByRole("button", { name: "Actions for Last owner" }),
    );
    const item = screen.getByRole("menuitem", { name: "Remove member" });
    expect(item).toHaveAttribute("aria-disabled", "true");
    expect(item).toHaveAccessibleDescription(
      "An organization needs at least one owner.",
    );
    expect(
      screen.getByText("An organization needs at least one owner."),
    ).toBeVisible();
    await user.click(item);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("describes a disabled primary action", () => {
    render(
      <RowActions
        subject="INV-1"
        primary={{
          label: "Send",
          onSelect: vi.fn(),
          disabled: true,
          disabledReason: "Void invoices cannot be sent.",
        }}
      />,
    );
    const send = screen.getByRole("button", { name: "Send INV-1" });
    expect(send).toBeDisabled();
    expect(send).toHaveAccessibleDescription("Void invoices cannot be sent.");
  });

  it("renders link actions for routes", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <RowActions
          subject="Acme Ltd"
          primary={{ label: "Open", href: "/clients/1" }}
          items={[{ label: "Statement", href: "/clients/1/statement" }]}
        />
      </MemoryRouter>,
    );
    expect(screen.getByRole("link", { name: "Open Acme Ltd" })).toHaveAttribute(
      "href",
      "/clients/1",
    );
    await user.click(
      screen.getByRole("button", { name: "Actions for Acme Ltd" }),
    );
    expect(screen.getByRole("menuitem", { name: "Statement" })).toHaveAttribute(
      "href",
      "/clients/1/statement",
    );
  });
});

describe("ListHeader and FilterChips", () => {
  it("switches list views, shows the count and removes chips", async () => {
    const user = userEvent.setup();
    const onViewChange = vi.fn();
    const onRemove = vi.fn();
    const onClear = vi.fn();
    render(
      <ListHeader
        objectLabel="Invoices"
        title="All invoices"
        views={[
          { id: "all", label: "All invoices" },
          { id: "open", label: "Open" },
        ]}
        activeView="all"
        onViewChange={onViewChange}
        primaryAction={<button>New invoice</button>}
        resultCount="42 items · Sorted by Date"
        chips={[
          { id: "status", label: "Status: Open", onRemove },
          { id: "client", label: "Client: Acme", onRemove: vi.fn() },
        ]}
        onClearChips={onClear}
      />,
    );
    expect(
      screen.getByRole("heading", { level: 2, name: "All invoices" }),
    ).toBeInTheDocument();
    expect(screen.getByText("42 items · Sorted by Date")).toHaveAttribute(
      "aria-live",
      "polite",
    );
    await chooseOption(
      user,
      screen.getByRole("combobox", { name: "Invoices list view" }),
      "Open",
    );
    expect(onViewChange).toHaveBeenCalledWith("open");
    const chips = screen.getByRole("list", { name: "Active filters" });
    expect(within(chips).getAllByRole("listitem")).toHaveLength(2);
    await user.click(
      screen.getByRole("button", { name: "Remove filter Status: Open" }),
    );
    expect(onRemove).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Clear all" }));
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it("renders no chip list when nothing is filtered", () => {
    const { container } = render(
      <FilterChips chips={[]} onClearAll={vi.fn()} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe("Operational Filters and Table options", () => {
  it("seeds AdvancedFilterSection on open, respects manual toggles across rerenders, and reinitializes on reopen", async () => {
    const user = userEvent.setup();
    function Harness({ active }: { active: boolean }) {
      return (
        <ListingPanel title="Filters" mobile={false}>
          {(close) => (
            <div>
              <AdvancedFilterSection initiallyOpen={active}>
                <label>
                  Issued from
                  <input type="date" />
                </label>
              </AdvancedFilterSection>
              <Button variant="secondary" onClick={close}>
                Done
              </Button>
            </div>
          )}
        </ListingPanel>
      );
    }

    const view = render(<Harness active={false} />);
    const trigger = screen.getByRole("button", { name: "Filters" });
    await user.click(trigger);
    const summary = screen.getByText("Advanced");
    expect(summary.closest("details")).not.toHaveAttribute("open");

    // User opens Advanced manually; rerender with active=true must not reset it.
    await user.click(summary);
    expect(summary.closest("details")).toHaveAttribute("open");
    view.rerender(<Harness active={true} />);
    expect(summary.closest("details")).toHaveAttribute("open");

    // User closes Advanced manually while active=true; rerender must keep it closed.
    await user.click(summary);
    expect(summary.closest("details")).not.toHaveAttribute("open");
    view.rerender(<Harness active={true} />);
    expect(summary.closest("details")).not.toHaveAttribute("open");

    // Closing restores focus; reopening re-seeds from committed active state (true).
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(trigger).toHaveFocus();
    await user.click(trigger);
    expect(screen.getByText("Advanced").closest("details")).toHaveAttribute(
      "open",
    );
  });

  it("renders ListingPanel as a Dialog on mobile", async () => {
    const user = userEvent.setup();
    render(
      <ListingPanel title="Filters" mobile={true}>
        {(close) => (
          <Button variant="secondary" onClick={close}>
            Done
          </Button>
        )}
      </ListingPanel>,
    );
    await user.click(screen.getByRole("button", { name: "Filters" }));
    expect(screen.getByRole("dialog", { name: "Filters" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows Table options for configurable columns or density and omits it when no preferences exist", () => {
    const mandatoryColumns: ColumnDef<Row>[] = [
      { accessorKey: "name", header: "Name", enableHiding: false },
    ];
    const view = render(
      <DataTable
        mode="client"
        label="Mandatory"
        data={rows}
        columns={mandatoryColumns}
        getRowId={(r) => r.id}
        operational={{ userId: 1, orgId: 1, tableId: "test.mandatory" }}
      />,
    );
    expect(
      screen.queryByRole("button", { name: "Table options" }),
    ).toBeNull();

    view.rerender(
      <DataTable
        mode="client"
        label="Density only"
        data={rows}
        columns={mandatoryColumns}
        getRowId={(r) => r.id}
        showDensityToggle
        operational={{ userId: 1, orgId: 1, tableId: "test.density" }}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Table options" }),
    ).toBeVisible();
  });
});
