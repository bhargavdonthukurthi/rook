import { expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MonthlyReviewTable } from "./monthly-review";
import type { MonthlyEmployeeRow } from "./monthly-model";
const row: MonthlyEmployeeRow = {
  employeeId: 8,
  name: "Jordan",
  entries: [],
  regular: 16.5,
  overtime: 2.25,
  total: 18.75,
  statusCounts: { SUBMITTED: 2, APPROVED: 1 },
};
it("presents mixed counts and sends stable identities and detail records", async () => {
  const user = userEvent.setup(),
    select = vi.fn(),
    review = vi.fn();
  render(
    <MonthlyReviewTable
      rows={[row]}
      selectedEmployeeIds={[]}
      onSelectedEmployeeIdsChange={select}
      onReview={review}
    />,
  );
  const cells = within(
    screen.getByRole("row", { name: /Jordan/ }),
  ).getAllByRole("cell");
  // Hours go through formatHours (design standard 3): "16.5 h", and quarter hours stay exact (2.25, never 2.3).
  expect(cells[2]).toHaveTextContent(/^16.5 h$/);
  expect(cells[3]).toHaveTextContent(/^2.25 h$/);
  expect(cells[4]).toHaveTextContent(/^18.75 h$/);
  expect(cells[5]).toHaveTextContent(/Submitted 2/);
  expect(cells[5]).toHaveTextContent(/Approved 1/);
  expect(screen.getByText("Submitted")).toBeVisible();
  expect(screen.getByText("Approved")).toBeVisible();
  await user.click(screen.getByRole("checkbox", { name: "Select Jordan" }));
  expect(select).toHaveBeenCalledWith([8]);
  await user.click(screen.getByRole("button", { name: "Review Jordan" }));
  expect(review).toHaveBeenCalledWith(row);
});
it("disables row selection for unavailable permissions", () => {
  render(
    <MonthlyReviewTable
      rows={[row]}
      selectedEmployeeIds={[8]}
      onSelectedEmployeeIdsChange={() => {}}
      onReview={() => {}}
      selectionDisabled
    />,
  );
  expect(
    screen.getByRole("checkbox", { name: "Select Jordan" }),
  ).toBeDisabled();
});
it("clears controlled selection when employee search changes", async () => {
  const user = userEvent.setup(),
    select = vi.fn(),
    filter = vi.fn();
  render(
    <MonthlyReviewTable
      rows={[row]}
      selectedEmployeeIds={[8]}
      onSelectedEmployeeIdsChange={select}
      onReview={() => {}}
      onFilterChange={filter}
    />,
  );
  await user.type(screen.getByRole("searchbox"), "Jordan");
  expect(select).toHaveBeenLastCalledWith([]);
  expect(filter).toHaveBeenCalled();
});

it("distinguishes duplicate employee names in visible cells and selection/review controls", async () => {
  const user = userEvent.setup(),
    select = vi.fn(),
    review = vi.fn();
  const duplicate = { ...row, employeeId: 19 };
  render(
    <MonthlyReviewTable
      rows={[row, duplicate]}
      selectedEmployeeIds={[]}
      onSelectedEmployeeIdsChange={select}
      onReview={review}
    />,
  );
  for (const employee of [row, duplicate]) {
    const name = `Jordan (ID ${employee.employeeId})`;
    expect(screen.getByRole("cell", { name })).toBeVisible();
    await user.click(
      screen.getByRole("checkbox", { name: `Select ${name}` }),
    );
    expect(select).toHaveBeenLastCalledWith([employee.employeeId]);
    await user.click(
      screen.getByRole("button", { name: `Review ${name}` }),
    );
    expect(review).toHaveBeenLastCalledWith(employee);
  }
});
