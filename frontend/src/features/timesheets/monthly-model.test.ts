import { describe, expect, it } from "vitest";
import { employeeSchema } from "../employees/public";
import { timesheetSchema } from "./model";
import {
  monthRange,
  buildMonthlyRoster,
  submittedEntryIds,
} from "./monthly-model";
const employee = (id: number) =>
  employeeSchema.parse({ id, name: "Same name" });
const entry = (
  id: number,
  employee_id: number,
  status: string,
  project_id = 1,
) =>
  timesheetSchema.parse({
    id,
    employee_id,
    status,
    project_id,
    work_date: "2024-02-01",
    total_hours: 7.75,
    regular_hours: 6.25,
    overtime_hours: 1.5,
  });
describe("monthly recorded time", () => {
  it.each([
    ["2024-02", "2024-02-29"],
    ["2023-02", "2023-02-28"],
    ["2024-12", "2024-12-31"],
    ["2025-01", "2025-01-31"],
  ])("bounds %s", (month, end) =>
    expect(monthRange(month)).toEqual({ start: `${month}-01`, end }),
  );
  it.each(["2024-00", "2024-13", "24-02", "2024-2", ""])(
    "rejects invalid month %s",
    (month) => expect(() => monthRange(month)).toThrow(),
  );
  it("groups by identity, includes empty and historical workers, and preserves mixed states and recorded splits", () => {
    const rows = buildMonthlyRoster(
      [employee(1), employee(2), employee(3)],
      [
        entry(1, 1, "SUBMITTED"),
        entry(2, 1, "APPROVED", 2),
        entry(3, 2, "FUTURE"),
        entry(4, 4, "REJECTED"),
      ],
    );
    expect(rows.map((r) => r.employeeId)).toEqual([1, 2, 3, 4]);
    expect(rows[0]).toMatchObject({
      regular: 12.5,
      overtime: 3,
      total: 15.5,
      statusCounts: { SUBMITTED: 1, APPROVED: 1 },
    });
    expect(rows[0]!.entries).toHaveLength(2);
    expect(rows[1]!.statusCounts).toEqual({ FUTURE: 1 });
    expect(rows[2]).toMatchObject({
      entries: [],
      regular: 0,
      overtime: 0,
      total: 0,
      statusCounts: {},
    });
    expect(rows[3]!.name).toBe("Employee #4");
  });
  it("returns unique submitted IDs for selected employees only", () => {
    const e = entry(1, 1, "SUBMITTED");
    const rows = buildMonthlyRoster(
      [employee(1), employee(2)],
      [e, e, entry(2, 1, "APPROVED"), entry(3, 2, "SUBMITTED")],
    );
    expect(submittedEntryIds(rows, [1, 1])).toEqual([1]);
    expect(submittedEntryIds(rows, [])).toEqual([]);
  });
});
