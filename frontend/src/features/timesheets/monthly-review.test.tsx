import { expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MonthlyReviewTable } from "./monthly-review";
import type { MonthlyEmployeeRow } from "./monthly-model";
const row: MonthlyEmployeeRow = {
  employeeId: 8,
  name: "Jordan",
  entries: [],
  regular: 0,
  overtime: 0,
  total: 0,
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
