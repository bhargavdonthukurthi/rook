import { useMemo, useState, useSyncExternalStore } from "react";
import { useNavigate } from "react-router-dom";
import { Plus } from "lucide-react";
import type { Organization, Role } from "../api/contracts";
import { canEditNonRetail, canEditRecords } from "../auth/permissions";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
  TextTooltip,
} from "../design-system";
import { moduleIcons, moduleVisible } from "./module-registry";

type QuickActionCategoryId = "billing" | "business" | "workforce" | "documents";

type QuickAction = {
  id: string;
  label: string;
  to: string;
  icon: typeof Plus;
  category: QuickActionCategoryId;
};

type QuickActionGroup = {
  id: QuickActionCategoryId;
  title: string;
  items: QuickAction[];
};

const MOBILE_QUERY = "(max-width: 767px)";

function subscribeMobile(onChange: () => void) {
  const media = window.matchMedia(MOBILE_QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

function isMobileViewport() {
  return typeof window !== "undefined" && window.matchMedia(MOBILE_QUERY).matches;
}

const CATEGORY_ORDER: ReadonlyArray<{
  id: QuickActionCategoryId;
  title: string;
}> = [
  { id: "billing", title: "Billing" },
  { id: "business", title: "Business" },
  { id: "workforce", title: "Workforce" },
  { id: "documents", title: "Documents" },
];

/**
 * Splits non-empty categories into at most 3 balanced columns.
 * When 4 categories are visible, the last two share column 3 so there is no orphan row.
 */
function buildColumns(groups: QuickActionGroup[]): QuickActionGroup[][] {
  if (groups.length <= 3) return groups.map((group) => [group]);
  return [groups.slice(0, 1), groups.slice(1, 2), groups.slice(2)];
}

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
  const isMobile = useSyncExternalStore(
    subscribeMobile,
    isMobileViewport,
    () => false,
  );
  const [sheetOpen, setSheetOpen] = useState(false);
  const base = `/org/${orgId}`;
  const isRetailOrg = organization.business_type === "retail";

  const groups = useMemo<QuickActionGroup[]>(() => {
    const canRetail = role ? canEditRecords(role) : false;
    const canBackOffice = role ? canEditNonRetail(role) : false;
    const has = (mod: string) => moduleVisible(mod, modules, role);
    const iconFor = (mod: string) => moduleIcons[mod] ?? Plus;

    const actions: QuickAction[] = [];

    const addRetailBilling = () => {
      if (canRetail && (has("sales") || has("customer_accounts"))) {
        actions.push({
          id: "pos-sale",
          label: "New POS Sale",
          to: `${base}/sales/new`,
          icon: iconFor("sales"),
          category: "billing",
        });
      }
      if (canRetail && has("customer_accounts")) {
        actions.push({
          id: "customer-account",
          label: "Customer Account",
          to: `${base}/customer_accounts`,
          icon: iconFor("customer_accounts"),
          category: "billing",
        });
      }
    };

    const addBackOfficeBilling = () => {
      if (canBackOffice && has("quotes")) {
        actions.push({
          id: "quote",
          label: "New Quote",
          to: `${base}/quotes/new`,
          icon: iconFor("quotes"),
          category: "billing",
        });
      }
      if (canBackOffice && has("invoices")) {
        actions.push({
          id: "invoice",
          label: "New Invoice",
          to: `${base}/invoices/new`,
          icon: iconFor("invoices"),
          category: "billing",
        });
      }
      if (canBackOffice && has("payment_applications")) {
        actions.push({
          id: "payment-application",
          label: "Payment Application",
          to: `${base}/payment-applications/new`,
          icon: iconFor("payment_applications"),
          category: "billing",
        });
      }
      if (canBackOffice && has("payments")) {
        actions.push({
          id: "payment",
          label: "Payments Received",
          to: `${base}/payments`,
          icon: iconFor("payments"),
          category: "billing",
        });
      }
    };

    const addRetailBusiness = () => {
      if (canRetail && has("price_book")) {
        actions.push({
          id: "price-book",
          label: "Price Book Item",
          to: `${base}/price_book?new=1`,
          icon: iconFor("price_book"),
          category: "business",
        });
      }
      if (canRetail && has("suppliers")) {
        actions.push({
          id: "supplier-bill",
          label: "New Supplier",
          to: `${base}/suppliers?new=1`,
          icon: iconFor("suppliers"),
          category: "business",
        });
      }
      if (canRetail && has("inventory")) {
        actions.push({
          id: "inventory",
          label: "Stock Adjustment",
          to: `${base}/inventory`,
          icon: iconFor("inventory"),
          category: "business",
        });
      }
    };

    const addBackOfficeBusiness = () => {
      if (canBackOffice && has("clients")) {
        actions.push({
          id: "client",
          label: "New Client",
          to: `${base}/clients?new=1`,
          icon: iconFor("clients"),
          category: "business",
        });
      }
      if (canBackOffice && has("projects")) {
        actions.push({
          id: "project",
          label: "New Project",
          to: `${base}/projects?new=1`,
          icon: iconFor("projects"),
          category: "business",
        });
      }
    };

    if (isRetailOrg) {
      addRetailBilling();
      addBackOfficeBilling();
      addRetailBusiness();
      addBackOfficeBusiness();
    } else {
      addBackOfficeBilling();
      addRetailBilling();
      addBackOfficeBusiness();
      addRetailBusiness();
    }

    if (canBackOffice && has("employees")) {
      actions.push({
        id: "employee",
        label: "Add Employee",
        to: `${base}/employees`,
        icon: iconFor("employees"),
        category: "workforce",
      });
    }
    if (canBackOffice && has("timesheets")) {
      actions.push({
        id: "timesheet",
        label: "Log Timesheet",
        to: `${base}/timesheets`,
        icon: iconFor("timesheets"),
        category: "workforce",
      });
    }
    if (canBackOffice && has("payroll")) {
      actions.push({
        id: "payroll",
        label: "New Pay Run",
        to: `${base}/payroll`,
        icon: iconFor("payroll"),
        category: "workforce",
      });
    }

    if (canBackOffice && has("letters")) {
      actions.push({
        id: "letter",
        label: "New Document",
        to: `${base}/letters/compose?template=starter-letter-other`,
        icon: iconFor("letters"),
        category: "documents",
      });
    }
    if (canBackOffice && has("doc_stamper")) {
      actions.push({
        id: "doc-stamper",
        label: "Doc Stamper",
        to: `${base}/doc_stamper`,
        icon: iconFor("doc_stamper"),
        category: "documents",
      });
    }

    return CATEGORY_ORDER.map((category) => ({
      id: category.id,
      title: category.title,
      items: actions.filter((action) => action.category === category.id),
    })).filter((group) => group.items.length > 0);
  }, [base, isRetailOrg, modules, role]);

  if (groups.length === 0) {
    return null;
  }

  const columns = buildColumns(groups);

  const triggerButton = (
    <Button
      type="button"
      variant="primary"
      size="md"
      className="header-quick-create"
      aria-label="Create new"
    >
      <Plus size={16} strokeWidth={2.25} aria-hidden="true" />
    </Button>
  );

  if (isMobile) {
    return (
      <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
        <TextTooltip text="Quick create" side="bottom" sideOffset={6}>
          <SheetTrigger asChild>{triggerButton}</SheetTrigger>
        </TextTooltip>
        <SheetContent side="bottom" className="quick-create-sheet">
          <SheetHeader className="quick-create-sheet-header">
            <SheetTitle>Quick create</SheetTitle>
            <SheetDescription className="sr-only">
              Choose an item to create in this workspace.
            </SheetDescription>
          </SheetHeader>
          <div className="quick-create-sheet-body" role="menu" aria-label="Quick create">
            {groups.map((group) => (
              <section
                key={group.id}
                className="quick-create-section"
                aria-labelledby={`quick-create-mobile-${group.id}`}
              >
                <div
                  id={`quick-create-mobile-${group.id}`}
                  className="quick-create-heading"
                >
                  {group.title}
                </div>
                {group.items.map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="menuitem"
                      className="quick-create-sheet-item"
                      onClick={() => {
                        setSheetOpen(false);
                        void navigate(item.to);
                      }}
                    >
                      <Icon size={16} aria-hidden="true" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </section>
            ))}
          </div>
        </SheetContent>
      </Sheet>
    );
  }

  return (
    <DropdownMenu>
      <TextTooltip text="Quick create" side="bottom" sideOffset={6}>
        <DropdownMenuTrigger asChild>{triggerButton}</DropdownMenuTrigger>
      </TextTooltip>
      <DropdownMenuContent
        align="end"
        sideOffset={8}
        collisionPadding={12}
        className="quick-create-popover"
      >
        <div
          className="quick-create-grid"
          data-columns={columns.length}
        >
          {columns.map((column, colIdx) => (
            <div key={colIdx} className="quick-create-column">
              {column.map((group) => (
                <DropdownMenuGroup
                  key={group.id}
                  className="quick-create-section"
                >
                  <DropdownMenuLabel className="quick-create-heading">
                    {group.title}
                  </DropdownMenuLabel>
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    return (
                      <DropdownMenuItem
                        key={item.id}
                        className="quick-create-item"
                        icon={<Icon size={15} />}
                        onSelect={() => void navigate(item.to)}
                      >
                        {item.label}
                      </DropdownMenuItem>
                    );
                  })}
                </DropdownMenuGroup>
              ))}
            </div>
          ))}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
