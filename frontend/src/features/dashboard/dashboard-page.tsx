import { isRatesOnly } from "../../domain/quote-pricing";
import { lazy, Suspense, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import {
  ArrowDownLeft,
  Banknote,
  BriefcaseBusiness,
  ChevronDown,
  FilePlus2,
  FileText,
  FolderOpen,
  LockKeyhole,
  ReceiptText,
  RefreshCw,
  Stamp,
  UserPlus,
  Users,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { DashboardPage } from "../../layouts";
import {
  Badge,
  Button,
  ButtonGroup,
  buttonVariants,
  DataTable,
  DateText,
  DetailGrid,
  DetailPanel,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  ErrorState,
  InlineAlert,
  MoneyText,
  RelatedList,
  SkeletonCard,
  SkeletonStat,
  StatCard,
  StatusBadge,
  useTabParam,
} from "../../design-system";
import { cn } from "../../design-system/utils";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { canManage, canReadBackOffice } from "../../auth/permissions";
import { queryKey } from "../../auth/session";
import { dashboardApi, type Dashboard } from "../../api/dashboard";
import { documentsApi } from "../../api/documents";
import { safeMessage } from "../../api/errors";
import { localCalendarDate } from "../../domain/dates";
import { normalizeCurrency } from "../../domain/money";
import { formatNumber } from "../../domain/number-format";
import {
  effectiveCurrency,
  savedMinor,
  type DocumentRow,
} from "../documents/model";
import {
  DEFAULT_PERIOD,
  groupedInvoiceMetrics,
  inPeriod,
  maturedRetentions,
  monthlyInvoiced,
  periodInvoiced,
  PERIOD_LABELS,
  PERIODS,
  type Period,
} from "./model";
import RetailDashboard, {
  CounterHome,
  RetailSections,
} from "./retail-dashboard";
import { dashboardMode } from "./retail-model";
import { NewModulesNotice } from "./new-modules-notice";
import "./dashboard.css";

// Chart code stays out of the main bundle (AGENTS.md rule 16).
const InvoicedChart = lazy(() => import("./invoiced-chart"));

// Lower-case phrase for scope lines such as "Issued this month".
const PERIOD_PHRASE: Readonly<Record<Period, string>> = {
  month: "this month",
  quarter: "this quarter",
  year: "this year",
  all: "all time",
};
const timeOfDay = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
});
type Project = Dashboard["projects_profitability"][number];

/**
 * Retail shops get the retail dashboard; any other business type that has customer accounts on gets the same retail
 * sections above its command center; everything else is unchanged.
 */
export default function Dashboard() {
  const { organization, modules, role } = useWorkspace();
  const mode = dashboardMode(organization.business_type, modules);
  if (mode === "retail") return <RetailDashboard />;
  // The command center reads `/dashboard` and the documents, which a cashier cannot.
  if (!canReadBackOffice(role))
    return <CounterHome retail={mode === "mixed"} />;
  return (
    <CommandCenter
      retail={mode === "mixed" ? <RetailSections mode="mixed" /> : undefined}
    />
  );
}

function CommandCenter({ retail }: { retail?: ReactNode }) {
  const { context, organization, modules, role } = useWorkspace();
  const { store } = useAuth();
  const [period, setPeriod] = useTabParam(PERIODS, DEFAULT_PERIOD, "period");

  const invoicesEnabled = modules.includes("invoices");

  const query = useQuery({
    queryKey: queryKey(context, "dashboard"),
    queryFn: ({ signal }) => dashboardApi.get(store.api, context, signal),
    retry: false,
  });

  const invoices = useQuery({
    queryKey: queryKey(context, "documents", "invoice"),
    queryFn: ({ signal }) =>
      documentsApi.list(store.api, context, "invoice", signal),
    enabled: invoicesEnabled,
    retry: false,
  });

  const orgCurrency = normalizeCurrency(organization.currency);
  const base = `/org/${context.orgId}`;

  const refresh = () => {
    void query.refetch();
    if (invoicesEnabled) void invoices.refetch();
  };

  const quickActions: {
    label: string;
    to: string;
    icon: LucideIcon;
  }[] = [
    ...(role !== "viewer"
      ? (
          [
            ["invoices", "New invoice", "invoices/new", FilePlus2],
            ["quotes", "New quote", "quotes/new", FileText],
          ] as const
        )
          .filter(([module]) => modules.includes(module))
          .map(([, label, path, icon]) => ({
            label,
            to: `${base}/${path}`,
            icon,
          }))
      : []),
    ...(
      [
        ["payments", "Record payment", Banknote],
        ["clients", "Manage clients", Users],
        ["projects", "Open projects", FolderOpen],
        ["employees", "Add employee", UserPlus],
        ["letters", "Generate letter", FileText],
        ["doc_stamper", "Stamp & sign", Stamp],
      ] as const
    )
      .filter(
        ([module]) =>
          modules.includes(module) &&
          (role !== "viewer" ||
            !["employees", "letters", "doc_stamper"].includes(module)),
      )
      .map(([module, label, icon]) => ({
        label:
          role === "viewer" && module === "payments" ? "View payments" : label,
        to: `${base}/${module}`,
        icon,
      })),
  ];

  const actions = (
    <>
      <ButtonGroup label="Dashboard period">
        {PERIODS.map((key) => (
          <Button
            key={key}
            variant="secondary"
            aria-pressed={period === key}
            onClick={() => setPeriod(key)}
          >
            {PERIOD_LABELS[key]}
          </Button>
        ))}
      </ButtonGroup>
      {query.dataUpdatedAt > 0 && (
        <span className="dashboard-updated">
          Updated {timeOfDay.format(new Date(query.dataUpdatedAt))}
        </span>
      )}
      <Button
        variant="secondary"
        aria-label="Refresh dashboard"
        onClick={refresh}
      >
        <RefreshCw
          className={cn(query.isFetching && "animate-spin")}
          aria-hidden="true"
        />
        Refresh
      </Button>
      {quickActions.length > 0 && (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button>
              <Zap aria-hidden="true" />
              Quick actions
              <ChevronDown aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {quickActions.map(({ label, to, icon: Icon }) => (
              <DropdownMenuItem asChild key={label}>
                <Link to={to}>
                  <Icon aria-hidden="true" />
                  {label}
                </Link>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </>
  );

  if (query.isPending)
    return (
      <div className="dashboard-view">
        <DashboardPage
          title="Command Center"
          actions={actions}
          metrics={(invoicesEnabled
            ? ["Invoiced", "Outstanding", "Retention locked"]
            : []
          )
            .concat(modules.includes("projects") ? ["Project expenses"] : [])
            .map((label) => (
              <SkeletonStat key={label} label={`Loading ${label}`} />
            ))}
        >
          {retail}
          <SkeletonCard lines={4} label="Loading business summary" />
        </DashboardPage>
      </div>
    );

  if (query.isError)
    return (
      <div className="dashboard-view">
        <DashboardPage title="Command Center" actions={actions}>
          {retail}
          <ErrorState
            description={safeMessage(query.error)}
            onRetry={refresh}
          />
        </DashboardPage>
      </div>
    );

  if (!orgCurrency)
    return (
      <div className="dashboard-view">
        <DashboardPage title="Command Center">
          <InlineAlert tone="error">
            Review the saved organization currency before displaying amounts.
          </InlineAlert>
        </DashboardPage>
      </div>
    );

  const data = query.data;
  const now = new Date();
  const today = localCalendarDate(now);
  const phrase = PERIOD_PHRASE[period];

  // The server returns the five newest documents; the period narrows those, it never re-queries.
  const recent = data.recent_documents
    .filter((r) => modules.includes(r.kind === "quote" ? "quotes" : "invoices"))
    .filter((r) => inPeriod(r.issue_date, period, today))
    .slice(0, 5);

  const matured = invoicesEnabled
    ? maturedRetentions(data.upcoming_retentions, now)
    : [];

  let groups: ReturnType<typeof groupedInvoiceMetrics> = [],
    periodTotals: ReturnType<typeof periodInvoiced> = [],
    monthly: ReturnType<typeof monthlyInvoiced> = [],
    metricError = "";
  if (invoices.data)
    try {
      groups = groupedInvoiceMetrics(invoices.data, orgCurrency, now);
      periodTotals = periodInvoiced(invoices.data, orgCurrency, period, today);
      monthly = monthlyInvoiced(invoices.data, orgCurrency, today);
    } catch (e) {
      metricError = safeMessage(e);
    }
  const readError = invoices.isError || !!metricError;

  const activityColumns: ColumnDef<DocumentRow>[] = [
    {
      id: "reference",
      header: "Document",
      cell: ({ row }) => (
        <Link
          to={`${base}/${row.original.kind === "quote" ? "quotes" : "invoices"}/${row.original.id}`}
        >
          {row.original.reference || `Draft ${row.original.kind}`}
        </Link>
      ),
    },
    {
      id: "kind",
      header: "Type",
      cell: ({ row }) => (row.original.kind === "quote" ? "Quote" : "Invoice"),
    },
    {
      id: "issue_date",
      header: "Issued",
      cell: ({ row }) => <DateText value={row.original.issue_date} />,
    },
    {
      id: "total",
      header: "Total",
      meta: { align: "right" },
      cell: ({ row }) => {
        const currency = effectiveCurrency(row.original, orgCurrency);
        return isRatesOnly(row.original.kind, row.original.meta_json) ? (
          "Rates only"
        ) : (
          <MoneyText
            currency={currency}
            minor={savedMinor(
              row.original.total_minor,
              row.original.total,
              currency,
            )}
          />
        );
      },
    },
    {
      id: "status",
      header: "Status",
      cell: ({ row }) => (
        <StatusBadge domain={row.original.kind} value={row.original.status} />
      ),
    },
  ];

  const projectColumns: ColumnDef<Project>[] = [
    {
      accessorKey: "name",
      header: "Project",
      cell: ({ row }) => (
        <Link to={`${base}/projects/${row.original.id}`}>
          {row.original.name}
        </Link>
      ),
    },
    {
      accessorKey: "status",
      header: "Status",
      cell: ({ row }) => (
        <StatusBadge domain="project" value={row.original.status} />
      ),
    },
    ...(
      [
        ["contract_value_minor", "Contract value"],
        ["revenue_minor", "Invoiced revenue"],
        ["cost_minor", "Logged cost"],
        ["profit_minor", "Profit"],
      ] as const
    ).map(([key, header]) => ({
      accessorKey: key,
      header,
      meta: { align: "right" as const },
      cell: ({ row }: { row: { original: Project } }) => (
        <MoneyText currency={row.original.currency} minor={row.original[key]} />
      ),
    })),
    {
      id: "margin",
      header: "Margin",
      meta: { align: "right" },
      cell: ({ row }) => {
        const rev = row.original.revenue_minor;
        const profit = row.original.profit_minor;
        const margin =
          rev > 0
            ? (profit / rev) * 100
            : row.original.cost_minor > 0
              ? -100
              : 0;
        // The band is spelled out so the tone is never the only signal.
        const [tone, band] =
          margin >= 15
            ? (["success", "Healthy"] as const)
            : margin > 0
              ? (["warning", "Tight"] as const)
              : (["danger", "Loss or none"] as const);
        return (
          <Badge tone={tone}>
            {formatNumber(margin, { maximumFractionDigits: 1 })}% · {band}
          </Badge>
        );
      },
    },
  ];

  const kpis =
    invoicesEnabled || modules.includes("projects") ? (
      <>
        {invoicesEnabled &&
          data.by_currency.flatMap((g) => {
            const invoicedMinor =
              period === "all"
                ? g.total_invoiced_minor
                : (periodTotals.find((p) => p.currency === g.currency)
                    ?.invoiced ?? 0);
            const periodPending = period !== "all" && invoices.isPending;
            return [
              <StatCard
                key={`${g.currency}:invoiced`}
                label={`Invoiced ${g.currency}`}
                scope={`Issued ${phrase} · excludes drafts and voids`}
                icon={ReceiptText}
                tone="info"
                pending={periodPending}
                value={
                  period !== "all" && readError ? (
                    "Unavailable"
                  ) : (
                    <MoneyText currency={g.currency} minor={invoicedMinor} />
                  )
                }
              />,
              <StatCard
                key={`${g.currency}:outstanding`}
                label={`Outstanding ${g.currency}`}
                scope="Balance due today · all time"
                icon={ArrowDownLeft}
                tone="warning"
                value={
                  <MoneyText
                    currency={g.currency}
                    minor={g.total_outstanding_minor}
                  />
                }
              />,
              <StatCard
                key={`${g.currency}:held`}
                label={`Retention locked ${g.currency}`}
                scope="Settled invoices · held retention · all time"
                icon={LockKeyhole}
                tone="neutral"
                pending={invoices.isPending}
                value={
                  readError ? (
                    "Unavailable"
                  ) : (
                    <MoneyText
                      currency={g.currency}
                      minor={
                        groups.find((group) => group.currency === g.currency)
                          ?.held ?? 0
                      }
                    />
                  )
                }
              />,
            ];
          })}
        {modules.includes("projects") && (
          <StatCard
            label={`Project expenses ${orgCurrency}`}
            scope="Logged labour and material · all time"
            icon={BriefcaseBusiness}
            tone="neutral"
            value={
              <MoneyText
                currency={orgCurrency}
                minor={data.total_expenses_minor}
              />
            }
          />
        )}
      </>
    ) : undefined;

  const workspaceItems = [
    ["tagline", "Tagline"],
    ["industry", "Industry"],
    ["website", "Website"],
    ["tax_id", "Tax ID"],
    ["email", "Signatory"],
  ] as const;

  return (
    <div className="dashboard-view">
      <DashboardPage
        title="Command Center"
        description="Your business intelligence, receivables, projects, and cashflow at a glance."
        actions={actions}
        metrics={kpis}
      >
        {retail}
        {/* After `retail` so that element keeps its position (and its state) across loading, error and ready. */}
        <NewModulesNotice />
        {matured.length > 0 && (
          <section aria-label="Matured retention">
            <InlineAlert
              tone="warning"
              title={`${matured.length} ${matured.length === 1 ? "retention is" : "retentions are"} ready for review`}
              action={
                modules.includes("projects") ? (
                  <Link
                    className={buttonVariants({ variant: "ghost" })}
                    to={`${base}/projects`}
                  >
                    Review in Projects
                  </Link>
                ) : undefined
              }
            >
              <div className="dashboard-retention-chips">
                {matured.map((row) => {
                  const currency = effectiveCurrency(row, orgCurrency);
                  return (
                    <Link
                      key={row.id}
                      className={buttonVariants({
                        variant: "secondary",
                        size: "sm",
                      })}
                      to={`${base}/invoices/${row.id}`}
                    >
                      {row.reference || `Invoice ${row.id}`}
                      {" · "}
                      <MoneyText
                        currency={currency}
                        minor={savedMinor(
                          row.retention_amount_minor,
                          row.retention_amount,
                          currency,
                        )}
                      />
                      {" · Release: "}
                      <DateText value={row.retention_release_date} />
                    </Link>
                  );
                })}
              </div>
            </InlineAlert>
          </section>
        )}

        {invoicesEnabled && data.by_currency.length === 0 && (
          <InlineAlert tone="info">
            No invoice transactions recorded yet. Create an invoice to begin
            tracking receivables.
          </InlineAlert>
        )}

        <div className="dashboard-work-grid">
          <div className="page-content">
            {(modules.includes("quotes") || invoicesEnabled) && (
              <RelatedList
                title="Recent activity"
                state={recent.length === 0 ? "empty" : "ready"}
                emptyText={
                  period === "all"
                    ? "No recent documents. Create an invoice or quote to see activity here."
                    : `None of the latest documents were issued ${phrase}.`
                }
                viewAllTo={`${base}/${invoicesEnabled ? "invoices" : "quotes"}`}
                viewAllLabel={
                  invoicesEnabled ? "View all invoices" : "View all quotes"
                }
                flush
              >
                <DataTable
                  mode="client"
                  variant="embedded"
                  label="Recent activity"
                  data={recent}
                  columns={activityColumns}
                  getRowId={(row) => `${row.kind}:${row.id}`}
                />
                {invoicesEnabled && modules.includes("quotes") && (
                  <p className="dashboard-period-note dashboard-flush-note">
                    <Link to={`${base}/quotes`}>View all quotes</Link>
                  </p>
                )}
              </RelatedList>
            )}

            {invoicesEnabled && (
              <RelatedList
                title="Invoiced by month"
                state={
                  invoices.isPending
                    ? "loading"
                    : invoices.isError || metricError
                      ? "error"
                      : monthly.length === 0
                        ? "empty"
                        : "ready"
                }
                errorText={
                  metricError || "Could not load invoices for the chart."
                }
                onRetry={() => void invoices.refetch()}
                emptyText="No invoices were issued in the last 6 months."
              >
                <Suspense
                  fallback={
                    <SkeletonCard lines={4} label="Loading invoiced chart" />
                  }
                >
                  <InvoicedChart series={monthly} />
                </Suspense>
              </RelatedList>
            )}

            {modules.includes("projects") && (
              <RelatedList
                title="Project performance"
                count={data.projects_profitability.length}
                state={
                  data.projects_profitability.length === 0 ? "empty" : "ready"
                }
                emptyText="No projects yet."
                viewAllTo={`${base}/projects`}
                viewAllLabel="View all projects"
                flush
              >
                <p className="dashboard-period-note dashboard-flush-note">
                  Revenue and costs in {orgCurrency}, all time. Foreign currency
                  invoices are excluded.
                </p>
                <DataTable
                  mode="client"
                  variant="embedded"
                  pageSize={10}
                  label="Project performance"
                  data={data.projects_profitability}
                  columns={projectColumns}
                  getRowId={(r) => String(r.id)}
                />
              </RelatedList>
            )}
          </div>

          <div className="page-content">
            {invoicesEnabled && (
              <DetailPanel title="Invoiced this period">
                {invoices.isPending ? (
                  <SkeletonCard lines={3} label="Loading invoiced totals" />
                ) : invoices.isError ? (
                  <ErrorState
                    description={safeMessage(invoices.error)}
                    onRetry={() => void invoices.refetch()}
                  />
                ) : metricError ? (
                  <InlineAlert tone="error">{metricError}</InlineAlert>
                ) : (
                  <div className="dashboard-period-summary">
                    <p className="dashboard-period-note">
                      {PERIOD_LABELS[period]}, by invoice issue date. Currencies
                      are never combined.
                    </p>
                    {periodTotals.map((t) => (
                      <div
                        key={t.currency}
                        className="dashboard-period-currency"
                      >
                        <h3>{t.currency}</h3>
                        <p className="dashboard-period-value">
                          <MoneyText currency={t.currency} minor={t.invoiced} />
                        </p>
                        <p className="dashboard-period-note">
                          {t.count} {t.count === 1 ? "invoice" : "invoices"}{" "}
                          issued
                          {t.draftCount > 0 && (
                            <>
                              {" · "}Not included: {t.draftCount}{" "}
                              {t.draftCount === 1 ? "draft" : "drafts"} (
                              <MoneyText
                                currency={t.currency}
                                minor={t.draft}
                              />
                              )
                            </>
                          )}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </DetailPanel>
            )}

            <DetailPanel
              title="Workspace summary"
              actions={
                canManage(role) ? (
                  <Link
                    className={buttonVariants({
                      variant: "secondary",
                      size: "sm",
                    })}
                    to={`${base}/settings/profile`}
                  >
                    Edit Org Details
                  </Link>
                ) : undefined
              }
            >
              <DetailGrid
                aria-label="Workspace summary"
                columns={1}
                items={[
                  { label: "Organization", value: organization.name },
                  { label: "Business type", value: organization.business_type },
                  { label: "Base currency", value: orgCurrency },
                  ...workspaceItems.flatMap(([key, label]) =>
                    typeof organization[key] === "string" &&
                    organization[key].trim()
                      ? [{ label, value: String(organization[key]) }]
                      : [],
                  ),
                ]}
              />
              <div className="dashboard-retention-chips">
                {(
                  [
                    ["employees", "Employees"],
                    ["quotes", "Quotes"],
                    ["invoices", "Invoices"],
                  ] as const
                ).map(
                  ([key, label]) =>
                    modules.includes(key) && (
                      <Link
                        className={buttonVariants({
                          variant: "secondary",
                          size: "sm",
                        })}
                        key={key}
                        to={`${base}/${key}`}
                      >
                        {label}: <strong>{data.stats[key]}</strong>
                      </Link>
                    ),
                )}
                <Link
                  className={buttonVariants({ variant: "ghost", size: "sm" })}
                  to={`${base}/team`}
                >
                  Team &amp; Accounts
                </Link>
              </div>
            </DetailPanel>
          </div>
        </div>
      </DashboardPage>
    </div>
  );
}
