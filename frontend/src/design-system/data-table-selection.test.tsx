import { useState } from "react";
import { expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { RowSelectionState } from "@tanstack/react-table";
import { DataTable, selectionColumn } from "./data-table";
function Example({
  loading = false,
  error,
}: {
  loading?: boolean;
  error?: string;
}) {
  const [selection, setSelection] = useState<RowSelectionState>({});
  return (
    <>
      <output aria-label="selected ids">
        {Object.keys(selection)
          .filter((id) => selection[id])
          .sort()
          .join(",")}
      </output>
      <DataTable
        mode="client"
        label="workers"
        pageSize={2}
        data={[
          { id: "1", name: "C" },
          { id: "2", name: "B" },
          { id: "3", name: "A" },
        ]}
        getRowId={(row) => row.id}
        columns={[
          selectionColumn<{ id: string; name: string }>((row) => row.name),
          { accessorKey: "name", header: "Employee" },
        ]}
        rowSelection={selection}
        onRowSelectionChange={setSelection}
        loading={loading}
        error={error}
      />
    </>
  );
}
it("selects actual sorted page, retains off-page selection and exposes partial state", async () => {
  const user = userEvent.setup();
  render(<Example />);
  await user.click(screen.getByRole("button", { name: "Sort by Employee" }));
  await user.click(
    screen.getByRole("checkbox", { name: "Select current page" }),
  );
  expect(screen.getByRole("status", { name: "selected ids" })).toHaveTextContent("2,3");
  await user.click(screen.getByRole("button", { name: "Next page" }));
  expect(
    screen.getByRole("checkbox", { name: "Select current page" }),
  ).not.toBeChecked();
  await user.click(screen.getByRole("checkbox", { name: "Select C" }));
  expect(screen.getByRole("status", { name: "selected ids" })).toHaveTextContent("1,2,3");
  await user.click(screen.getByRole("button", { name: "Previous page" }));
  await user.click(screen.getByRole("checkbox", { name: "Select A" }));
  expect(
    screen.getByRole("checkbox", { name: "Select current page" }),
  ).toBePartiallyChecked();
  await user.type(screen.getByRole("searchbox"), "nothing");
  expect(
    screen.getByRole("checkbox", { name: "Select current page" }),
  ).toBeDisabled();
  expect(screen.getByRole("status", { name: "selected ids" })).toHaveTextContent("1,2");
});
it("lets the semantic row and page selection labels toggle their checkboxes", async () => {
  const user = userEvent.setup();
  render(<Example />);

  await user.click(screen.getByText("Select C"));
  expect(screen.getByRole("status", { name: "selected ids" })).toHaveTextContent("1");
  await user.click(screen.getByText("Select current page"));
  expect(screen.getByRole("status", { name: "selected ids" })).toHaveTextContent("1,2");
  expect(
    screen.getByRole("checkbox", { name: "Select current page" }),
  ).toBeChecked();
});
it.each([{ loading: true }, { error: "Unavailable" }])(
  "hides interactive selection in unavailable state %j",
  (props) => {
    render(<Example {...props} />);
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  },
);

it("selects only a nonempty filtered page while retaining off-filter selection", async () => {
  const user = userEvent.setup();
  render(<Example />);
  await user.click(
    screen.getByRole("checkbox", { name: "Select C" }),
  );
  await user.type(screen.getByRole("searchbox"), "A");
  expect(
    screen.getByRole("checkbox", { name: "Select current page" }),
  ).toBeEnabled();
  await user.click(
    screen.getByRole("checkbox", { name: "Select current page" }),
  );
  expect(screen.getByRole("status", { name: "selected ids" })).toHaveTextContent(/^1,3$/);
  expect(
    screen.queryByRole("checkbox", { name: "Select B" }),
  ).not.toBeInTheDocument();
  await user.click(
    screen.getByRole("checkbox", { name: "Select current page" }),
  );
  expect(screen.getByRole("status", { name: "selected ids" })).toHaveTextContent(/^1$/);
});
