import { useQuery } from "@tanstack/react-query";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { queryKey } from "../../auth/session";
import { financeApi } from "../../api/employee-finance";
import { payrollApi } from "../../api/payroll";
import { useOwnedAction as useSharedOwnedAction } from "../../api/owned-action";
import { findWriteRecovery } from "../../api/write-recovery";
import type { FinanceKind, Advance, Loan, Reimbursement } from "./model";
import { financeRecoveryKey } from "./recovery";
export const financeResources = [
  "employee-finance",
  "employees",
  "employee",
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
type Rows = {
  advances: Advance[];
  loans: Loan[];
  reimbursements: Reimbursement[];
};
export function useFinanceRows<K extends FinanceKind>(kind: K, id: number) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery<Rows[K]>({
    queryKey: queryKey(context, "employee-finance", id, kind),
    queryFn: async ({ signal }) => {
      const recovery = findWriteRecovery(
        store,
        context,
        financeRecoveryKey(id, kind),
      );
      const version = recovery?.snapshot().version;
      const rows = (await financeApi.list(
        store.api,
        context,
        kind,
        id,
        signal,
      )) as Rows[K];
      if (version !== undefined) recovery?.accept(version);
      return rows;
    },
    retry: false,
  });
}
export function useFinanceSummary(id: number) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "employee-finance", id, "summary"),
    queryFn: ({ signal }) => financeApi.summary(store.api, context, id, signal),
    retry: false,
  });
}
export function useEmployeeLedger(id: number) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "employee-finance", id, "ledger"),
    queryFn: ({ signal }) => financeApi.ledger(store.api, context, id, signal),
    retry: false,
  });
}
/**
 * Payslip history for one worker, read through the typed payroll adapter.
 * The key mirrors payroll's usePayslips(context, "payslips", "all", employeeId)
 * so payroll run writes invalidate it like every other payslips query.
 */
export function useEmployeePayslips(employeeId: number) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "payslips", "all", employeeId),
    queryFn: ({ signal }) =>
      payrollApi.slips(store.api, context, { employee_id: employeeId }, signal),
    retry: false,
  });
}
/** A record/workflow lifetime guard; direct writes never enter mutation caches. */
export function useOwnedAction(
  ownerKey: string,
  resources: readonly string[] = financeResources,
) {
  return useSharedOwnedAction(ownerKey, resources);
}
