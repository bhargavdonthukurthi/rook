import { isRatesOnly } from "../../domain/quote-pricing";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import {
  ArrowDownLeft,
  ArrowUpRight,
  Banknote,
  BriefcaseBusiness,
  Building2,
  FilePlus2,
  FileText,
  FolderOpen,
  LockKeyhole,
  ReceiptText,
  RefreshCw,
  Stamp,
  Target,
  UserPlus,
  Users,
} from "lucide-react";
import { DashboardPage, FormSection } from "../../layouts";
import {
  Button,
  buttonVariants,
  DataTable,
  DateText,
  EmptyState,
  ErrorState,
  InlineAlert,
  LoadingState,
  MoneyText,
  StatusBadge,
  StatCard,
} from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { canManage } from "../../auth/permissions";
import { queryKey } from "../../auth/session";
import { dashboardApi, type Dashboard } from "../../api/dashboard";
import { documentsApi } from "../../api/documents";
import { safeMessage } from "../../api/errors";
import {
  normalizeCurrency,
  toMinor,
  exponentForCurrency,
} from "../../domain/money";
import { effectiveCurrency, savedMinor } from "../documents/model";
import { groupedInvoiceMetrics, maturedRetentions } from "./model";
import { cn } from "../../design-system/utils";

type PeriodOption = "month" | "quarter" | "year" | "all";

export default function CommandCenter() {
  const { context, organization, modules, role } = useWorkspace();
  const { store } = useAuth();
  const [selectedPeriod, setSelectedPeriod] = useState<PeriodOption>("month");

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

  const actions = (
    <div className="flex items-center gap-2">
      <Button
        variant="secondary"
        onClick={refresh}
        className="gap-1.5 shadow-xs"
      >
        <RefreshCw
          className={cn("h-3.5 w-3.5", query.isFetching && "animate-spin")}
          aria-hidden="true"
        />
        <span>Refresh dashboard</span>
      </Button>
      {canManage(role) && (
        <Link
          className={cn(
            buttonVariants({ variant: "ghost" }),
            "text-xs font-medium",
          )}
          to={`${base}/settings/profile`}
        >
          Edit Org Details
        </Link>
      )}
    </div>
  );

  if (query.isPending)
    return (
      <DashboardPage
        title="Command Center"
        actions={actions}
        metrics={(invoicesEnabled
          ? ["Invoiced", "Outstanding", "Retention locked"]
          : []
        )
          .concat(modules.includes("projects") ? ["Project expenses"] : [])
          .map((label) => (
            <StatCard
              key={label}
              label={label}
              scope="Loading business totals"
              pending
            />
          ))}
      >
        <LoadingState label="Loading business summary" />
      </DashboardPage>
    );

  if (query.isError)
    return (
      <DashboardPage title="Command Center" actions={actions}>
        <ErrorState description={safeMessage(query.error)} onRetry={refresh} />
      </DashboardPage>
    );

  if (!orgCurrency)
    return (
      <DashboardPage title="Command Center">
        <InlineAlert tone="error">
          Review the saved organization currency before displaying amounts.
        </InlineAlert>
      </DashboardPage>
    );

  const data = query.data;
  const now = new Date();

  const recent = data.recent_documents
    .filter((r) => modules.includes(r.kind === "quote" ? "quotes" : "invoices"))
    .slice(0, 5);

  const matured = invoicesEnabled
    ? maturedRetentions(data.upcoming_retentions, now)
    : [];

  type Project = Dashboard["projects_profitability"][number];

  const projectColumns: ColumnDef<Project>[] = [
    {
      accessorKey: "name",
      header: "Project",
      cell: ({ row }) => (
        <Link
          className="font-medium text-text-primary hover:text-primary transition-colors text-xs flex items-center gap-1.5"
          to={`${base}/projects/${row.original.id}`}
        >
          <span>{row.original.name}</span>
          <ArrowUpRight className="h-3 w-3 text-text-tertiary opacity-70" />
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
        const isHealthy = margin >= 15;
        const isTight = margin > 0 && margin < 15;

        return (
          <span
            className={cn(
              "inline-block font-mono text-xs px-2 py-0.5 rounded-full font-semibold",
              isHealthy
                ? "bg-success/10 text-success"
                : isTight
                  ? "bg-warning/10 text-warning"
                  : "bg-destructive/10 text-destructive",
            )}
          >
            {margin.toLocaleString(undefined, { maximumFractionDigits: 1 })}%
          </span>
        );
      },
    },
  ];

  let groups: ReturnType<typeof groupedInvoiceMetrics> = [],
    metricError = "";
  if (invoices.data)
    try {
      groups = groupedInvoiceMetrics(invoices.data, orgCurrency, now);
    } catch (e) {
      metricError = safeMessage(e);
    }
  const readError = invoices.isError || !!metricError;

  return (
    <div className="dashboard-view space-y-6 w-full">
      <DashboardPage
        title="Command Center"
        description="Your business intelligence, receivables, projects, and cashflow at a glance."
        actions={actions}
      >
        {/* Executive Header Metadata Strip */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 p-4 rounded-2xl bg-surface border border-border/80 shadow-xs">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-primary/10 flex items-center justify-center text-primary font-bold text-base shadow-xs shrink-0">
              {organization.name.charAt(0).toUpperCase()}
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold text-text-primary">
                  {organization.name}
                </h3>
                <span className="text-xs font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full bg-primary/10 text-primary">
                  {organization.business_type}
                </span>
              </div>
              <p className="text-xs text-text-tertiary mt-0.5">
                Base Reporting Currency:{" "}
                <span className="font-semibold text-text-secondary">
                  {orgCurrency}
                </span>
                {organization.industry ? ` · ${organization.industry}` : ""}
              </p>
            </div>
          </div>

          {/* Timeframe Scope Selector */}
          <div className="flex items-center gap-1 p-1 bg-surface-subtle rounded-xl border border-border/60 self-start sm:self-auto">
            {(
              [
                ["month", "This Month"],
                ["quarter", "Quarter"],
                ["year", "Year"],
                ["all", "All Time"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setSelectedPeriod(key)}
                className={cn(
                  "px-2.5 py-1 text-xs font-medium rounded-lg transition-all",
                  selectedPeriod === key
                    ? "bg-surface text-text-primary font-semibold shadow-xs"
                    : "text-text-tertiary hover:text-text-primary",
                )}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Action Center: Attention Needed / Matured Retentions */}
        {matured.length > 0 && (
          <section aria-label="Matured retention">
            <InlineAlert
              tone="warning"
              title={`${matured.length} ${matured.length === 1 ? "retention is" : "retentions are"} ready for review`}
              action={
                modules.includes("projects") ? (
                  <Link
                    className={cn(
                      buttonVariants({ variant: "ghost" }),
                      "text-xs font-semibold",
                    )}
                    to={`${base}/projects`}
                  >
                    Review in Projects
                  </Link>
                ) : undefined
              }
            >
              <div className="page-actions flex flex-wrap gap-3 pt-1">
                {matured.map((row) => (
                  <span
                    key={row.id}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-surface border border-warning/30 text-xs font-medium text-text-primary shadow-xs"
                  >
                    <span className="font-semibold">{row.reference}</span>
                    <span className="text-text-tertiary">·</span>
                    <MoneyText
                      currency={effectiveCurrency(row, orgCurrency)}
                      minor={savedMinor(
                        row.retention_amount_minor,
                        row.retention_amount,
                        effectiveCurrency(row, orgCurrency),
                      )}
                    />
                    <span className="text-text-tertiary">· Release:</span>
                    <DateText value={row.retention_release_date} />
                  </span>
                ))}
              </div>
            </InlineAlert>
          </section>
        )}

        {/* Executive Financial KPI Strip */}
        {(invoicesEnabled || modules.includes("projects")) && (
          <section
            aria-label="Invoiced and outstanding"
            className="dashboard-financials space-y-3"
          >
            <div className="dashboard-section-heading flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1">
              <div>
                <h2 className="text-base font-semibold text-text-primary">
                  Financial Overview & Cashflow
                </h2>
                {invoicesEnabled && (
                  <p className="text-xs text-text-tertiary">
                    Excludes drafts and voids · Currencies tracked separately
                    for multi-national trade
                  </p>
                )}
              </div>
            </div>

            <div className="metric-grid grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {invoicesEnabled &&
                data.by_currency.flatMap((g) => [
                  <StatCard
                    key={`${g.currency}:invoiced`}
                    label={`Invoiced ${g.currency}`}
                    scope="Gross Invoiced Revenue"
                    icon={ReceiptText}
                    tone="info"
                    value={
                      <MoneyText
                        currency={g.currency}
                        minor={g.total_invoiced_minor}
                      />
                    }
                  />,
                  <StatCard
                    key={`${g.currency}:outstanding`}
                    label={`Outstanding ${g.currency}`}
                    scope="Receivables Balance Due"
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
                    scope="Settled invoices · held retention"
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
                            groups.find(
                              (group) => group.currency === g.currency,
                            )?.held ?? 0
                          }
                        />
                      )
                    }
                  />,
                ])}

              {modules.includes("projects") && (
                <StatCard
                  label={`Project expenses ${orgCurrency}`}
                  scope="Logged Project Labor & Material"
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
            </div>

            {invoicesEnabled && data.by_currency.length === 0 && (
              <div className="p-4 rounded-xl border border-dashed border-border bg-surface-subtle text-center text-xs text-text-tertiary">
                No invoice transactions recorded yet. Create an invoice to begin
                tracking receivables.
              </div>
            )}
          </section>
        )}

        {/* Quick Actions Toolbar */}
        <section
          className="dashboard-shortcuts space-y-3"
          aria-labelledby="quick-actions-heading"
        >
          <div className="dashboard-section-heading">
            <h2
              id="quick-actions-heading"
              className="text-base font-semibold text-text-primary"
            >
              Quick Actions
            </h2>
          </div>
          <div className="dashboard-action-grid grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {role !== "viewer" &&
              (
                [
                  ["invoices", "New invoice", "invoices/new", FilePlus2],
                  ["quotes", "New quote", "quotes/new", FileText],
                ] as const
              ).map(
                ([module, label, path, Icon]) =>
                  modules.includes(module) && (
                    <Link
                      className="dashboard-action p-3 rounded-xl border border-border/80 bg-surface hover:bg-surface-subtle hover:border-border transition-all flex flex-col items-center justify-center gap-2 text-center group shadow-xs"
                      aria-label={label}
                      key={module}
                      to={`${base}/${path}`}
                    >
                      <span className="dashboard-action-icon h-9 w-9 rounded-xl bg-primary/10 flex items-center justify-center text-primary group-hover:scale-105 transition-transform">
                        <Icon className="h-4 w-4" aria-hidden="true" />
                      </span>
                      <span className="dashboard-action-copy">
                        <strong className="text-xs font-semibold text-text-primary block">
                          {label}
                        </strong>
                      </span>
                    </Link>
                  ),
              )}
            {(
              [
                ["payments", "Record payment", Banknote],
                ["clients", "Manage clients", Users],
                ["projects", "Open projects", FolderOpen],
                ["employees", "Add employee", UserPlus],
                ["letters", "Generate letter", FileText],
                ["doc_stamper", "Stamp & sign", Stamp],
              ] as const
            ).map(
              ([module, label, Icon]) =>
                modules.includes(module) &&
                (role !== "viewer" ||
                  !["employees", "letters", "doc_stamper"].includes(
                    module,
                  )) && (
                  <Link
                    className="dashboard-action p-3 rounded-xl border border-border/80 bg-surface hover:bg-surface-subtle hover:border-border transition-all flex flex-col items-center justify-center gap-2 text-center group shadow-xs"
                    aria-label={
                      role === "viewer" && module === "payments"
                        ? "View payments"
                        : label
                    }
                    key={module}
                    to={`${base}/${module}`}
                  >
                    <span className="dashboard-action-icon h-9 w-9 rounded-xl bg-surface-subtle flex items-center justify-center text-text-secondary group-hover:text-primary group-hover:scale-105 transition-transform">
                      <Icon className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <span className="dashboard-action-copy">
                      <strong className="text-xs font-semibold text-text-primary block">
                        {role === "viewer" && module === "payments"
                          ? "View payments"
                          : label}
                      </strong>
                    </span>
                  </Link>
                ),
            )}
          </div>
        </section>

        {/* Operations Split: Activity & Goals */}
        <div className="dashboard-work-grid grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Column: Recent Documents + Workspace Summary */}
          <div className="lg:col-span-7 space-y-6">
            {(modules.includes("quotes") || invoicesEnabled) && (
              <section
                aria-label="Recent activity"
                className="detail-panel dashboard-activity bg-surface rounded-2xl border border-border/80 p-6 shadow-xs space-y-4"
              >
                <div className="dashboard-panel-heading flex items-center justify-between pb-2 border-b border-border/60">
                  <div>
                    <h2 className="text-sm font-semibold text-text-primary">
                      Recent Activity
                    </h2>
                    <span className="text-xs text-text-tertiary">
                      Latest commercial documents and estimates
                    </span>
                  </div>
                  <span className="text-xs font-medium text-text-tertiary bg-surface-subtle px-2 py-0.5 rounded-full border border-border/60">
                    Live Feed
                  </span>
                </div>

                {recent.length === 0 ? (
                  <EmptyState
                    title="No recent documents"
                    description="Create an invoice or quote to see activity here."
                  />
                ) : (
                  <ul className="dashboard-activity-list divide-y divide-border/60">
                    {recent.map((row) => (
                      <li
                        key={row.id}
                        className="dashboard-activity-row py-3 flex items-center justify-between gap-3 group hover:bg-surface-subtle/50 px-2 rounded-xl transition-colors"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <span className="dashboard-document-icon h-8 w-8 rounded-lg bg-surface-subtle flex items-center justify-center text-text-tertiary group-hover:text-primary shrink-0 transition-colors">
                            <FileText className="h-4 w-4" aria-hidden="true" />
                          </span>
                          <div className="dashboard-activity-reference min-w-0">
                            <Link
                              className="font-semibold text-xs text-text-primary hover:text-primary transition-colors block truncate"
                              to={`${base}/${row.kind === "quote" ? "quotes" : "invoices"}/${row.id}`}
                            >
                              {row.reference || `Draft ${row.kind}`}
                            </Link>
                            <span className="dashboard-activity-date text-xs text-text-tertiary block">
                              {row.kind === "quote" ? "Quote" : "Invoice"} ·{" "}
                              <DateText value={row.issue_date} />
                            </span>
                          </div>
                        </div>

                        <div className="dashboard-activity-total flex items-center gap-2.5 shrink-0">
                          <span className="text-xs font-semibold text-text-primary">
                            {isRatesOnly(row.kind, row.meta_json) ? (
                              "Rates only"
                            ) : (
                              <MoneyText
                                currency={effectiveCurrency(row, orgCurrency)}
                                minor={savedMinor(
                                  row.total_minor,
                                  row.total,
                                  effectiveCurrency(row, orgCurrency),
                                )}
                              />
                            )}
                          </span>
                          <StatusBadge domain={row.kind} value={row.status} />
                        </div>
                      </li>
                    ))}
                  </ul>
                )}

                <div className="dashboard-panel-footer flex items-center gap-4 pt-2 border-t border-border/60">
                  {invoicesEnabled && (
                    <Link
                      className={cn(
                        buttonVariants({ variant: "ghost" }),
                        "text-xs gap-1",
                      )}
                      to={`${base}/invoices`}
                    >
                      <span>View all invoices</span>
                      <ArrowUpRight
                        className="h-3.5 w-3.5"
                        aria-hidden="true"
                      />
                    </Link>
                  )}
                  {modules.includes("quotes") && (
                    <Link
                      className={cn(
                        buttonVariants({ variant: "ghost" }),
                        "text-xs gap-1",
                      )}
                      to={`${base}/quotes`}
                    >
                      <span>View all quotes</span>
                      <ArrowUpRight
                        className="h-3.5 w-3.5"
                        aria-hidden="true"
                      />
                    </Link>
                  )}
                </div>
              </section>
            )}

            {/* Workspace Summary */}
            <div className="dashboard-workspace bg-surface rounded-2xl border border-border/80 p-6 shadow-xs space-y-4">
              <FormSection title="Workspace summary">
                <div className="dashboard-workspace-heading flex items-center gap-3 pb-3 border-b border-border/60">
                  <span className="dashboard-section-icon h-10 w-10 rounded-xl bg-primary/10 flex items-center justify-center text-primary shrink-0">
                    <Building2 className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <div>
                    <h3 className="text-sm font-semibold text-text-primary">
                      {organization.name}
                    </h3>
                    <p className="text-xs text-text-secondary">
                      {organization.business_type} · Base Currency:{" "}
                      {orgCurrency}
                    </p>
                  </div>
                </div>

                <dl className="dashboard-workspace-details grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  {(
                    [
                      ["tagline", "Tagline"],
                      ["industry", "Industry"],
                      ["website", "Website"],
                      ["tax_id", "Tax ID"],
                      ["email", "Signatory"],
                    ] as const
                  ).map(
                    ([key, label]) =>
                      typeof organization[key] === "string" &&
                      organization[key].trim() && (
                        <div
                          key={key}
                          className="p-2 rounded-lg bg-surface-subtle/50 border border-border/40"
                        >
                          <dt className="text-xs uppercase font-bold text-text-tertiary">
                            {label}
                          </dt>
                          <dd className="font-medium text-text-primary truncate mt-0.5">
                            {String(organization[key])}
                          </dd>
                        </div>
                      ),
                  )}
                </dl>

                <div className="dashboard-workspace-counts flex flex-wrap items-center gap-2 pt-3 border-t border-border/60">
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
                          className={cn(
                            buttonVariants({ variant: "secondary" }),
                            "text-xs h-7 px-2.5",
                          )}
                          key={key}
                          to={`${base}/${key}`}
                        >
                          {label}:{" "}
                          <strong className="ml-1 text-primary">
                            {data.stats[key]}
                          </strong>
                        </Link>
                      ),
                  )}
                  <Link
                    className={cn(
                      buttonVariants({ variant: "ghost" }),
                      "text-xs h-7 px-2.5 ml-auto gap-1",
                    )}
                    to={`${base}/team`}
                  >
                    <span>Team &amp; Accounts</span>
                    <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                  </Link>
                </div>
              </FormSection>
            </div>
          </div>

          {/* Right Column: Monthly Goal & Target Runway */}
          <div className="lg:col-span-5 space-y-6">
            {invoicesEnabled && (
              <section
                aria-label="Monthly billing goal"
                className="detail-panel dashboard-goal bg-surface rounded-2xl border border-border/80 p-6 shadow-xs space-y-4"
              >
                <div className="dashboard-panel-heading flex items-center gap-2.5 pb-2 border-b border-border/60">
                  <span className="dashboard-section-icon h-8 w-8 rounded-lg bg-primary/10 flex items-center justify-center text-primary shrink-0">
                    <Target className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <div>
                    <h2 className="text-sm font-semibold text-text-primary">
                      Monthly billing goal
                    </h2>
                    <p className="text-xs text-text-tertiary">
                      Target pace for {orgCurrency} billings in the current UTC
                      month
                    </p>
                  </div>
                </div>

                <p className="text-xs text-text-secondary leading-relaxed">
                  Current UTC month, including drafts and excluding voids. The
                  target applies to {orgCurrency} only.
                </p>

                {invoices.isPending ? (
                  <LoadingState />
                ) : invoices.isError ? (
                  <ErrorState
                    description={safeMessage(invoices.error)}
                    onRetry={() => void invoices.refetch()}
                  />
                ) : metricError ? (
                  <InlineAlert tone="error">{metricError}</InlineAlert>
                ) : (
                  groups.map((g) => (
                    <div
                      key={g.currency}
                      className="dashboard-goal-currency p-4 rounded-xl bg-surface-subtle/50 border border-border/60 space-y-3"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-text-secondary">
                          Month billing: {g.currency}
                        </span>
                        <strong className="text-base font-bold text-text-primary">
                          <MoneyText currency={g.currency} minor={g.month} />
                        </strong>
                      </div>

                      {g.currency === orgCurrency && (
                        <>
                          <div className="flex items-center justify-between text-xs text-text-tertiary pt-1">
                            <span>Target</span>
                            <span className="font-semibold text-text-primary">
                              <MoneyText
                                currency={orgCurrency}
                                minor={toMinor(
                                  500000,
                                  exponentForCurrency(orgCurrency),
                                )}
                              />
                            </span>
                          </div>

                          <div className="space-y-1">
                            <progress
                              className="w-full h-2 rounded-full overflow-hidden bg-surface border border-border/40 accent-primary"
                              aria-label={`Monthly billing progress ${orgCurrency}`}
                              max={500000}
                              value={Math.max(
                                0,
                                Math.min(
                                  500000,
                                  g.month /
                                    10 ** exponentForCurrency(orgCurrency),
                                ),
                              )}
                            />
                            <div className="flex items-center justify-between text-xs font-medium">
                              <span className="text-text-tertiary">0%</span>
                              <p className="dashboard-goal-percentage text-primary font-bold">
                                {Math.max(
                                  0,
                                  (g.month /
                                    10 ** exponentForCurrency(orgCurrency) /
                                    500000) *
                                    100,
                                ).toLocaleString(undefined, {
                                  maximumFractionDigits: 1,
                                })}
                                % Goal Met
                              </p>
                              <span className="text-text-tertiary">100%</span>
                            </div>
                          </div>
                        </>
                      )}
                    </div>
                  ))
                )}
              </section>
            )}
          </div>
        </div>

        {/* Project Performance Matrix */}
        {modules.includes("projects") && (
          <section className="bg-surface rounded-2xl border border-border/80 p-6 shadow-xs space-y-4">
            <FormSection
              title="Project Performance Matrix"
              description={`Revenue and costs in ${orgCurrency}. Foreign currency invoices excluded.`}
            >
              <DataTable
                mode="client"
                label="Dashboard projects"
                data={data.projects_profitability.slice(0, 5)}
                columns={projectColumns}
                getRowId={(r) => String(r.id)}
              />
              <div className="page-actions flex items-center justify-between pt-3 border-t border-border/60 text-xs text-text-tertiary">
                <span>
                  Showing {Math.min(5, data.projects_profitability.length)} of{" "}
                  {data.projects_profitability.length} projects
                </span>
                <Link
                  className={cn(
                    buttonVariants({ variant: "ghost" }),
                    "text-xs font-semibold gap-1",
                  )}
                  to={`${base}/projects`}
                >
                  <span>View all projects</span>
                  <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
              </div>
            </FormSection>
          </section>
        )}
      </DashboardPage>
    </div>
  );
}
