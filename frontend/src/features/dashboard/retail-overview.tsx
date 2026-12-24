import { lazy, Suspense } from "react";
import { Link } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import { Clock, HandCoins, ReceiptText, Wallet } from "lucide-react";
import {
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
  accountsApi,
  useAccountsOverview,
  type AccountsOverview,
  type OverviewEntry,
} from "../../api/accounts";
import { useReportGeneration } from "../../api/use-report-generation";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { safeMessage } from "../../api/errors";
import { formatMoney } from "../../domain/money";
import { formatNumber } from "../../domain/number-format";
import {
  DEFAULT_TREND_WINDOW,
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
  const totals = overview.totals;
  const overdueMinor = totals?.overdue_minor ?? 0;
  const overdueAccounts = totals?.overdue_accounts_count ?? 0;
  const overLimitCount = totals?.customers_over_limit ?? 0;
  const hasOverdue = totals ? overdueMinor > 0 : Boolean(overview.has_overdue);
  const hasOverLimit = totals
    ? overLimitCount > 0
    : Boolean(overview.has_over_limit);
  if (!hasOverdue && !hasOverLimit) return null;

  const parts: string[] = [];
  if (hasOverdue) {
    parts.push(
      totals
        ? `${formatMoney(overdueMinor, currency)} overdue${
            overdueAccounts > 0
              ? ` across ${formatNumber(overdueAccounts)} ${plural(overdueAccounts, "customer", "customers")}`
              : ""
          }`
        : "One or more customer accounts have overdue balances",
    );
  }
  if (hasOverLimit) {
    parts.push(
      totals
        ? `${formatNumber(overLimitCount)} ${plural(overLimitCount, "account", "accounts")} over credit limit`
        : "One or more customer accounts are over their credit limit",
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
  const { store } = useAuth();
  const { context } = useWorkspace();
  const [trendWindow, setWindow] = useTabParam(
    TREND_WINDOWS,
    DEFAULT_TREND_WINDOW,
    "days",
  );
  const days = trendDays(trendWindow);
  const operationalQuery = useAccountsOverview(days, !report, "operational");
  const overviewReport = useReportGeneration<AccountsOverview, { days: number }>({
    context,
    reportId: "retail-overview",
    isCurrent: (captured) => store.isCurrent(captured),
    fetchReport: (scope, signal) =>
      accountsApi.getOverview(store.api, context, scope.days, signal, "report"),
  });

  const accounts = `${base}/customer_accounts`;

  if (report) {
    const generated = overviewReport.result?.data;
    const draftDirty = overviewReport.isScopeDirty({ days });
    return (
      <div className="retail-overview-stack">
        <DetailPanel
          title="Sales and money in"
          actions={
            <div className="flex flex-wrap items-center gap-2">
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
              <Button
                type="button"
                size="sm"
                pending={overviewReport.generating}
                onClick={() => void overviewReport.generate({ days })}
              >
                {generated ? "Refresh" : "Generate"}
              </Button>
              {overviewReport.generating && (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={overviewReport.cancel}
                >
                  Cancel
                </Button>
              )}
            </div>
          }
        >
          <div className="space-y-3">
            {overviewReport.error && (
              <ErrorState
                title="Customer accounts report failed"
                description={
                  generated
                    ? `${overviewReport.error} Showing previous results for last ${overviewReport.result!.scope.days} days.`
                    : overviewReport.error
                }
                onRetry={
                  overviewReport.failedScope
                    ? () => void overviewReport.generate(overviewReport.failedScope!)
                    : undefined
                }
              />
            )}
            {overviewReport.dataStale && generated && (
              <InlineAlert
                tone="warning"
                action={
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={overviewReport.generating}
                    onClick={() =>
                      void overviewReport.generate(overviewReport.result!.scope)
                    }
                  >
                    Refresh
                  </Button>
                }
              >
                Local account or sales data changed since this report was generated.
                (Changes by other users or devices require manual Refresh.)
              </InlineAlert>
            )}
            {draftDirty && generated && (
              <InlineAlert
                tone="warning"
                action={
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={overviewReport.generating}
                    onClick={() => void overviewReport.generate({ days })}
                  >
                    Generate {days} days
                  </Button>
                }
              >
                Period changed — showing results for the last{" "}
                {overviewReport.result!.scope.days} days.
              </InlineAlert>
            )}
            {generated ? (
              <>
                <p className="text-xs text-muted-foreground">
                  Generated{" "}
                  <DateText
                    value={overviewReport.result!.generatedAt}
                    kind="timestamp"
                  />{" "}
                  · Scope: last {overviewReport.result!.scope.days} days.
                </p>
                <div className="retail-slot-metrics">
                  <Tiles
                    overview={generated}
                    currency={currency}
                    pending={false}
                  />
                </div>
                <div className="retail-chart-slot">
                  <Suspense
                    fallback={<SkeletonCard lines={4} label="Loading chart" />}
                  >
                    <RetailChart
                      trend={generated.trend}
                      currency={currency}
                      label={`Sales and money in, last ${overviewReport.result!.scope.days} days`}
                    />
                  </Suspense>
                </div>
              </>
            ) : (
              !overviewReport.generating &&
              !overviewReport.error && (
                <p className="text-sm text-secondary">
                  Select a period and click Generate to load customer account totals
                  and sales trends.
                </p>
              )
            )}
          </div>
        </DetailPanel>
      </div>
    );
  }

  const overview = operationalQuery.data;
  if (operationalQuery.isError)
    return (
      <ErrorState
        title="Customer accounts are unavailable"
        description={safeMessage(operationalQuery.error)}
        onRetry={() => void operationalQuery.refetch()}
      />
    );

  const pending = operationalQuery.isPending;

  return (
    <div className="retail-overview-stack">
      {overview && canEdit && (
        <div className="retail-slot-getting-started">
          <GettingStarted
            base={base}
            entries={overview.recent.length}
            priceBook={priceBook}
            clients={clients}
          />
        </div>
      )}
      <RetailAttentionBanner
        overview={overview}
        accountsPath={accounts}
        currency={currency}
      />
      <div className="retail-slot-recent">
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
          viewAllTo={sales ? `${base}/sales` : `${accounts}?show=owing`}
          viewAllLabel={sales ? "View all sales" : "View customers who owe"}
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
      </div>
    </div>
  );
}
