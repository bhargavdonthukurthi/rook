import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { queryKey } from "../../auth/session";
import { payrollApi } from "../../api/payroll";
import { markReportStale } from "../../api/report-revisions";
import { useOwnedAction } from "../../api/owned-action";
import {
  useWriteRecovery,
  findWriteRecovery,
} from "../../api/write-recovery";
import { ApiError } from "../../api/errors";
export const payrollResources = [
  "payroll",
  "payroll-run",
  "payslips",
  "payslip",
  "employee-finance",
  "timesheets",
  "employees",
  "employee",
  "unbilled",
  "profitability",
  "portfolio",
  "projects",
  "project",
] as const;
export function usePayrollCapabilities(enabled = true) {
  const { store } = useAuth(),
    { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "payroll-capabilities"),
    queryFn: ({ signal }) =>
      payrollApi.capabilities(store.api, context, signal),
    enabled,
    retry: false,
  });
}
export function usePayrollRuns() {
  const { store } = useAuth(),
    { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "payroll"),
    queryFn: async ({ signal }) => {
      const recovery = findWriteRecovery(store, context, "payroll:create");
      const snapshot = recovery?.snapshot();
      const version =
        snapshot?.required && !snapshot.pending ? snapshot.version : undefined;
      const rows = await payrollApi.list(store.api, context, signal);
      if (version !== undefined) recovery?.accept(version);
      return rows;
    },
    retry: false,
  });
}
export function usePayrollRun(id: number) {
  const { store } = useAuth(),
    { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "payroll-run", id),
    queryFn: ({ signal }) => payrollApi.get(store.api, context, id, signal),
    retry: false,
  });
}
export function usePayslips(runId?: number, employeeId?: number) {
  const { store } = useAuth(),
    { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(
      context,
      "payslips",
      runId ?? "all",
      employeeId ?? "all",
    ),
    queryFn: ({ signal }) =>
      payrollApi.slips(
        store.api,
        context,
        { run_id: runId, employee_id: employeeId },
        signal,
      ),
    retry: false,
  });
}
export function usePayslip(id: number) {
  const { store } = useAuth(),
    { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "payslip", id),
    queryFn: ({ signal }) => payrollApi.slip(store.api, context, id, signal),
    retry: false,
  });
}
/** In-memory unresolved writes survive route/dialog remount. No request payload or PII is retained. */
export function usePayrollCommand(key: string) {
  const action = useOwnedAction(key, payrollResources),
    { recovery, state } = useWriteRecovery(`payroll:${key}`);
  const { context } = useWorkspace(),
    cache = useQueryClient();
  return {
    ...action,
    state,
    recovery,
    execute: async <T>(
      kind: string,
      perform: () => Promise<T>,
      saved?: (value: T) => void,
    ) => {
      if (recovery.snapshot().required) return false;
      return action.run(async () => {
        recovery.begin();
        try {
          const result = await perform();
          recovery.settled([
            { operation: { kind: "save", label: kind }, ok: true },
          ]);
          recovery.accept(recovery.snapshot().version);
          // Unconditionally advance the scoped report revision (handles repeated mutations
          // even when TanStack Query has already marked the query invalid).
          markReportStale(cache, context, "payroll-summary");
          return result;
        } catch (e) {
          recovery.settled([
            { operation: { kind: "save", label: kind }, ok: false },
          ]);
          const definiteRejection =
            e instanceof ApiError &&
            e.status >= 400 &&
            e.status < 500 &&
            e.status !== 409;
          if (definiteRejection) {
            recovery.accept(recovery.snapshot().version);
          } else {
            // Uncertain outcome (network/timeout/5xx/409): mark report potentially stale
            // rather than leaving financial figures confidently labelled current.
            markReportStale(cache, context, "payroll-summary");
          }
          throw e;
        }
      }, saved);
    },
    invalidate: () => {
      markReportStale(cache, context, "payroll-summary");
      return Promise.all(
        payrollResources.map((r) =>
          cache.invalidateQueries({ queryKey: queryKey(context, r) }),
        ),
      );
    },
  };
}
