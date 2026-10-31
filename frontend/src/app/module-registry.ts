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
import type { NavigationItem } from "../layouts/app-shell";
export const moduleRegistry = [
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
  { id: "payment-applications", label: "Payment Applications", icon: FileSpreadsheet },
  { id: "doc_stamper", label: "Doc Stamper", icon: Stamp },
  { id: "team", label: "Team & Accounts", icon: Users },
] as const;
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
  return (
    role === undefined || canReadBackOffice(role) || cashierModules.includes(id)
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
  if (!moduleAllowedFor(id, role)) return false;
  if (id === "team") return true;
  if (id === "timesheets")
    return (
      enabled.includes("timesheets") ||
      enabled.includes("employees") ||
      enabled.includes("projects")
    );
  if (id === "payroll")
    return enabled.includes("payroll") || enabled.includes("employees");
  if (id === "payment-applications" || id === "payment_applications")
    return (
      enabled.includes("payment-applications") ||
      enabled.includes("payment_applications") ||
      enabled.includes("invoices") ||
      enabled.includes("projects") ||
      enabled.includes("retention")
    );
  return enabled.includes(id);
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
        const href = `/org/${orgId}/${module.id}`;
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
