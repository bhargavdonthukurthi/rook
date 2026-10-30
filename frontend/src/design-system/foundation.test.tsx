import { useState } from "react";
import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  Button,
  buttonVariants,
  StatusBadge,
  ConfirmDialog,
  Dialog,
  FormField,
  Input,
  MoneyText,
  LoadingState,
  ErrorState,
  DataTable,
} from "./index";
import type { DataTableState } from "./index";
import type { ColumnDef } from "@tanstack/react-table";

describe("shared foundation behavior", () => {
  it("requires explicit confirmation and returns focus to its trigger", async () => {
    const user = userEvent.setup();
    function Example() {
      const [confirmed, setConfirmed] = useState(false);
      return (
        <>
          <ConfirmDialog
            trigger={<button>Remove record</button>}
            title="Remove record?"
            description="This removes the selected record."
            confirmLabel="Remove record now"
            onConfirm={() => setConfirmed(true)}
          />
          <output>{confirmed ? "Removed" : "Unchanged"}</output>
        </>
      );
    }
    render(<Example />);
    await user.click(screen.getByRole("button", { name: "Remove record" }));
    expect(screen.getByRole("alertdialog")).toHaveAccessibleName(
      "Remove record?",
    );
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText("Unchanged")).toBeVisible();
    expect(screen.getByRole("button", { name: "Remove record" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Remove record" }));
    await user.click(screen.getByRole("button", { name: "Remove record now" }));
    expect(screen.getByText("Removed")).toBeVisible();
  });
  it("labels dialogs, traps keyboard focus and restores on escape", async () => {
    const user = userEvent.setup();
    render(
      <Dialog
        trigger={<button>Edit</button>}
        title="Edit details"
        description="Update details"
      >
        <button>First</button>
        <button>Last</button>
      </Dialog>,
    );
    await user.click(screen.getByRole("button", { name: "Edit" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAccessibleName("Edit details");
    await user.tab({ shift: true });
    expect(dialog.contains(document.activeElement)).toBe(true);
    // First Escape dismisses the focused close button tooltip; second closes the modal.
    await user.keyboard("{Escape}{Escape}");
    expect(screen.getByRole("button", { name: "Edit" })).toHaveFocus();
  });
  it("associates persistent labels, hint and inline error with input", () => {
    render(
      <FormField
        id="name"
        label="Client name"
        hint="Use the legal name"
        error="Name is required"
        required
      >
        <Input />
      </FormField>,
    );
    const input = screen.getByRole("textbox", { name: /Client name/ });
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAccessibleDescription(
      "Use the legal name Name is required",
    );
    expect(input).toBeRequired();
  });
  it.each([
    ["JPY", 1250, "¥1,250"],
    ["USD", 1250, "$12.50"],
    ["KWD", 1250, "KWD 1.250"],
  ])(
    "uses the %s exponent for minor-unit display",
    (currency, minor, expected) => {
      render(<MoneyText minor={minor} currency={currency} locale="en-US" />);
      expect(
        screen.getByText(
          (_text, element) =>
            element?.textContent === expected && element.tagName === "SPAN",
        ),
      ).toBeVisible();
    },
  );
  it("refuses unsafe integer money rather than displaying rounded values", () => {
    expect(() =>
      render(<MoneyText minor={Number.MAX_SAFE_INTEGER + 1} currency="USD" />),
    ).toThrow(/safe integer/);
  });
  it("announces loading and offers actionable error recovery", async () => {
    const user = userEvent.setup();
    function Example() {
      const [retried, setRetried] = useState(false);
      return retried ? (
        <LoadingState label="Loading clients" rows={3} />
      ) : (
        <ErrorState
          title="Could not load clients"
          description="Check your connection."
          onRetry={() => setRetried(true)}
        />
      );
    }
    render(<Example />);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not load clients",
    );
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByRole("status")).toHaveTextContent("Loading clients");
  });
});

type RecordRow = { id: string; name: string; amount: number };
const rows: RecordRow[] = [
  { id: "a", name: "Zeta", amount: 20 },
  { id: "b", name: "Alpha", amount: 10 },
  { id: "c", name: "Beta", amount: 30 },
];
const columns: ColumnDef<RecordRow>[] = [
  { accessorKey: "name", header: "Name" },
  { accessorKey: "amount", header: "Amount", meta: { align: "right" } },
];
describe("DataTable full-array and server contracts", () => {
  it("sorts, pages, filters and resets pagination when search changes", async () => {
    const user = userEvent.setup();
    render(
      <DataTable
        mode="client"
        data={rows}
        columns={columns}
        getRowId={(row) => row.id}
        pageSize={2}
        label="Records"
      />,
    );
    await user.click(screen.getByRole("button", { name: "Sort by Name" }));
    expect(screen.getByRole("columnheader", { name: "Name" })).toHaveAttribute(
      "aria-sort",
      "ascending",
    );
    expect(
      within(screen.getAllByRole("row")[1]!).getByText("Alpha"),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Next page" }));
    expect(screen.getByText("Zeta")).toBeVisible();
    await user.type(
      screen.getByRole("searchbox", { name: "Search Records" }),
      "Alpha",
    );
    expect(screen.getByText("Alpha")).toBeVisible();
    expect(screen.getByText("1–1 of 1")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Reset filters" }));
    expect(screen.getByRole("searchbox")).toHaveValue("");
    expect(screen.getByText("1–2 of 3")).toBeVisible();
  });
  it("leaves server rows unsorted and reports state transitions to its owner", async () => {
    const user = userEvent.setup();
    function Example() {
      const [state, setState] = useState<DataTableState>({
        sorting: [],
        globalFilter: "",
        pagination: { pageIndex: 0, pageSize: 2 },
      });
      return (
        <>
          <DataTable
            mode="server"
            data={rows.slice(0, 2)}
            columns={columns}
            getRowId={(row) => row.id}
            rowCount={20}
            state={state}
            onStateChange={setState}
            label="Server records"
          />
          <output>{JSON.stringify(state)}</output>
        </>
      );
    }
    render(<Example />);
    await user.click(screen.getByRole("button", { name: "Sort by Name" }));
    expect(
      within(screen.getAllByRole("row")[1]!).getByText("Zeta"),
    ).toBeVisible();
    expect(screen.getByText(/"desc":false/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Next page" }));
    expect(screen.getByText("3–4 of 20")).toBeVisible();
    await user.type(screen.getByRole("searchbox"), "Beta");
    expect(screen.getByText(/"pageIndex":0/)).toBeVisible();
  });
});
it("preserves the last minor unit at the safe integer boundary and negative subunits", () => {
  render(
    <>
      <MoneyText minor={9007199254740991} currency="USD" locale="en-US" />
      <MoneyText minor={-1} currency="USD" locale="en-US" />
    </>,
  );
  expect(screen.getByText("$90,071,992,547,409.91")).toBeVisible();
  expect(screen.getByText("-$0.01")).toBeVisible();
});

it("keeps a pending button named while busy and disabled", () => {
  render(<Button pending>Save draft</Button>);
  const button = screen.getByRole("button", { name: "Save draft" });
  expect(button).toHaveAttribute("aria-busy", "true");
  expect(button).toBeDisabled();
});
it("clamps a client page when the complete dataset shrinks", async () => {
  const user = userEvent.setup();
  const props = {
    mode: "client" as const,
    columns,
    getRowId: (row: RecordRow) => row.id,
    pageSize: 2,
    label: "Records",
  };
  const view = render(<DataTable {...props} data={rows} />);
  await user.click(screen.getByRole("button", { name: "Next page" }));
  view.rerender(<DataTable {...props} data={rows.slice(0, 1)} />);
  expect(screen.getByText("Zeta")).toBeVisible();
  expect(screen.getByText("1–1 of 1")).toBeVisible();
});
it("clamps restored client pagination and reports the corrected controlled state", () => {
  function Example() {
    const [state, setState] = useState<DataTableState>({
      sorting: [],
      globalFilter: "",
      pagination: { pageIndex: 99, pageSize: 2 },
    });
    return (
      <>
        <DataTable
          mode="client"
          columns={columns}
          data={rows}
          getRowId={(row) => row.id}
          label="Records"
          state={state}
          onStateChange={setState}
        />
        <output aria-label="page index">{state.pagination.pageIndex}</output>
      </>
    );
  }
  render(<Example />);
  expect(screen.getByText("Beta")).toBeVisible();
  expect(screen.getByText("3–3 of 3")).toBeVisible();
  expect(
    screen.getByRole("status", { name: "page index" }),
  ).toHaveTextContent("1");
});
it.each([
  ["loading", 1],
  ["error", 1],
  ["loading", 99],
  ["error", 99],
] as const)(
  "preserves saved client page %s/%s until data settles",
  (phase, savedPage) => {
    const changes: DataTableState[] = [];
    const state: DataTableState = {
      sorting: [],
      globalFilter: "",
      pagination: { pageIndex: savedPage, pageSize: 2 },
    };
    const props = {
      mode: "client" as const,
      columns,
      getRowId: (row: RecordRow) => row.id,
      label: "Records",
      state,
      onStateChange: (next: DataTableState) => changes.push(next),
    };
    const view = render(
      <DataTable
        {...props}
        data={[]}
        loading={phase === "loading"}
        error={phase === "error" ? "Request failed" : undefined}
      />,
    );
    expect(changes).toHaveLength(0);
    view.rerender(<DataTable {...props} data={rows} />);
    expect(screen.getByText("Beta")).toBeVisible();
    expect(screen.getByText("3–3 of 3")).toBeVisible();
    if (savedPage === 1) expect(changes).toHaveLength(0);
    else {
      expect(changes).toHaveLength(1);
      expect(changes[0]?.pagination).toEqual({ pageIndex: 1, pageSize: 2 });
    }
  },
);
it.each([
  ["invoice", "toString"],
  ["invoice", "constructor"],
  ["toString", "paid"],
  ["constructor", "paid"],
])("shows an unknown status for prototype keys %s/%s", (domain, value) => {
  render(<StatusBadge domain={domain} value={value} />);
  expect(screen.getByText(`Unknown (${value})`)).toBeVisible();
});

it("existing shared button variants compose with a semantic keyboard navigation link", async () => {
  const user = userEvent.setup();
  render(
    <a href="#projects" className={buttonVariants({ variant: "ghost" })}>
      Open projects
    </a>,
  );
  const link = screen.getByRole("link", { name: "Open projects" });
  expect(link).toHaveAttribute("href", "#projects");
  expect(link).toHaveClass("button", "button-ghost", "control-md");
  await user.tab();
  expect(link).toHaveFocus();
});
