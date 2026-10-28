import { useWorkspace } from "../../app/workspace-context";
import { RunDialog } from "./run-dialogs";

/** Timesheets handoff. Preparation only saves a DRAFT payroll run. */
export function PreparePayrollDialog({
  periodStart,
  periodEnd,
  employeeIds,
  employeeNames,
  filteredSource,
  close,
}: {
  periodStart: string;
  periodEnd: string;
  employeeIds: number[];
  employeeNames?: readonly string[];
  filteredSource: boolean;
  close: () => void;
}) {
  const { role, modules } = useWorkspace();
  if (
    role === "viewer" ||
    !modules.includes("employees") ||
    employeeIds.length === 0
  )
    return null;
  return (
    <RunDialog
      initial={{ periodStart, periodEnd, employeeIds }}
      employeeNames={employeeNames}
      filteredSource={filteredSource}
      close={close}
    />
  );
}
