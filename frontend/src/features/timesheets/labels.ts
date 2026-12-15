import { statusLabel } from "../../design-system";
import { formatHours } from "../../domain/number-format";

/** Statuses a manager can filter by, in lifecycle order; labels come from the status registry. */
export const TIMESHEET_STATUSES = [
  "DRAFT",
  "SUBMITTED",
  "APPROVED",
  "CLIENT_SIGNED",
  "REJECTED",
  "LOCKED",
] as const;

const entryWord = (count: number) => (count === 1 ? "entry" : "entries");

export const updatedNotice = (count: number, status: string) =>
  `${count} ${entryWord(count)} updated to ${statusLabel("timesheet", status)}.`;

/** "3 entries (24 h)": the scope line every bulk confirmation states. */
export const entriesText = (count: number, hours: number) =>
  `${count} ${entryWord(count)} (${formatHours(hours)})`;
