import { useQuery } from "@tanstack/react-query";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { queryKey } from "../../auth/session";
import { billingApi } from "../../api/billing";
export function useContracts(projectId?: number) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "contracts", projectId ?? "all"),
    queryFn: ({ signal }) =>
      billingApi.contracts(store.api, context, projectId, signal),
    retry: false,
  });
}
export function useContractItems(id: number) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "contract-items", id),
    queryFn: ({ signal }) => billingApi.items(store.api, context, id, signal),
    retry: false,
  });
}
export function useChangeOrders(id: number) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "change-orders", id),
    queryFn: ({ signal }) => billingApi.changes(store.api, context, id, signal),
    retry: false,
  });
}
export function useTradeRates(contractId: number, enabled = true) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "trade-rates", contractId),
    queryFn: ({ signal }) => billingApi.tradeRates(store.api, context, contractId, signal),
    enabled: enabled && contractId > 0,
    retry: false,
  });
}
export const billingResources = [
  "contracts",
  "contract-items",
  "change-orders",
  "trade-rates",
  "project-documents",
  "unbilled",
  "profitability",
  "portfolio",
  "projects",
  "project",
  "project-budget",
  "milestones",
  "documents",
  "document",
  "transitions",
  "client-invoices",
  "client-quotes",
  "timesheets",
  "timesheet",
] as const;
