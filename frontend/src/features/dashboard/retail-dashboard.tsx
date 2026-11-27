import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Banknote, Plus, ShoppingCart, type LucideIcon } from "lucide-react";
import { DashboardPage } from "../../layouts";
import { buttonVariants, EmptyState, InlineAlert } from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import { TimezoneNotice } from "../../app/timezone-notice";
import {
  canEditRecords,
  canReadBackOffice,
  canUseCounter,
} from "../../auth/permissions";
import { normalizeCurrency } from "../../domain/money";
import { saleNewPath } from "../customer-accounts/public";
import { AccountsOverviewSections } from "./retail-overview";
import { GoodsCard, InvoicesCard, StockCard } from "./retail-sections";
import "./dashboard.css";
import "./retail.css";

/*
 * Retail dashboard (docs/retail-api-contract.md, "Retail dashboard overview"). Sections are gated by module and by
 * role; every section owns its loading, empty and error state. Record sale opens `/org/:orgId/sales/new`;
 * Record payment opens the payment dialog through `?new=payment`.
 */

/** The retail sections on their own: used by the retail layout and, above the command center, by mixed orgs. */
export function RetailSections({ mode }: { mode: "retail" | "mixed" }) {
  const { context, organization, modules, role } = useWorkspace();
  const base = `/org/${context.orgId}`;
  const currency = normalizeCurrency(organization.currency);
  const accounts = modules.includes("customer_accounts");
  const inventory = modules.includes("inventory");
  const goods = modules.includes("goods_ledger");
  // A shop that also invoices gets a compact summary; mixed orgs already show invoices in the command center.
  // The invoices summary reads documents, which a cashier cannot.
  const invoices =
    mode === "retail" &&
    modules.includes("invoices") &&
    canReadBackOffice(role);

  if (!currency)
    return (
      <InlineAlert tone="error">
        Review the saved organization currency before displaying amounts.
      </InlineAlert>
    );
  return (
    <>
      {accounts && (
        <AccountsOverviewSections
          base={base}
          currency={currency}
          canEdit={canEditRecords(role)}
          priceBook={modules.includes("price_book")}
          clients={modules.includes("clients")}
          sales={modules.includes("sales")}
        />
      )}
      {(inventory || goods) && (
        <div className="retail-cards-grid">
          {inventory && <StockCard base={base} currency={currency} />}
          {goods && <GoodsCard base={base} />}
        </div>
      )}
      {invoices && <InvoicesCard base={base} />}
      {mode === "retail" && !accounts && !inventory && !goods && !invoices && (
        <EmptyState
          title="Nothing to show yet"
          description="Turn on customer accounts, inventory or goods held in settings to see them here."
        />
      )}
    </>
  );
}

function DashboardFrame({ children }: { children: ReactNode }) {
  const { context, modules, role } = useWorkspace();
  const base = `/org/${context.orgId}`;
  // The till (a cashier too) records sales and payments; only roles that edit records add items.
  const counter = canUseCounter(role);
  const canEdit = canEditRecords(role);
  // At most three buttons; the first is the primary one.
  const actions: { label: string; to: string; icon: LucideIcon }[] =
    counter || canEdit
      ? [
          ...(counter && (modules.includes("customer_accounts") || modules.includes("sales"))
            ? [
                {
                  label: "Record sale",
                  to: saleNewPath(context.orgId!),
                  icon: ShoppingCart,
                },
                ...(modules.includes("customer_accounts")
                  ? [
                      {
                        label: "Record payment",
                        to: `${base}/customer_accounts?new=payment`,
                        icon: Banknote,
                      },
                    ]
                  : []),
              ]
            : []),
          ...(canEdit && modules.includes("price_book")
            ? [{ label: "Add item", to: `${base}/price_book`, icon: Plus }]
            : []),
        ]
      : [];
  return (
    <div className="dashboard-view">
      <DashboardPage
        title="Dashboard"
        description="Who owes you, what came in and what to do next."
        actions={
          actions.length > 0 ? (
            <>
              {actions.map(({ label, to, icon: Icon }, index) => (
                <Link
                  key={label}
                  className={buttonVariants({
                    variant: index === 0 ? "primary" : "secondary",
                  })}
                  to={to}
                >
                  <Icon aria-hidden="true" />
                  {label}
                </Link>
              ))}
            </>
          ) : undefined
        }
      >
        <TimezoneNotice />
        {children}
      </DashboardPage>
    </div>
  );
}

export default function RetailDashboard() {
  return (
    <DashboardFrame>
      <RetailSections mode="retail" />
    </DashboardFrame>
  );
}

/**
 * The home of a cashier in an organization that is not a retail shop. The command center reads `/dashboard` and the
 * documents, which the server refuses a cashier, so they get the till sections (when customer accounts are on) or a
 * plain welcome, with the Record sale / Record payment buttons, instead of error panels.
 */
export function CounterHome({ retail }: { retail: boolean }) {
  return (
    <DashboardFrame>
      {retail ? (
        <RetailSections mode="mixed" />
      ) : (
        <EmptyState
          title="Welcome"
          description="Open Sales or Customer accounts from the menu to record sales, payments and returns."
        />
      )}
    </DashboardFrame>
  );
}
