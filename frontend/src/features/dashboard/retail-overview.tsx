import { lazy, Suspense } from "react";
import { Link } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import { Clock, HandCoins, ReceiptText, Wallet } from "lucide-react";
import {
  Badge,
  Button,
  ButtonGroup,
  buttonVariants,
  DataTable,
  DateText,
  DetailPanel,
  ErrorState,
  InlineAlert,
  MoneyText,
  RelatedList,
  SkeletonCard,
  StatusBadge,
  SummaryStrip,
  SummaryTile,
  useTabParam,
} from "../../design-system";
import { cn } from "../../design-system/utils";
import {
  useAccountsOverview,
  type AccountsOverview,
  type OverviewDebtor,
  type OverviewEntry,
} from "../../api/accounts";
import { safeMessage } from "../../api/errors";
import { formatMoney } from "../../domain/money";
import { formatNumber } from "../../domain/number-format";
import {
  DEFAULT_TREND_WINDOW,
  overdueLabel,
  plural,
  TREND_LABELS,
  TREND_WINDOWS,
  trendDays,
} from "./retail-model";
import { GettingStarted } from "./retail-sections";
import "./retail.css";

// Chart code stays out of the main bundle (AGENTS.md rule 16).
const RetailChart = lazy(() => import("./retail-chart"));

/** An em dash for sighted users and "None" for assistive technology (same pattern as the accounts list). */
function None() {
  return (
    <>
      <span aria-hidden="true">{"—"}</span>
      <span className="sr-only">None</span>
    </>
  );
}

function Tiles({
  overview,
  currency,
  pending,
}: {
  overview?: AccountsOverview;
  currency: string;
  pending: boolean;
}) {
  const totals = overview?.totals;
  const owing = totals?.customers_owing ?? 0;
  const overdue = totals?.overdue_minor ?? 0;
  const money = (minor: number) => formatMoney(minor, currency);
  return (
    <SummaryStrip label="Account totals">
      <SummaryTile
        label="Owed by customers"
        icon={HandCoins}
        tone="info"
        pending={pending}
        value={<MoneyText minor={totals?.owed_minor ?? 0} currency={currency} />}
        scope={`${formatNumber(owing)} ${plural(owing, "customer", "customers")} owing`}
      />
      <SummaryTile
        label="Overdue"
        icon={Clock}
        tone={overdue > 0 ? "danger" : "neutral"}
        pending={pending}
        value={<MoneyText minor={overdue} currency={currency} />}
        scope={overdue > 0 ? "Past the due date" : "Nothing is overdue"}
      />
      <SummaryTile
        label="Sales this month"
        icon={ReceiptText}
        tone="neutral"
        pending={pending}
        value={
          <MoneyText
            minor={totals?.sales_month_minor ?? 0}
            currency={currency}
          />
        }
        scope={`Today: ${money(totals?.sales_today_minor ?? 0)}`}
      />
      <SummaryTile
        label="Received this month"
        icon={Wallet}
        tone="success"
        pending={pending}
        value={
          <MoneyText
            minor={totals?.received_month_minor ?? 0}
            currency={currency}
          />
        }
        scope={`Today: ${money(totals?.received_today_minor ?? 0)}`}
      />
    </SummaryStrip>
  );
}

function debtorColumns(base: string, currency: string): ColumnDef<OverviewDebtor>[] {
  return [
    {
      id: "name",
      header: "Customer",
      enableSorting: false,
      cell: ({ row }) => (
        <Link to={`${base}/customer_accounts/${row.original.client_id}`}>
          {row.original.name || `Customer ${row.original.client_id}`}
        </Link>
      ),
    },
    {
      id: "balance",
      header: "Balance",
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) => (
        <MoneyText minor={row.original.balance_minor} currency={currency} />
      ),
    },
    {
      id: "overdue",
      header: "Overdue",
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) => {
        const { overdue_minor: overdue, oldest_overdue_days: days } =
          row.original;
        if (overdue <= 0) return <None />;
        return (
          <span className="retail-overdue">
            <MoneyText minor={overdue} currency={currency} />
            {days !== null && <Badge tone="danger">{overdueLabel(days)}</Badge>}
          </span>
        );
      },
    },
  ];
}

function entryColumns(base: string, currency: string): ColumnDef<OverviewEntry>[] {
  return [
    {
      id: "type",
      header: "Type",
      enableSorting: false,
      cell: ({ row }) => (
        <span className="retail-entry-type">
          <StatusBadge
            domain="account_entry"
            value={row.original.entry_type.toLowerCase()}
          />
          {row.original.status === "void" && (
            <StatusBadge domain="account_entry" value="void" />
          )}
        </span>
      ),
    },
    {
      id: "customer",
      header: "Customer",
      enableSorting: false,
      cell: ({ row }) => (
        <Link to={`${base}/customer_accounts/${row.original.client_id}`}>
          {row.original.client_name || `Customer ${row.original.client_id}`}
        </Link>
      ),
    },
    {
      id: "amount",
      header: "Amount",
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) => (
        <span className={cn(row.original.status === "void" && "line-through")}>
          <MoneyText minor={row.original.amount_minor} currency={currency} />
        </span>
      ),
    },
    {
      id: "date",
      header: "Date",
      enableSorting: false,
      cell: ({ row }) => <DateText value={row.original.entry_date} />,
    },
    {
      id: "reference",
      header: "Reference",
      enableSorting: false,
      cell: ({ row }) =>
        row.original.reference_no ? (
          <span
            className={cn(row.original.status === "void" && "line-through")}
          >
            {row.original.reference_no}
          </span>
        ) : (
          <None />
        ),
    },
  ];
}

function RetailAttentionBanner({
  overview,
  accountsPath,
  currency,
}: {
  overview?: AccountsOverview;
  accountsPath: string;
  currency: string;
}) {
  if (!overview) return null;
  const overdueMinor = overview.totals.overdue_minor ?? 0;
  const overdueAccounts = overview.totals.overdue_accounts_count ?? 0;
  const overLimitCount = overview.totals.customers_over_limit ?? 0;
  if (overdueMinor <= 0 && overLimitCount <= 0) return null;

  const parts: string[] = [];
  if (overdueMinor > 0) {
    parts.push(
      `${formatMoney(overdueMinor, currency)} overdue${
        overdueAccounts > 0
          ? ` across ${formatNumber(overdueAccounts)} ${plural(overdueAccounts, "customer", "customers")}`
          : ""
      }`,
    );
  }
  if (overLimitCount > 0) {
    parts.push(
      `${formatNumber(overLimitCount)} ${plural(overLimitCount, "account", "accounts")} over credit limit`,
    );
  }

  return (
    <div className="retail-slot-urgent">
      <section aria-label="Needs attention">
        <InlineAlert
          tone="error"
          title="Needs attention"
          action={
            <Link
              className={buttonVariants({ variant: "secondary", size: "sm" })}
              to={`${accountsPath}?show=overdue`}
            >
              Review overdue accounts
            </Link>
          }
        >
          {parts.join(" · ")}. Follow up with customers or review overdue credit balances.
        </InlineAlert>
      </section>
    </div>
  );
}

/**
 * Everything the customer accounts overview feeds: the four figures, the sales chart, who owes, recent entries and
 * the getting-started card. One request; a failure shows one retry panel and leaves the other sections alone.
 */
export function AccountsOverviewSections({
  base,
  currency,
  canEdit,
  priceBook,
  clients,
  sales = false,
  report = false,
}: {
  base: string;
  currency: string;
  canEdit: boolean;
  priceBook: boolean;
  clients: boolean;
  /** The sales module is on: Recent activity links to the full sales list. */
  sales?: boolean;
  report?: boolean;
}) {
  const [trendWindow, setWindow] = useTabParam(
    TREND_WINDOWS,
    DEFAULT_TREND_WINDOW,
    "days",
  );
  const days = trendDays(trendWindow);
  const query = useAccountsOverview(days);
  const overview = query.data;

  if (query.isError)
    return (
      <ErrorState
        title="Customer accounts are unavailable"
        description={safeMessage(query.error)}
        onRetry={() => void query.refetch()}
      />
    );

  const pending = query.isPending;
  const accounts = `${base}/customer_accounts`;

  return (
    <div className="retail-overview-stack">
      {!report && overview && canEdit && (
        <div className="retail-slot-getting-started">
          <GettingStarted
            base={base}
            entries={overview.recent.length}
            priceBook={priceBook}
            clients={clients}
          />
        </div>
      )}
      {!report && <RetailAttentionBanner
        overview={overview}
        accountsPath={accounts}
        currency={currency}
      />}
      {report && <div className="retail-slot-metrics">
        <Tiles overview={overview} currency={currency} pending={pending} />
      </div>}
      <div className="page-content">
        {report ? (
        <DetailPanel
          title="Sales and money in"
          actions={
            <ButtonGroup label="Chart period">
              {TREND_WINDOWS.map((key) => (
                <Button
                  key={key}
                  variant="secondary"
                  size="sm"
                  aria-pressed={trendWindow === key}
                  onClick={() => setWindow(key)}
                >
                  {TREND_LABELS[key]}
                </Button>
              ))}
            </ButtonGroup>
          }
        >
          <div
            className="retail-chart-slot"
            aria-busy={query.isPlaceholderData || pending || undefined}
          >
            {overview ? (
              <Suspense
                fallback={<SkeletonCard lines={4} label="Loading chart" />}
              >
                <RetailChart
                  trend={overview.trend}
                  currency={currency}
                  label={`Sales and money in, last ${days} days`}
                />
              </Suspense>
            ) : (
              <SkeletonCard lines={4} label="Loading chart" />
            )}
          </div>
        </DetailPanel>
        ) : (
        <RelatedList
          title="Who owes you"
          state={
            pending
              ? "loading"
              : overview && overview.top_debtors.length === 0
                ? "empty"
                : "ready"
          }
          emptyText="Nobody owes you anything right now."
          viewAllTo={`${accounts}?show=owing`}
          viewAllLabel="View all customers"
          flush
        >
          <DataTable
            mode="client"
            variant="embedded"
            label="Who owes you"
            data={overview?.top_debtors ?? []}
            columns={debtorColumns(base, currency)}
            getRowId={(debtor) => String(debtor.client_id)}
          />
        </RelatedList>
        )}
      </div>
      {!report && <div className="retail-slot-recent">
        <RelatedList
          title="Recent activity"
          state={
            pending
              ? "loading"
              : overview && overview.recent.length === 0
                ? "empty"
                : "ready"
          }
          emptyText={
            canEdit
              ? "No sales or payments yet. Record a sale to see it here."
              : "No sales or payments have been recorded yet."
          }
          viewAllTo={sales ? `${base}/sales` : undefined}
          viewAllLabel={sales ? "View all sales" : undefined}
          flush
        >
          <DataTable
            mode="client"
            variant="embedded"
            label="Recent activity"
            data={overview?.recent ?? []}
            columns={entryColumns(base, currency)}
            getRowId={(entry) => String(entry.id)}
          />
        </RelatedList>
      </div>}
    </div>
  );
}
