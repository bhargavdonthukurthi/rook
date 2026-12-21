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
  { id: "suppliers", label: "Suppliers", icon: Truck },
  { id: "employees", label: "Employees", icon: Contact },
  { id: "timesheets", label: "Timesheets", icon: Clock },
  { id: "payroll", label: "Payroll", icon: Banknote },
  { id: "letters", label: "Business Documents", icon: FileText },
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
  return [
    ...moduleRegistry
      .filter((module) => moduleVisible(module.id, enabled, role))
      .map((module): NavigationItem => {
        const href = `/org/${orgId}/${module.route ?? module.id}`;
        return {
          label: module.label,
          icon: module.icon,
          href,
          current:
            (pathname === href || pathname.startsWith(`${href}/`)) &&
            !onReports,
        };
      }),
    ...(showReports ? [{ label: "Reports", icon: BarChart3, href: reportsHref, current: onReports }] : []),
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
