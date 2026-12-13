import { z } from "zod";
import { idSchema } from "../../api/contracts";
import { rowNumber, rowText } from "../../api/resource-schemas";
import { shiftDate, isRestDate, type Standards } from "./model";

export const leaveSchema = z.object({
  id: idSchema,
  employee_id: idSchema,
  leave_type: rowText,
  start_date: z.string(),
  end_date: z.string(),
  days_count: rowNumber,
  hours_count: rowNumber,
  status: z.string(),
  reason: rowText,
});
export type Leave = z.infer<typeof leaveSchema>;

/** Payroll deducts only UNPAID leave (for loss-of-pay workers); every other type is paid time off. */
export const PAID_LEAVE = "PAID";
export const UNPAID_LEAVE = "UNPAID";

/** Approved leave that covers a worker's date, if any. */
export function leaveOn(
  leaves: readonly Leave[],
  employeeId: number,
  date: string,
): Leave | undefined {
  return leaves.find(
    (l) =>
      l.status === "APPROVED" &&
      l.employee_id === employeeId &&
      l.start_date <= date &&
      date <= l.end_date,
  );
}

export const leaveLabel = (leave: Leave) =>
  leave.leave_type === UNPAID_LEAVE ? "Unpaid leave" : "Leave";

/** Working days in an inclusive range, following the organization's rest days. */
export function countWorkdays(from: string, to: string, s: Standards): number {
  if (from > to) return 0;
  let count = 0;
  for (let d = from; d <= to; d = shiftDate(d, 1))
    if (!isRestDate(d, s)) count++;
  return count;
}
