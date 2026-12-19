import type { ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Banknote, Plus, ShoppingCart, type LucideIcon } from "lucide-react";
import { DashboardPage } from "../../layouts";
import { BackFromReportLink, ModuleReportLink } from "../../layouts/module-report";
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
  const [params] = useSearchParams();
  const report = params.get("section") === "report";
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
          report={report}
        />
      )}
      {report && (inventory || goods) && (
        <div className="retail-cards-grid">
          {inventory && <StockCard base={base} currency={currency} />}
          {goods && <GoodsCard base={base} />}
        </div>
      )}
      {report && invoices && <InvoicesCard base={base} />}
      {!report && (inventory || goods || invoices) && (
        <nav className="flex flex-wrap gap-4" aria-label="Operational workspaces">
          {inventory && <Link to={`${base}/inventory?stock=low`}>Review low stock</Link>}
          {goods && <Link to={`${base}/goods_ledger`}>Review goods held</Link>}
          {invoices && <Link to={`${base}/invoices`}>Review invoices</Link>}
        </nav>
      )}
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
  const [params] = useSearchParams();
  const report = params.get("section") === "report";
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
        title={report ? "Retail performance report" : "Dashboard"}
        description={report ? "Sales, collections and operational balances." : "Follow up with customers, record transactions and review recent activity."}
        actions={
          report ? <BackFromReportLink>Back to dashboard</BackFromReportLink> : (
            <>
              <ModuleReportLink />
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
          )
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
