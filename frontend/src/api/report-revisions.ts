import type { QueryClient } from "@tanstack/react-query";
import { queryKey, queryScopeKey } from "../auth/session";
import type { RequestContext } from "./client";
import { ApiError } from "./errors";

/**
 * Classifies whether a failed write may still have committed server-side.
 * Definite pre-write HTTP rejections (400/401/403/404/405/422) return false;
 * all other ApiError statuses, including 0 (no HTTP response), and non-ApiError
 * failures return true so displayed reports are conservatively marked potentially stale.
 *
 * Note: This does not acknowledge write-recovery receipts or prove a write succeeded.
 */
export function isUncertainWriteError(error: unknown): boolean {
  if (error instanceof ApiError) {
    return ![400, 401, 403, 404, 405, 422].includes(error.status);
  }
  return true;
}

type RevisionListener = () => void;

const revisions = new Map<string, number>();
const listeners = new Map<string, Set<RevisionListener>>();

function scopeKey(context: RequestContext, reportId: string): string {
  return JSON.stringify([...queryScopeKey(context), reportId]);
}

export function getReportRevision(
  context: RequestContext,
  reportId: string,
): number {
  return revisions.get(scopeKey(context, reportId)) ?? 0;
}

/**
 * Unconditionally advances the scoped report mutation revision, notifies active
 * subscribers (even when TanStack Query has already marked the query invalidated),
 * and invalidates the cache with `refetchType: "none"` so heavy reports never refetch
 * automatically.
 */
export function markReportStale(
  queryClient: QueryClient,
  context: RequestContext,
  reportId: string,
): void {
  const key = scopeKey(context, reportId);
  revisions.set(key, (revisions.get(key) ?? 0) + 1);
  const subs = listeners.get(key);
  if (subs) {
    for (const listener of subs) listener();
  }
  void queryClient.invalidateQueries({
    queryKey: queryKey(context, "report", reportId),
    refetchType: "none",
  });
}

export function subscribeReportRevision(
  context: RequestContext,
  reportId: string,
  listener: RevisionListener,
): () => void {
  const key = scopeKey(context, reportId);
  let subs = listeners.get(key);
  if (!subs) {
    subs = new Set();
    listeners.set(key, subs);
  }
  subs.add(listener);
  return () => {
    const current = listeners.get(key);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) listeners.delete(key);
  };
}

const REPORT_RESOURCE_MAP: Readonly<Record<string, readonly string[]>> = {
  timesheets: ["timesheets-summary", "business-overview"],
  timesheet: ["timesheets-summary", "business-overview"],
  leaves: ["timesheets-summary"],
  payroll: ["payroll-summary", "business-overview"],
  "payroll-run": ["payroll-summary", "business-overview"],
  invoices: ["business-overview", "retail-invoices-summary"],
  invoice: ["business-overview", "retail-invoices-summary"],
  quotes: ["business-overview"],
  quote: ["business-overview"],
  payments: ["business-overview", "retail-overview", "retail-invoices-summary"],
  payment: ["business-overview", "retail-overview", "retail-invoices-summary"],
  projects: ["business-overview"],
  project: ["business-overview"],
  expenses: ["business-overview"],
  expense: ["business-overview"],
  clients: ["business-overview", "retail-overview"],
  client: ["business-overview", "retail-overview"],
  employees: ["business-overview"],
  employee: ["business-overview"],
  accounts: ["retail-overview"],
  sales: ["retail-overview", "retail-stock-summary", "retail-goods-summary"],
  stock: ["retail-stock-summary"],
  inventory: ["retail-stock-summary"],
  goods: ["retail-goods-summary"],
  "goods-ledger": ["retail-goods-summary"],
  items: ["retail-stock-summary"],
};

/**
 * Advances revisions for every heavy report affected by the given invalidated
 * resources without triggering automatic report refetches.
 */
export function markReportsStaleForResources(
  queryClient: QueryClient,
  context: RequestContext,
  resources: readonly string[],
): void {
  const reports = new Set<string>();
  for (const r of resources) {
    const mapped = REPORT_RESOURCE_MAP[r];
    if (!mapped) continue;
    for (const id of mapped) reports.add(id);
  }
  for (const id of reports) markReportStale(queryClient, context, id);
}
