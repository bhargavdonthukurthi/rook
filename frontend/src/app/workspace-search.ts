import { useMemo } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { RequestContext } from "../api/client";
import type { Role } from "../api/contracts";
import type { SearchEntry, WorkspaceSearch } from "../layouts/command-palette";
import { moduleVisible, settingsAllowedFor } from "./module-registry";
import { canEditRecords, canManage } from "../auth/permissions";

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

/** Static destinations (settings tabs and quick actions) scoped to the organization. */
export function collectStaticSearchEntries(
  orgId: number | null,
  modules: readonly string[],
  role?: Role,
): SearchEntry[] {
  if (orgId === null) return [];
  const base = `/org/${orgId}`;
  const entries: SearchEntry[] = [];

  // Settings sections across all functional areas, filtered by module and role
  if (settingsAllowedFor(role)) {
    entries.push(
      {
        id: "settings:profile",
        group: "Settings",
        label: "Organization Profile",
        detail: "Company legal name, tax registration & physical headquarters",
        href: `${base}/settings/profile`,
        keywords: "profile legal company name tax registration trn vat gst headquarters address country timezone identity",
      },
      {
        id: "settings:branding",
        group: "Settings",
        label: "Branding & Assets",
        detail: "Logos, document stamp, signature & brand color",
        href: `${base}/settings/branding`,
        keywords: "branding logo stamp signature theme color brand assets pdf document template",
      },
      {
        id: "settings:general",
        group: "Settings",
        label: "General Preferences",
        detail: "Currency, date format, document numbering prefixes & timezones",
        href: `${base}/settings/general`,
        keywords: "general preferences currency timezone date format numbering prefix symbol aed inr usd eur",
      },
    );

    if (
      modules.some((m) =>
        ["sales", "price_book", "customer_accounts", "inventory"].includes(m),
      )
    ) {
      entries.push({
        id: "settings:outlets",
        group: "Settings",
        label: "Outlets & Staff",
        detail: "Branches, physical locations, registers & staff assignments",
        href: `${base}/settings/outlets`,
        keywords: "outlets staff branches registers counter cashier pos store location",
      });
    }

    if (
      modules.some((m) =>
        ["invoices", "payments", "sales", "customer_accounts"].includes(m),
      )
    ) {
      entries.push({
        id: "settings:payments",
        group: "Settings",
        label: "Payment Modes",
        detail: "Accepted payment methods, bank accounts & UPI",
        href: `${base}/settings/payments`,
        keywords: "payment modes bank accounts upi cash card methods transfer iban ifsc",
      });
    }

    if (
      modules.some((m) =>
        ["invoices", "quotes", "sales", "payment-applications"].includes(m),
      )
    ) {
      entries.push({
        id: "settings:taxes",
        group: "Settings",
        label: "Taxes & VAT",
        detail: "Tax rates, VAT rules, GST configuration & exemptions",
        href: `${base}/settings/taxes`,
        keywords: "taxes vat tax rates rules gst exemptions 5% 15% 18% fta zatca sst",
      });
    }

    entries.push({
      id: "settings:modules",
      group: "Settings",
      label: "Modules & Features",
      detail: "Enable or disable workspace modules & industry presets",
      href: `${base}/settings/modules`,
      keywords: "modules features enable disable presets toggle retail inventory agency subcontracting",
    });

    if (
      role &&
      canManage(role) &&
      modules.some((m) => ["invoices", "payments", "sales"].includes(m))
    ) {
      entries.push({
        id: "settings:accounting",
        group: "Settings",
        label: "Accounting & Tally",
        detail: "Tally ERP / Prime XML export & ledger mapping",
        href: `${base}/settings/accounting`,
        keywords: "accounting tally prime xml export ledger mapping sync erp daybook",
      });
    }

    if (role && canManage(role)) {
      entries.push({
        id: "settings:security",
        group: "Settings",
        label: "Security & Access",
        detail: "API keys, authentication sessions & security logs",
        href: `${base}/settings/security`,
        keywords: "security access api keys sessions audit tokens password compliance",
      });
      entries.push({
        id: "settings:api",
        group: "Settings",
        label: "Integrations & API",
        detail: "Scoped programmatic API tokens & developer access",
        href: `${base}/settings/api`,
        keywords: "api integrations tokens keys developer webhooks rest secret",
      });
    }

    if (role && canEditRecords(role)) {
      entries.push({
        id: "settings:notifications",
        group: "Settings",
        label: "Notifications",
        detail: "Client email & SMS drafts, customer receipts & automated outbox",
        href: `${base}/settings/notifications`,
        keywords: "notifications email sms drafts receipts outbox automation alerts",
      });
    }

    if (role === "owner") {
      entries.push({
        id: "settings:data",
        group: "Settings",
        label: "Data & Export",
        detail: "Full workspace JSON export & organization lifecycle",
        href: `${base}/settings/data`,
        keywords: "data export json backup download lifecycle offboarding archive",
      });
    }
  }

  // Cross-module quick actions
  if (moduleVisible("invoices", modules, role)) {
    entries.push({
      id: "action:new-invoice",
      group: "Action",
      label: "Create Invoice",
      detail: "Draft and issue a new invoice",
      href: `${base}/invoices/new`,
      keywords: "new invoice create bill client charge",
    });
  }
  if (moduleVisible("quotes", modules, role)) {
    entries.push({
      id: "action:new-quote",
      group: "Action",
      label: "Create Quote",
      detail: "Create an estimate or quotation",
      href: `${base}/quotes/new`,
      keywords: "new quote quotation estimate proposal bid",
    });
  }
  if (moduleVisible("clients", modules, role) && role !== "cashier") {
    entries.push({
      id: "action:new-client",
      group: "Action",
      label: "Add Client",
      detail: "Add a new client or customer account",
      href: `${base}/clients/new`,
      keywords: "new client add customer business contact",
    });
  }
  if (moduleVisible("projects", modules, role)) {
    entries.push({
      id: "action:new-project",
      group: "Action",
      label: "Create Project",
      detail: "Start a new project or job track",
      href: `${base}/projects/new`,
      keywords: "new project job contract start engagement",
    });
  }
  if (moduleVisible("price_book", modules, role)) {
    entries.push({
      id: "action:new-item",
      group: "Action",
      label: "Add Price Item",
      detail: "Add a product or rate to price book",
      href: `${base}/price_book/new`,
      keywords: "new price item product sku catalog rate inventory",
    });
  }
  if (moduleVisible("sales", modules, role)) {
    entries.push({
      id: "action:counter",
      group: "Action",
      label: "Point of Sale Counter",
      detail: "Open retail POS counter for quick checkout",
      href: `${base}/counter`,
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
): WorkspaceSearch {
  const queryClient = useQueryClient();
  return useMemo<WorkspaceSearch>(
    () => ({
      getEntries: () => [
        ...collectStaticSearchEntries(context.orgId, modules, role),
        ...collectSearchEntries(queryClient, context, modules, role),
      ],
      subscribe: (listener) => queryClient.getQueryCache().subscribe(listener),
    }),
    [queryClient, context, modules, role],
  );
}
