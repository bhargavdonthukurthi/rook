import { useQuery } from "@tanstack/react-query";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { queryKey } from "../../auth/session";
import {
  timesheetsApi,
  weekApiFor,
  type TimesheetFilters,
} from "../../api/timesheets";
import { leavesApi } from "../../api/leaves";
import { findWriteRecovery } from "../../api/write-recovery";
import { standards, weekDates } from "./model";

export const weekRecoveryKey = (employeeId: number, week: string) =>
  `week:${employeeId}:${week}`;
export function useTimesheets(filters: TimesheetFilters, enabled = true) {
  const { store } = useAuth();
  const { context, organization, role } = useWorkspace();
  const policy = standards(organization.meta_json ?? {});
  return useQuery({
    queryKey: queryKey(context, "timesheets", "list", JSON.stringify(filters)),
    queryFn: async ({ signal }) => {
      const recovery =
        filters.employee_id &&
        filters.start_date &&
        !filters.project_id &&
        !filters.status &&
        filters.end_date === weekDates(filters.start_date, policy)[6]
          ? findWriteRecovery(
              store,
              context,
              weekRecoveryKey(filters.employee_id, filters.start_date),
            )
          : undefined;
      const version = recovery?.snapshot().version;
      const rows = await weekApiFor(role).list(
        store.api,
        context,
        filters,
        signal,
      );
      if (version !== undefined) recovery?.accept(version);
      return rows;
    },
    enabled,
    retry: false,
  });
}
/** Period review reads cannot acknowledge a week editor's recovery receipts. */
export function useMonthlyTimesheets(filters: TimesheetFilters, enabled = true) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "timesheets", "monthly", JSON.stringify(filters)),
    queryFn: ({ signal }) => timesheetsApi.list(store.api, context, filters, signal),
    enabled,
    retry: false,
  });
}
export function useTimesheetSummary(filters: Omit<TimesheetFilters, "status">, enabled = true) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(
      context,
      "timesheets",
      "summary",
      JSON.stringify(filters),
    ),
    queryFn: ({ signal }) =>
      timesheetsApi.summary(store.api, context, filters, signal),
    enabled,
    retry: false,
  });
}
export const timesheetResources = [
  "timesheets",
  "timesheet",
  "leaves",
  "employees",
  "employee",
  "employee-finance",
  "payroll",
  "payroll-run",
  "payslips",
  "payslip",
  "unbilled",
  "profitability",
  "portfolio",
  "projects",
  "project",
] as const;
/** Approved leave that touches the range; read alongside timesheets so days off are not shown as missing. */
export function useLeaves(
  range: { start_date: string; end_date: string },
  enabled = true,
) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "leaves", "list", JSON.stringify(range)),
    queryFn: ({ signal }) =>
      leavesApi.list(store.api, context, { ...range, status: "APPROVED" }, signal),
    enabled,
    retry: false,
  });
}
