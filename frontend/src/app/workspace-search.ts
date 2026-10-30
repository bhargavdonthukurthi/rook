import { useMemo } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { RequestContext } from "../api/client";
import type { Role } from "../api/contracts";
import type { SearchEntry, WorkspaceSearch } from "../layouts/command-palette";
import { moduleVisible } from "./module-registry";

/**
 * Global search source (design-standard 4.7, decision 9.7): reads ONLY query-cache data that
 * pages in this organization already loaded. It issues no requests and adds no endpoints.
 * Every cache key starts with the captured identity, so entries from another organization,
 * session or user can never be returned (AGENTS.md rule 14).
 */
const RESULT_LIMIT_PER_RESOURCE = 200;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}
function rowId(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : null;
}
function rows(data: unknown): Record<string, unknown>[] {
  return Array.isArray(data)
    ? data.filter(isRecord).slice(0, RESULT_LIMIT_PER_RESOURCE)
    : [];
}
function sameIdentity(key: readonly unknown[], context: RequestContext) {
  return (
    key[0] === context.sessionKey &&
    key[1] === context.userId &&
    key[2] === context.generation &&
    key[3] === context.orgId
  );
}

export function collectSearchEntries(
  queryClient: QueryClient,
  context: RequestContext,
  modules: readonly string[],
  role?: Role,
): SearchEntry[] {
  if (context.orgId === null) return [];
  const base = `/org/${context.orgId}`;
  const seen = new Set<string>();
  const entries: SearchEntry[] = [];
  const add = (entry: SearchEntry) => {
    if (seen.has(entry.id)) return;
    seen.add(entry.id);
    entries.push(entry);
  };
  const queries = queryClient
    .getQueryCache()
    .findAll({
      predicate: (query) =>
        query.queryKey.length > 4 && sameIdentity(query.queryKey, context),
    })
    .sort((a, b) => String(a.queryHash).localeCompare(String(b.queryHash)));
  for (const query of queries) {
    const resource = query.queryKey[4];
    const part = query.queryKey[5];
    const data = query.state.data;
    // A cashier lists customers but cannot open one (the customer record is a back-office read).
    if (
      resource === "clients" &&
      moduleVisible("clients", modules, role) &&
      role !== "cashier"
    ) {
      for (const row of rows(data)) {
        const id = rowId(row.id);
        const legal = text(row.name);
        if (id === null || !legal) continue;
        const meta = isRecord(row.meta_json) ? row.meta_json : {};
        const display = text(meta.display_name) || legal;
        add({
          id: `client:${id}`,
          group: "Client",
          label: display,
          detail: display !== legal ? legal : text(row.contact_name),
          href: `${base}/clients/${id}`,
        });
      }
    } else if (resource === "projects" && moduleVisible("projects", modules)) {
      for (const row of rows(data)) {
        const id = rowId(row.id);
        const name = text(row.name);
        if (id === null || !name) continue;
        add({
          id: `project:${id}`,
          group: "Project",
          label: name,
          detail: text(row.tagline) || text(row.status),
          href: `${base}/projects/${id}`,
        });
      }
    } else if (resource === "documents") {
      const kind = part === "invoice" || part === "quote" ? part : null;
      const module = kind === "invoice" ? "invoices" : "quotes";
      if (!kind || !moduleVisible(module, modules)) continue;
      for (const row of rows(data)) {
        const id = rowId(row.id);
        if (id === null) continue;
        add({
          id: `${kind}:${id}`,
          group: kind === "invoice" ? "Invoice" : "Quote",
          label:
            text(row.reference) ||
            `${kind === "invoice" ? "Invoice" : "Quote"} ${id}`,
          detail: text(row.recipient) || text(row.project),
          href: `${base}/${module}/${id}`,
        });
      }
    } else if (
      resource === "employees" &&
      moduleVisible("employees", modules)
    ) {
      for (const row of rows(data)) {
        const id = rowId(row.id);
        const name = text(row.name);
        if (id === null || !name) continue;
        // Names and job titles only: contact details and identity numbers never enter search.
        add({
          id: `employee:${id}`,
          group: "Employee",
          label: name,
          detail: text(row.role),
          href: `${base}/employees/${id}`,
        });
      }
    } else if (
      resource === "items" &&
      (part === "list" || part === "picker") &&
      moduleVisible("price_book", modules)
    ) {
      // Price-book pages cache a paged envelope ({ data: [...] }); only the names and SKUs already loaded are searched.
      for (const row of rows(isRecord(data) ? data.data : undefined)) {
        const id = rowId(row.id);
        const name = text(row.name);
        if (id === null || !name || text(row.archived_at)) continue;
        add({
          id: `item:${id}`,
          group: "Item",
          label: name,
          detail: text(row.sku) || text(row.category),
          href: `${base}/price_book`,
        });
      }
    } else if (
      resource === "sales" &&
      part === "list" &&
      moduleVisible("sales", modules)
    ) {
      // The sales register caches a paged envelope; only the bills and customers already loaded are searched.
      for (const row of rows(isRecord(data) ? data.data : undefined)) {
        const id = rowId(row.id);
        const reference = text(row.reference_no);
        if (id === null || !reference) continue;
        add({
          id: `sale:${id}`,
          group: "Sale",
          label: reference,
          detail: text(row.client_name),
          href: `${base}/sales/${id}`,
        });
      }
    }
  }
  return entries;
}

/** Stable per-organization source for `AppShell`'s `search` prop. */
export function useWorkspaceSearch(
  context: RequestContext,
  modules: readonly string[],
  role?: Role,
): WorkspaceSearch {
  const queryClient = useQueryClient();
  return useMemo<WorkspaceSearch>(
    () => ({
      getEntries: () =>
        collectSearchEntries(queryClient, context, modules, role),
      subscribe: (listener) => queryClient.getQueryCache().subscribe(listener),
    }),
    [queryClient, context, modules, role],
  );
}
