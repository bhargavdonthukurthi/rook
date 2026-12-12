import { useMemo } from "react";
import { useNavigate } from "react-router-dom";
import {
  Boxes,
  Building2,
  ClipboardList,
  FileSpreadsheet,
  FolderKanban,
  HandCoins,
  Plus,
  Receipt,
  ShoppingCart,
  Stamp,
  Tags,
  Truck,
  Wallet,
} from "lucide-react";
import type { Organization, Role } from "../api/contracts";
import { canEditNonRetail, canEditRecords } from "../auth/permissions";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../design-system";
import { moduleVisible } from "./module-registry";

type QuickAction = {
  id: string;
  label: string;
  description: string;
  to: string;
  icon: typeof Plus;
  group: "retail" | "subcontracting";
};

export function QuickCreateMenu({
  orgId,
  organization,
  modules,
  role,
}: {
  orgId: number;
  organization: Organization;
  modules: readonly string[];
  role: Role | undefined;
}) {
  const navigate = useNavigate();
  const base = `/org/${orgId}`;
  const isRetailOrg = organization.business_type === "retail";

  const { primary, secondary } = useMemo(() => {
    const canRetail = role ? canEditRecords(role) : false;
    const canBackOffice = role ? canEditNonRetail(role) : false;
    const has = (mod: string) => moduleVisible(mod, modules, role);

    const retailItems: QuickAction[] = [];
    if (canRetail && (has("sales") || has("customer_accounts"))) {
      retailItems.push({
        id: "pos-sale",
        label: "New POS Sale",
        description: "Open counter billing",
        to: `${base}/sales/new`,
        icon: ShoppingCart,
        group: "retail",
      });
    }
    if (canRetail && has("customer_accounts")) {
      retailItems.push({
        id: "customer-account",
        label: "Customer Account",
        description: "Record payment or credit sale",
        to: `${base}/customer_accounts`,
        icon: HandCoins,
        group: "retail",
      });
    }
    if (canRetail && has("price_book")) {
      retailItems.push({
        id: "price-book",
        label: "Price Book Item",
        description: "Add product or service",
        to: `${base}/price_book?new=1`,
        icon: Tags,
        group: "retail",
      });
    }
    if (canRetail && has("suppliers")) {
      retailItems.push({
        id: "supplier-bill",
        label: "New Supplier",
        description: "Add vendor & record bills",
        to: `${base}/suppliers?new=1`,
        icon: Truck,
        group: "retail",
      });
    }
    if (canRetail && has("inventory")) {
      retailItems.push({
        id: "inventory",
        label: "Stock Adjustment",
        description: "Add or adjust stock levels",
        to: `${base}/inventory`,
        icon: Boxes,
        group: "retail",
      });
    }

    const subItems: QuickAction[] = [];
    if (canBackOffice && has("quotes")) {
      subItems.push({
        id: "quote",
        label: "New Quote",
        description: "Draft a client estimate",
        to: `${base}/quotes/new`,
        icon: FileSpreadsheet,
        group: "subcontracting",
      });
    }
    if (canBackOffice && has("invoices")) {
      subItems.push({
        id: "invoice",
        label: "New Invoice",
        description: "Bill a client or project",
        to: `${base}/invoices/new`,
        icon: Receipt,
        group: "subcontracting",
      });
    }
    if (canBackOffice && has("payment_applications")) {
      subItems.push({
        id: "payment-application",
        label: "Payment Application",
        description: "Progress billing / IPC",
        to: `${base}/payment-applications/new`,
        icon: ClipboardList,
        group: "subcontracting",
      });
    }
    if (canBackOffice && has("projects")) {
      subItems.push({
        id: "project",
        label: "New Project",
        description: "Create or manage jobs",
        to: `${base}/projects?new=1`,
        icon: FolderKanban,
        group: "subcontracting",
      });
    }
    if (canBackOffice && has("clients")) {
      subItems.push({
        id: "client",
        label: "New Client",
        description: "Add a client record",
        to: `${base}/clients?new=1`,
        icon: Building2,
        group: "subcontracting",
      });
    }
    if (canBackOffice && has("payments")) {
      subItems.push({
        id: "payment",
        label: "Payments Received",
        description: "Log an invoice payment",
        to: `${base}/payments`,
        icon: Wallet,
        group: "subcontracting",
      });
    }
    if (canBackOffice && has("doc_stamper")) {
      subItems.push({
        id: "doc-stamper",
        label: "Doc Stamper",
        description: "Apply official seal & stamp",
        to: `${base}/doc_stamper`,
        icon: Stamp,
        group: "subcontracting",
      });
    }

    return isRetailOrg
      ? {
          primary: { title: "Retail & POS", items: retailItems },
          secondary: { title: "Billing & Projects", items: subItems },
        }
      : {
          primary: { title: "Billing & Projects", items: subItems },
          secondary: { title: "Retail & POS", items: retailItems },
        };
  }, [base, isRetailOrg, modules, role]);

  if (primary.items.length === 0 && secondary.items.length === 0) {
    return null;
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="primary"
          size="md"
          className="header-quick-create w-9 px-0 sm:w-auto sm:px-3"
          aria-label="Quick create New"
          title="Quick create"
        >
          <Plus size={16} strokeWidth={2.25} aria-hidden="true" />
          <span className="hidden sm:inline">New</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        {primary.items.length > 0 && (
          <>
            <DropdownMenuLabel>{primary.title}</DropdownMenuLabel>
            {primary.items.map((item) => {
              const Icon = item.icon;
              return (
                <DropdownMenuItem
                  key={item.id}
                  icon={<Icon size={15} />}
                  description={item.description}
                  onSelect={() => void navigate(item.to)}
                >
                  {item.label}
                </DropdownMenuItem>
              );
            })}
          </>
        )}
        {primary.items.length > 0 && secondary.items.length > 0 && (
          <DropdownMenuSeparator />
        )}
        {secondary.items.length > 0 && (
          <>
            <DropdownMenuLabel>{secondary.title}</DropdownMenuLabel>
            {secondary.items.map((item) => {
              const Icon = item.icon;
              return (
                <DropdownMenuItem
                  key={item.id}
                  icon={<Icon size={15} />}
                  description={item.description}
                  onSelect={() => void navigate(item.to)}
                >
                  {item.label}
                </DropdownMenuItem>
              );
            })}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
