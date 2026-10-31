import {
  Banknote,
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
  Tags,
  Users,
  Wallet,
} from "lucide-react";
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
export function moduleVisible(id: string, enabled: readonly string[]): boolean {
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
): NavigationItem[] {
  return [
    ...moduleRegistry
      .filter((module) => moduleVisible(module.id, enabled))
      .map((module) => ({
        label: module.label,
        icon: module.icon,
        href: `/org/${orgId}/${module.id}`,
        current:
          pathname === `/org/${orgId}/${module.id}` ||
          pathname.startsWith(`/org/${orgId}/${module.id}/`),
      })),
    {
      label: "Settings",
      icon: Settings,
      href: `/org/${orgId}/settings`,
      current: pathname.startsWith(`/org/${orgId}/settings`),
    },
  ];
}
