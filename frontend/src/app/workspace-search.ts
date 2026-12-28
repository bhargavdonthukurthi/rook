import { useMemo } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { RequestContext } from "../api/client";
import type { Organization, Role } from "../api/contracts";
import type { SearchEntry, WorkspaceSearch } from "../layouts/command-palette";
import { moduleVisible, settingsAllowedFor } from "./module-registry";
import { deriveCapabilities } from "./capabilities";
import {
  SETTINGS_REGISTRY,
  isSettingAvailable,
  localizeSettingsSection,
} from "../features/settings/settings-registry";
import {
  SETTINGS_SEARCH_ITEMS,
  isInternalSettingAvailable,
} from "../features/settings/settings-search";
import { canEditNonRetail, canEditRecords, canUseCounter } from "../auth/permissions";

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
          moduleId: "clients",
          label: display,
          detail: display !== legal ? legal : text(row.contact_name),
          href: `${base}/clients/${id}`,
        });
      }
    } else if (resource === "projects" && moduleVisible("projects", modules, role)) {
      for (const row of rows(data)) {
        const id = rowId(row.id);
        const name = text(row.name);
        if (id === null || !name) continue;
        add({
          id: `project:${id}`,
          group: "Project",
          moduleId: "projects",
          label: name,
          detail: text(row.tagline) || text(row.status),
          href: `${base}/projects/${id}`,
        });
      }
    } else if (resource === "documents") {
      const kind = part === "invoice" || part === "quote" ? part : null;
      const module = kind === "invoice" ? "invoices" : "quotes";
      if (!kind || !moduleVisible(module, modules, role)) continue;
      for (const row of rows(data)) {
        const id = rowId(row.id);
        if (id === null) continue;
        add({
          id: `${kind}:${id}`,
          group: kind === "invoice" ? "Invoice" : "Quote",
          moduleId: module,
          label:
            text(row.reference) ||
            `${kind === "invoice" ? "Invoice" : "Quote"} ${id}`,
          detail: text(row.recipient) || text(row.project),
          href: `${base}/${module}/${id}`,
        });
      }
    } else if (
      resource === "employees" &&
      moduleVisible("employees", modules, role)
    ) {
      for (const row of rows(data)) {
        const id = rowId(row.id);
        const name = text(row.name);
        if (id === null || !name) continue;
        // Names and job titles only: contact details and identity numbers never enter search.
        add({
          id: `employee:${id}`,
          group: "Employee",
          moduleId: "employees",
          label: name,
          detail: text(row.role),
          href: `${base}/employees/${id}`,
        });
      }
    } else if (
      resource === "items" &&
      (part === "list" || part === "picker") &&
      moduleVisible("price_book", modules, role)
    ) {
      // Price-book pages cache a paged envelope ({ data: [...] }); only the names and SKUs already loaded are searched.
      for (const row of rows(isRecord(data) ? data.data : undefined)) {
        const id = rowId(row.id);
        const name = text(row.name);
        if (id === null || !name || text(row.archived_at)) continue;
        add({
          id: `item:${id}`,
          group: "Item",
          moduleId: "price_book",
          label: name,
          detail: text(row.sku) || text(row.category),
          href: `${base}/price_book`,
        });
      }
    } else if (
      resource === "sales" &&
      part === "list" &&
      moduleVisible("sales", modules, role)
    ) {
      // The sales register caches a paged envelope; only the bills and customers already loaded are searched.
      for (const row of rows(isRecord(data) ? data.data : undefined)) {
        const id = rowId(row.id);
        const reference = text(row.reference_no);
        if (id === null || !reference) continue;
        add({
          id: `sale:${id}`,
          group: "Sale",
          moduleId: "sales",
          label: reference,
          detail: text(row.client_name),
          href: `${base}/sales/${id}`,
        });
      }
    }
  }
  return entries;
}

/** Static destinations (settings tabs and quick actions) scoped to the organization. */
export function collectStaticSearchEntries(
  orgId: number | null,
  modules: readonly string[],
  role?: Role,
  organization?:
    | (Pick<Organization, "meta_json"> & {
        currency?: string;
        business_type?: string;
      })
    | null,
): SearchEntry[] {
  if (orgId === null) return [];
  const base = `/org/${orgId}`;
  const entries: SearchEntry[] = [];
  const capabilities = deriveCapabilities(modules, organization, role);

  // Settings sections driven directly from SETTINGS_REGISTRY so search never drifts from Settings nav
  if (settingsAllowedFor(role)) {
    const sectionTitles = new Map<string, string>();
    for (const rawItem of SETTINGS_REGISTRY) {
      if (!isSettingAvailable(rawItem, modules, organization, role)) continue;
      const item = localizeSettingsSection(rawItem, organization);
      sectionTitles.set(item.id, item.label);
      entries.push({
        id: `settings:${item.id}`,
        group: "Settings",
        label: item.label,
        detail: item.subtitle,
        href: `${base}/settings/${item.id}`,
        keywords: item.keywords,
      });
    }
    for (const internalItem of SETTINGS_SEARCH_ITEMS) {
      if (!isInternalSettingAvailable(internalItem, modules, organization, role)) {
        continue;
      }
      entries.push({
        id: `setting:${internalItem.id}`,
        group: "Setting",
        label: internalItem.title,
        detail: `${sectionTitles.get(internalItem.sectionId) ?? internalItem.sectionId} — ${internalItem.description}`,
        href: `${base}/settings/${internalItem.sectionId}?focus=${encodeURIComponent(internalItem.anchorId)}`,
        keywords: internalItem.synonyms.join(" "),
      });
    }
  }

  // Cross-module quick actions
  const canCreateNonRetail = role === undefined || canEditNonRetail(role);
  const canCreateRecords = role === undefined || canEditRecords(role);
  if (capabilities.invoices && canCreateNonRetail) {
    entries.push({
      id: "action:new-invoice",
      group: "Action",
      label: "Create Invoice",
      detail: "Draft and issue a new invoice",
      href: `${base}/invoices/new`,
      keywords: "new invoice create bill client charge",
    });
  }
  if (capabilities.quotes && canCreateNonRetail) {
    entries.push({
      id: "action:new-quote",
      group: "Action",
      label: "Create Quote",
      detail: "Create an estimate or quotation",
      href: `${base}/quotes/new`,
      keywords: "new quote quotation estimate proposal bid",
    });
  }
  if (capabilities.clients && canCreateRecords) {
    entries.push({
      id: "action:new-client",
      group: "Action",
      label: "Add Client",
      detail: "Add a new client or customer account",
      href: `${base}/clients`,
      keywords: "new client add customer business contact",
    });
  }
  if (capabilities.projects && canCreateNonRetail) {
    entries.push({
      id: "action:new-project",
      group: "Action",
      label: "Create Project",
      detail: "Start a new project or job track",
      href: `${base}/projects`,
      keywords: "new project job contract start engagement",
    });
  }
  if (capabilities.priceBook && canCreateRecords) {
    entries.push({
      id: "action:new-item",
      group: "Action",
      label: "Add Price Item",
      detail: "Add a product or rate to price book",
      href: `${base}/price_book`,
      keywords: "new price item product sku catalog rate inventory",
    });
  }
  if (
    capabilities.counterOrAccounts &&
    (role === undefined || canUseCounter(role))
  ) {
    entries.push({
      id: "action:counter",
      group: "Action",
      label: "Point of Sale Counter",
      detail: "Open retail POS counter for quick checkout",
      href: `${base}/sales/new`,
      keywords: "pos counter cash register retail checkout barcode sell",
    });
  }

  return entries;
}

/** Stable per-organization source for `AppShell`'s `search` prop. */
export function useWorkspaceSearch(
  context: RequestContext,
  modules: readonly string[],
  role?: Role,
  organization?: Pick<Organization, "meta_json"> | null,
): WorkspaceSearch {
  const queryClient = useQueryClient();
  return useMemo<WorkspaceSearch>(
    () => ({
      getEntries: () => [
        ...collectStaticSearchEntries(
          context.orgId,
          modules,
          role,
          organization,
        ),
        ...collectSearchEntries(queryClient, context, modules, role),
      ],
      subscribe: (listener) => queryClient.getQueryCache().subscribe(listener),
    }),
    [queryClient, context, modules, role, organization],
  );
}
