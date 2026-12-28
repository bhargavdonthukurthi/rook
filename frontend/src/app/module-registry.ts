import {
  Banknote,
  BarChart3,
  BookUser,
  Boxes,
  ClipboardCheck,
  Clock,
  FileText,
  FolderKanban,
  IdCard,
  LayoutDashboard,
  PackageOpen,
  ReceiptText,
  ScrollText,
  Settings,
  ShieldCheck,
  ShoppingCart,
  Stamp,
  Tags,
  Truck,
  Users,
  Wallet,
} from "lucide-react";
import type { Role } from "../api/contracts";
import { can, canReadBackOffice } from "../auth/permissions";
import {
  missingRequirements,
  normalizeModuleId,
} from "../features/organizations/module-rules";
import { moduleLabels } from "../features/organizations/presets";
import type { NavigationGroup, NavigationItem } from "../layouts/app-shell";
import type { SearchContextMeta } from "../layouts/command-palette";
export interface ModuleRegistryItem {
  id: string;
  label: string;
  icon: typeof LayoutDashboard;
  group?: NavigationGroup;
  /** Route segment when URL differs from canonical module ID (e.g. `payment-applications`). */
  route?: string;
  /** Contextual search placeholder/label (omitted for modules without contextual search). */
  searchLabel?: string;
  /** True only when `workspace-search.ts` collects cached entries for this exact module ID. */
  supportsPaletteScope?: boolean;
}
export const moduleRegistry: readonly ModuleRegistryItem[] = [
  { id: "dashboard", label: "Dashboard", icon: LayoutDashboard, group: "overview" },
  {
    id: "projects",
    label: "Projects",
    icon: FolderKanban,
    group: "work",
    searchLabel: "Search projects",
    supportsPaletteScope: true,
  },
  {
    id: "clients",
    label: "Clients",
    icon: Users,
    group: "work",
    searchLabel: "Search clients",
    supportsPaletteScope: true,
  },
  {
    id: "quotes",
    label: "Quotes",
    icon: FileText,
    group: "work",
    searchLabel: "Search quotations",
    supportsPaletteScope: true,
  },
  {
    id: "invoices",
    label: "Invoices",
    icon: ReceiptText,
    group: "work",
    searchLabel: "Search invoices",
    supportsPaletteScope: true,
  },
  {
    id: "payments",
    label: "Payments Received",
    icon: Wallet,
    group: "work",
    searchLabel: "Search payments",
  },
  {
    id: "price_book",
    label: "Price book",
    icon: Tags,
    group: "retail",
    searchLabel: "Search items",
    supportsPaletteScope: true,
  },
  {
    id: "customer_accounts",
    label: "Customer accounts",
    icon: BookUser,
    group: "retail",
    searchLabel: "Search customer accounts",
  },
  {
    id: "sales",
    label: "Sales",
    icon: ShoppingCart,
    group: "retail",
    searchLabel: "Search sales",
    supportsPaletteScope: true,
  },
  {
    id: "inventory",
    label: "Inventory",
    icon: Boxes,
    group: "retail",
    searchLabel: "Search inventory",
  },
  {
    id: "goods_ledger",
    label: "Goods held",
    icon: PackageOpen,
    group: "retail",
    searchLabel: "Search goods held",
  },
  {
    id: "suppliers",
    label: "Suppliers",
    icon: Truck,
    group: "retail",
    searchLabel: "Search suppliers",
  },
  {
    id: "employees",
    label: "Employees",
    icon: IdCard,
    group: "people",
    searchLabel: "Search employees",
    supportsPaletteScope: true,
  },
  {
    id: "timesheets",
    label: "Timesheets",
    icon: Clock,
    group: "people",
    searchLabel: "Search timesheets",
  },
  {
    id: "payroll",
    label: "Payroll",
    icon: Banknote,
    group: "people",
    searchLabel: "Search payroll",
  },
  {
    id: "letters",
    label: "Business Documents",
    icon: ScrollText,
    group: "documents",
    searchLabel: "Search letters",
  },
  {
    id: "payment_applications",
    label: "Payment Applications",
    icon: ClipboardCheck,
    group: "documents",
    route: "payment-applications",
    searchLabel: "Search payment applications",
  },
  { id: "doc_stamper", label: "Doc Stamper", icon: Stamp, group: "documents" },
  {
    id: "team",
    label: "Team & Accounts",
    icon: ShieldCheck,
    group: "admin",
    searchLabel: "Search team",
  },
];

export const moduleIcons: Record<string, typeof LayoutDashboard> =
  Object.fromEntries(moduleRegistry.map((item) => [item.id, item.icon]));

/**
 * Resolves contextual search metadata for a pathname directly from `moduleRegistry`.
 * Credit notes are kept explicitly distinct from invoices (document type `credit_notes`).
 */
export function resolveRouteSearchContext(
  pathname: string,
): SearchContextMeta | null {
  const match = pathname.match(/^\/org\/\d+\/([^/?#]+)/);
  const segment = match?.[1];
  if (!segment) return null;
  if (segment === "credit-notes") {
    return {
      moduleId: "credit_notes",
      label: "Search credit notes",
      supportsPaletteScope: false,
    };
  }
  if (segment === "notifications") {
    return {
      moduleId: "notifications",
      label: "Search notifications",
      supportsPaletteScope: false,
    };
  }
  const entry = moduleRegistry.find(
    (item) => (item.route ?? item.id) === segment,
  );
  if (!entry?.searchLabel) return null;
  return {
    moduleId: entry.id,
    label: entry.searchLabel,
    supportsPaletteScope: Boolean(entry.supportsPaletteScope),
  };
}
/**
 * What a cashier may open (docs/retail-api-contract.md, "Roles and the cashier"): the retail modules. The server answers
 * 403 to a cashier on everything else, so the screens are not offered. Payments received (`GET /payments`) is not
 * retail: it is closed to a cashier like the rest.
 */
const cashierModules: readonly string[] = [
  "clients",
  "customer_accounts",
  "sales",
  "price_book",
  "inventory",
  "goods_ledger",
];
/** Whether the role may open this module at all, whatever the organization has switched on. */
export function moduleAllowedFor(id: string, role: Role | undefined): boolean {
  const canonical = normalizeModuleId(id);
  return (
    role === undefined ||
    canReadBackOffice(role) ||
    cashierModules.includes(canonical)
  );
}
/** Settings and Team & Accounts (the organization's own pages) are closed to a cashier. */
export function settingsAllowedFor(role: Role | undefined): boolean {
  return role === undefined || canReadBackOffice(role);
}
/** `role` is optional only for callers that do not filter by role. */
export function moduleVisible(
  id: string,
  enabled: readonly string[],
  role?: Role,
): boolean {
  const canonical = normalizeModuleId(id);
  if (!moduleAllowedFor(canonical, role)) return false;
  if (canonical === "team") return true;
  const normalized = enabled.map(normalizeModuleId);
  if (canonical === "timesheets")
    return normalized.includes("timesheets") && normalized.includes("employees");
  if (canonical === "payroll")
    return normalized.includes("payroll") && normalized.includes("employees");
  if (canonical === "payment_applications")
    return (
      normalized.includes("payment_applications") &&
      normalized.includes("projects") &&
      normalized.includes("invoices")
    );
  return normalized.includes(canonical);
}
export function missingModuleDependencies(
  id: string,
  enabled: readonly string[],
): string[] {
  return missingRequirements(id, enabled).map(
    (req) => moduleLabels[req as keyof typeof moduleLabels] ?? req,
  );
}

export function navigation(
  orgId: number,
  enabled: readonly string[],
  pathname: string,
  role?: Role,
  search = "",
): NavigationItem[] {
  const reportsHref = `/org/${orgId}/reports`;
  const retailReports = `/org/${orgId}/sales/reports`;
  const showReports = role === undefined || can(role, "viewReports");
  const onReports =
    showReports && (pathname === reportsHref || pathname.startsWith(`${reportsHref}/`) ||
      pathname === retailReports || pathname.startsWith(`${retailReports}/`) ||
      new URLSearchParams(search).get("section") === "report");
  const settingsHref = `/org/${orgId}/settings`;
  return [
    ...moduleRegistry
      .filter((module) => moduleVisible(module.id, enabled, role))
      .map((module): NavigationItem => {
        const href = `/org/${orgId}/${module.route ?? module.id}`;
        return {
          label: module.label,
          icon: module.icon,
          href,
          group: module.group,
          current:
            (pathname === href || pathname.startsWith(`${href}/`)) &&
            !onReports,
        };
      }),
    ...(showReports
      ? [
          {
            label: "Reports",
            icon: BarChart3,
            href: reportsHref,
            group: "insights" as const,
            current: onReports,
          },
        ]
      : []),
    ...(settingsAllowedFor(role)
      ? [
          {
            label: "Settings",
            icon: Settings,
            href: settingsHref,
            group: "utility" as const,
            current:
              pathname === settingsHref ||
              pathname.startsWith(`${settingsHref}/`),
          },
        ]
      : []),
  ];
}
