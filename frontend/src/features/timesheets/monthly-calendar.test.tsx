import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { employeeSchema } from "../employees/public";
import { leaveSchema } from "./leave-model";
import { timesheetSchema } from "./model";
import { buildMonthlyRoster } from "./monthly-model";
import { MonthlyCalendar } from "./monthly-calendar";

const entry = (id: number, work_date: string, total: number, ot: number, status: string) =>
  timesheetSchema.parse({
    id,
    employee_id: 1,
    status,
    work_date,
    total_hours: total,
    regular_hours: total - ot,
    overtime_hours: ot,
  });
const rows = () =>
  buildMonthlyRoster(
    [employeeSchema.parse({ id: 1, name: "Aisha Khan" }), employeeSchema.parse({ id: 2, name: "Nila Ahmed" })],
    [
      entry(1, "2026-10-05", 8, 0, "APPROVED"),
      entry(2, "2026-10-06", 10, 2, "SUBMITTED"),
      entry(3, "2026-10-07", 4, 0, "DRAFT"),
    ],
  );
const props = {
  month: "2026-10",
  monthEnd: "2026-10-31",
  today: "2026-10-27",
  standards: { daily: 8, weekly: 40 },
};

describe("MonthlyCalendar", () => {
  it("shows a column per day and a row per employee, with totals", () => {
    render(<MonthlyCalendar {...props} rows={rows()} onOpen={vi.fn()} />);
    const grid = screen.getByRole("table");
    expect(within(grid).getAllByRole("columnheader")).toHaveLength(1 + 31 + 2);
    const aisha = within(grid).getByRole("row", { name: /Aisha Khan/ });
    expect(aisha).toHaveTextContent("22 h");
    expect(aisha).toHaveTextContent("2 h");
    expect(within(grid).getByRole("row", { name: /Nila Ahmed/ })).toHaveTextContent("No hours");
  });

  it("names every worked day with hours, overtime and status as text, not colour alone", () => {
    render(<MonthlyCalendar {...props} rows={rows()} onOpen={vi.fn()} />);
    const aisha = screen.getByRole("row", { name: /Aisha Khan/ });
    expect(aisha).toHaveTextContent(/10 h, 2 h overtime, Submitted/);
    expect(aisha).toHaveTextContent(/8 h, Approved/);
    expect(aisha).toHaveTextContent(/4 h, Draft/);
  });

  it("marks leave and working days with no hours, in text as well as colour", () => {
    const leave = leaveSchema.parse({ id: 1, employee_id: 2, start_date: "2026-10-12", end_date: "2026-10-13", leave_type: "UNPAID", status: "APPROVED", days_count: 2 });
    render(<MonthlyCalendar {...props} rows={rows()} leaves={[leave]} onOpen={vi.fn()} />);
    const nila = screen.getByRole("row", { name: /Nila Ahmed/ });
    expect(within(nila).getAllByText("Unpaid leave")).toHaveLength(2);
    // Past working days with nothing logged are flagged; rest days and the future are not.
    expect(within(nila).getAllByText("No hours logged").length).toBeGreaterThan(0);
    expect(nila.querySelectorAll("td.is-leave")).toHaveLength(2);
    expect(nila.querySelectorAll("td.is-missing").length).toBeGreaterThan(0);
    const future = within(nila).getAllByText("No hours");
    expect(future.length).toBeGreaterThan(0);
  });

  it("opens the employee from the name or a worked day", async () => {
    const onOpen = vi.fn();
    render(<MonthlyCalendar {...props} rows={rows()} onOpen={onOpen} />);
    await userEvent.click(screen.getByRole("button", { name: "Open month for Aisha Khan" }));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ employeeId: 1 }));
  });

  it("shows loading and error states instead of an empty grid", async () => {
    const onRetry = vi.fn();
    const { rerender } = render(<MonthlyCalendar {...props} rows={[]} loading onOpen={vi.fn()} />);
    expect(screen.getByRole("status")).toBeInTheDocument();
    rerender(<MonthlyCalendar {...props} rows={[]} error="Offline" onRetry={onRetry} onOpen={vi.fn()} />);
    await userEvent.click(screen.getByRole("button", { name: /try again|retry/i }));
    expect(onRetry).toHaveBeenCalled();
  });
});
