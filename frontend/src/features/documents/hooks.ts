import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { queryKey } from "../../auth/session";
import { documentsApi, paymentsApi } from "../../api/documents";
import type { RequestContext } from "../../api/client";
export function useDocuments(
  kind: "invoice" | "quote",
  enabled = true,
) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "documents", kind),
    queryFn: ({ signal }) =>
      documentsApi.list(store.api, context, kind, signal),
    enabled,
    retry: false,
  });
}
export function useAnyDocuments(
  kind: "invoice" | "quote" | "credit_note",
  enabled = true,
) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "documents", kind),
    queryFn: ({ signal }) =>
      documentsApi.listAny(store.api, context, kind, signal),
    enabled,
    retry: false,
  });
}
export function useDocumentPage(
  kind: "invoice" | "quote" | "credit_note",
  filters: Parameters<typeof documentsApi.page>[3],
  enabled = true,
) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "documents", kind, "page", filters),
    queryFn: ({ signal }) => documentsApi.page(store.api, context, kind, filters, signal),
    enabled,
    retry: false,
  });
}
export function useDocument(id: number | null) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "document", id),
    queryFn: ({ signal }) => documentsApi.get(store.api, context, id!, signal),
    enabled: id !== null,
    retry: false,
  });
}
export function useAnyDocument(id: number | null) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "document", id),
    queryFn: ({ signal }) => documentsApi.getAny(store.api, context, id!, signal),
    enabled: id !== null,
    retry: false,
  });
}
export function useTransitions(id: number | null) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "transitions", id),
    queryFn: ({ signal }) =>
      documentsApi.transitions(store.api, context, id!, signal),
    enabled: id !== null,
    retry: false,
  });
}
export function usePayments(invoiceId?: number, enabled = true) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "payments", invoiceId ?? "all"),
    queryFn: ({ signal }) =>
      paymentsApi.list(store.api, context, signal, invoiceId),
    enabled,
    retry: false,
  });
}
/** Invalidates both relationships that changed, scoped to the captured identity. */
export function useInvalidateDocuments() {
  const cache = useQueryClient();
  return async (context: RequestContext) => {
    await Promise.all(
      [
        "documents",
        "document",
        "transitions",
        "payments",
        "client-invoices",
        "client-quotes",
        "projects",
        "project",
        "milestones",
        "expenses",
        "contracts",
        "contract-items",
        "change-orders",
        "unbilled",
        "profitability",
        "portfolio",
      ].map((resource) =>
        cache.invalidateQueries({ queryKey: queryKey(context, resource) }),
      ),
    );
  };
}
