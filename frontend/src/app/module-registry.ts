import {
  Banknote,
  BarChart3,
  Boxes,
  Building2,
  Clock,
  Contact,
  FileSpreadsheet,
  FileText,
  FolderKanban,
  HandCoins,
  LayoutDashboard,
  PackageOpen,
  Receipt,
  Stamp,
  Settings,
  ShoppingCart,
  Tags,
  Users,
  Wallet,
} from "lucide-react";
import type { Role } from "../api/contracts";
import { can, canReadBackOffice } from "../auth/permissions";
import { normalizeModuleId } from "../features/organizations/module-rules";
import type { NavigationItem } from "../layouts/app-shell";
export interface ModuleRegistryItem {
  id: string;
  label: string;
  icon: typeof LayoutDashboard;
  /** Route segment when URL differs from canonical module ID (e.g. `payment-applications`). */
  route?: string;
}
export const moduleRegistry: readonly ModuleRegistryItem[] = [
  { id: "dashboard", label: "Dashboard", icon: LayoutDashboard },
  { id: "projects", label: "Projects", icon: FolderKanban },
  { id: "clients", label: "Clients", icon: Building2 },
  { id: "quotes", label: "Quotes", icon: FileSpreadsheet },
  { id: "invoices", label: "Invoices", icon: Receipt },
  { id: "payments", label: "Payments Received", icon: Wallet },
  { id: "price_book", label: "Price book", icon: Tags },
  { id: "customer_accounts", label: "Customer accounts", icon: HandCoins },
  { id: "sales", label: "Sales", icon: ShoppingCart },
  { id: "inventory", label: "Inventory", icon: Boxes },
  { id: "goods_ledger", label: "Goods held", icon: PackageOpen },
  { id: "employees", label: "Employees", icon: Contact },
  { id: "timesheets", label: "Timesheets", icon: Clock },
  { id: "payroll", label: "Payroll", icon: Banknote },
  { id: "letters", label: "Letters", icon: FileText },
  {
    id: "payment_applications",
    label: "Payment Applications",
    icon: FileSpreadsheet,
    route: "payment-applications",
  },
  { id: "doc_stamper", label: "Doc Stamper", icon: Stamp },
  { id: "team", label: "Team & Accounts", icon: Users },
];
/**
 * What a cashier may open (docs/retail-api-contract.md, "Roles and the cashier"): the retail modules. The server answers
 * 403 to a cashier on everything else, so the screens are not offered. Payments received (`GET /payments`) is not
 * retail: it is closed to a cashier like the rest.
 */
const cashierModules: readonly string[] = [
  "dashboard",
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
  if (canonical === "customer_accounts")
    return (
      normalized.includes("customer_accounts") &&
      normalized.includes("clients")
    );
  if (canonical === "sales")
    return (
      normalized.includes("sales") &&
      normalized.includes("customer_accounts") &&
      normalized.includes("clients")
    );
  if (canonical === "inventory")
    return (
      normalized.includes("inventory") &&
      normalized.includes("price_book")
    );
  if (canonical === "goods_ledger")
    return (
      normalized.includes("goods_ledger") &&
      normalized.includes("clients")
    );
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
export function navigation(
  orgId: number,
  enabled: readonly string[],
  pathname: string,
  role?: Role,
): NavigationItem[] {
  // Reports live under the Sales module (`/sales/reports/...`): the Sales entry is not "current" there, the Reports entry is.
  const reportsHref = `/org/${orgId}/sales/reports`;
  const onReports =
    pathname === reportsHref || pathname.startsWith(`${reportsHref}/`);
  return [
    ...moduleRegistry
      .filter((module) => moduleVisible(module.id, enabled, role))
      .flatMap((module): NavigationItem[] => {
        const href = `/org/${orgId}/${module.route ?? module.id}`;
        const item: NavigationItem = {
          label: module.label,
          icon: module.icon,
          href,
          current:
            (pathname === href || pathname.startsWith(`${href}/`)) &&
            !(module.id === "sales" && onReports),
        };
        // A cashier gets no Reports entry (its day totals are reached from the Sales page); everyone who reads reports does.
        return module.id === "sales" &&
          (role === undefined || can(role, "viewReports"))
          ? [
              item,
              { label: "Reports", icon: BarChart3, href: reportsHref, current: onReports },
            ]
          : [item];
      }),
    ...(settingsAllowedFor(role)
      ? [
          {
            label: "Settings",
            icon: Settings,
            href: `/org/${orgId}/settings`,
            current: pathname.startsWith(`/org/${orgId}/settings`),
          },
        ]
      : []),
  ];
}
