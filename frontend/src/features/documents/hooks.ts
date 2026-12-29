import { useEffect, useState } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { queryKey } from "../../auth/session";
import { documentsApi, paymentsApi } from "../../api/documents";
import type { RequestContext } from "../../api/client";
export function useAllocationInvoices(clientId: number | null, search: string, enabled: boolean) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const [term, setTerm] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(search.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [search]);
  const query = useInfiniteQuery({
    queryKey: queryKey(context, "documents", "allocation-invoices", clientId, term),
    queryFn: ({ pageParam, signal }) => documentsApi.allocationInvoices(store.api, context, clientId!, term, pageParam, signal),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => last.has_more ? pages.reduce((sum, page) => sum + page.data.length, 0) : undefined,
    enabled: enabled && clientId !== null,
    retry: false,
  });
  return { ...query, termPending: search.trim() !== term, searching: search.trim() !== term || query.isFetching };
}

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
  filters?: {
    q?: string;
    po_number?: string;
    currency?: string;
    total_min_minor?: number;
    total_max_minor?: number;
    balance_min_minor?: number;
    balance_max_minor?: number;
    due_from?: string;
    due_to?: string;
    overdue_min_days?: number;
    retention_status?: string;
  },
) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "documents", kind, filters ?? null),
    queryFn: ({ signal }) =>
      documentsApi.listAny(store.api, context, kind, signal, filters),
    enabled,
    retry: false,
  });
}
export function useAnyDocumentsInfinite(
  kind: "invoice" | "quote" | "credit_note",
  enabled: boolean,
  filters?: Parameters<typeof documentsApi.listAnyPaged>[4],
) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useInfiniteQuery({
    queryKey: queryKey(context, "documents", kind, "pipeline-pages", filters ?? null),
    queryFn: ({ pageParam, signal }) => documentsApi.listAnyPaged(store.api, context, kind, signal, { ...filters, limit: 100, offset: pageParam }),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((sum, page) => sum + page.data.length, 0);
      return loaded < last.total && last.data.length > 0 ? loaded : undefined;
    },
    enabled,
    retry: false,
  });
}

export function useAnyDocumentsPaged(
  kind: "invoice" | "quote" | "credit_note",
  enabled = true,
  filters?: {
    q?: string;
    po_number?: string;
    currency?: string;
    total_min_minor?: number;
    total_max_minor?: number;
    balance_min_minor?: number;
    balance_max_minor?: number;
    due_from?: string;
    due_to?: string;
    overdue_min_days?: number;
    retention_status?: string;
    archived?: boolean;
    status?: string;
    client_name?: string;
    issue_from?: string;
    issue_to?: string;
    sort?: string;
    desc?: boolean;
    limit?: number;
    offset?: number;
  },
) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "documents", kind, "paged", filters ?? null),
    queryFn: ({ signal }) =>
      documentsApi.listAnyPaged(store.api, context, kind, signal, filters),
    enabled,
    retry: false,
  });
}
export function useDocumentCustomerOptions(kind: "invoice" | "quote" | "credit_note", archived: boolean) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const [input, setInput] = useState("");
  const [term, setTerm] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(input.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [input]);
  const query = useQuery({
    queryKey: queryKey(context, "documents", kind, "customer-options", archived, term),
    queryFn: ({ signal }) => documentsApi.customerOptions(store.api, context, kind, archived, term, signal),
    retry: false,
  });
  return { ...query, customers: input.trim() === term ? query.data?.customers ?? [] : [], setInput, isSearching: query.isFetching || input.trim() !== term };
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
export function usePayments(
  invoiceId?: number,
  enabled = true,
  dateRange?: { date_from?: string; date_to?: string },
) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(
      context,
      "payments",
      invoiceId ?? "all",
      invoiceId === undefined ? (dateRange?.date_from ?? "") : "",
      invoiceId === undefined ? (dateRange?.date_to ?? "") : "",
    ),
    queryFn: ({ signal }) =>
      paymentsApi.list(store.api, context, signal, invoiceId, dateRange),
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
        "customer-credits",
        "customer-credit-summary",
        "customer-credit-cash-entries",
        "customer-credit-applications",
        "customer-credit-refunds",
        "invoice-credit-applications",
        "dashboard",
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
