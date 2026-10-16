import { useQuery } from "@tanstack/react-query";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { queryKey } from "../../auth/session";
import { timesheetsApi, type TimesheetFilters } from "../../api/timesheets";
export function useTimesheets(filters: TimesheetFilters, enabled = true) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "timesheets", "list", JSON.stringify(filters)),
    queryFn: ({ signal }) =>
      timesheetsApi.list(store.api, context, filters, signal),
    enabled,
    retry: false,
  });
}
export function useTimesheetSummary(filters: Omit<TimesheetFilters, "status">) {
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
    retry: false,
  });
}
export const timesheetResources = [
  "timesheets",
  "timesheet",
  "employees",
  "employee",
  "employee-finance",
  "payroll",
  "unbilled",
  "profitability",
  "portfolio",
  "projects",
  "project",
] as const;
