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
export default function CommandCenter() {
  const { context, organization, modules, role } = useWorkspace();
  const { store } = useAuth();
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
    <>
      <Button variant="secondary" onClick={refresh}>
        <RefreshCw aria-hidden="true" />
        Refresh dashboard
      </Button>
      {canManage(role) && (
        <Link
          className={buttonVariants({ variant: "ghost" })}
          to={`${base}/settings/profile`}
        >
          Edit Org Details
        </Link>
      )}
    </>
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
  const data = query.data,
    now = new Date();
  const recent = data.recent_documents
    .filter((r) => modules.includes(r.kind === "quote" ? "quotes" : "invoices"))
    .slice(0, 4);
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
          className={buttonVariants({ variant: "ghost" })}
          to={`${base}/projects/${row.original.id}`}
        >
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
      cell: ({ row }) =>
        `${(row.original.revenue_minor > 0 ? (row.original.profit_minor / row.original.revenue_minor) * 100 : row.original.cost_minor > 0 ? -100 : 0).toLocaleString(undefined, { maximumFractionDigits: 1 })}%`,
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
    <div className="dashboard-view">
      <DashboardPage
        title="Command Center"
        description="Your business, at a glance."
        actions={actions}
      >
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
              <div className="page-actions">
                {matured.map((row) => (
                  <span key={row.id}>
                    {row.reference}:{" "}
                    <MoneyText
                      currency={effectiveCurrency(row, orgCurrency)}
                      minor={savedMinor(
                        row.retention_amount_minor,
                        row.retention_amount,
                        effectiveCurrency(row, orgCurrency),
                      )}
                    />{" "}
                    · <DateText value={row.retention_release_date} />
                  </span>
                ))}
              </div>
            </InlineAlert>
          </section>
        )}
        {(invoicesEnabled || modules.includes("projects")) && (
          <section
            aria-label="Invoiced and outstanding"
            className="dashboard-financials"
          >
            <div className="dashboard-section-heading">
              <h2>Financial overview</h2>
              {invoicesEnabled && (
                <p>Excludes drafts and voids · currencies shown separately</p>
              )}
            </div>
            <div className="metric-grid">
              {invoicesEnabled &&
                data.by_currency.flatMap((g) => [
                  <StatCard
                    key={`${g.currency}:invoiced`}
                    label={`Invoiced ${g.currency}`}
                    scope="Invoice totals"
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
                    scope="Balance due"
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
                  scope="Logged project costs"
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
              <p>No invoice totals yet.</p>
            )}
          </section>
        )}
        <section
          className="dashboard-shortcuts"
          aria-labelledby="quick-actions-heading"
        >
          <div className="dashboard-section-heading">
            <h2 id="quick-actions-heading">Quick actions</h2>
          </div>
          <div className="dashboard-action-grid">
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
                      className="dashboard-action"
                      aria-label={label}
                      key={module}
                      to={`${base}/${path}`}
                    >
                      <span className="dashboard-action-icon">
                        <Icon aria-hidden="true" />
                      </span>
                      <span className="dashboard-action-copy">
                        <strong>{label}</strong>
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
                    className="dashboard-action"
                    aria-label={
                      role === "viewer" && module === "payments"
                        ? "View payments"
                        : label
                    }
                    key={module}
                    to={`${base}/${module}`}
                  >
                    <span className="dashboard-action-icon">
                      <Icon aria-hidden="true" />
                    </span>
                    <span className="dashboard-action-copy">
                      <strong>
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
        <div className="dashboard-work-grid">
          <div className="page-content">
            {(modules.includes("quotes") || invoicesEnabled) && (
              <section
                aria-label="Recent activity"
                className="detail-panel dashboard-activity"
              >
                <div className="dashboard-panel-heading">
                  <h2>Recent activity</h2>
                  <span className="text-muted">Latest documents</span>
                </div>
                {recent.length === 0 ? (
                  <EmptyState
                    title="No recent documents"
                    description="Create an invoice or quote to see activity here."
                  />
                ) : (
                  <ul className="dashboard-activity-list">
                    {recent.map((row) => (
                      <li key={row.id} className="dashboard-activity-row">
                        <span className="dashboard-document-icon">
                          <FileText aria-hidden="true" />
                        </span>
                        <div className="dashboard-activity-reference">
                          <Link
                            to={`${base}/${row.kind === "quote" ? "quotes" : "invoices"}/${row.id}`}
                          >
                            {row.reference || `Draft ${row.kind}`}
                          </Link>
                          <span className="dashboard-activity-date">
                            {row.kind === "quote" ? "Quote" : "Invoice"} ·{" "}
                            <DateText value={row.issue_date} />
                          </span>
                        </div>
                        <div className="dashboard-activity-total">
                          <MoneyText
                            currency={effectiveCurrency(row, orgCurrency)}
                            minor={savedMinor(
                              row.total_minor,
                              row.total,
                              effectiveCurrency(row, orgCurrency),
                            )}
                          />
                          <StatusBadge domain={row.kind} value={row.status} />
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="dashboard-panel-footer">
                  {invoicesEnabled && (
                    <Link
                      className={buttonVariants({ variant: "ghost" })}
                      to={`${base}/invoices`}
                    >
                      View all invoices <ArrowUpRight aria-hidden="true" />
                    </Link>
                  )}
                  {modules.includes("quotes") && (
                    <Link
                      className={buttonVariants({ variant: "ghost" })}
                      to={`${base}/quotes`}
                    >
                      View all quotes <ArrowUpRight aria-hidden="true" />
                    </Link>
                  )}
                </div>
              </section>
            )}
            <div className="dashboard-workspace">
              <FormSection title="Workspace summary">
                <div className="dashboard-workspace-heading">
                  <span className="dashboard-section-icon">
                    <Building2 aria-hidden="true" />
                  </span>
                  <div>
                    <h3>{organization.name}</h3>
                    <p className="text-secondary">
                      {organization.business_type} · {orgCurrency}
                    </p>
                  </div>
                </div>
                <dl className="dashboard-workspace-details">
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
                        <div key={key}>
                          <dt>{label}</dt>
                          <dd>{String(organization[key])}</dd>
                        </div>
                      ),
                  )}
                </dl>
                <div className="dashboard-workspace-counts">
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
                          className={buttonVariants({ variant: "ghost" })}
                          key={key}
                          to={`${base}/${key}`}
                        >
                          {label}: <strong>{data.stats[key]}</strong>
                        </Link>
                      ),
                  )}
                  <Link
                    className={buttonVariants({ variant: "ghost" })}
                    to={`${base}/team`}
                  >
                    Team &amp; Accounts <ArrowUpRight aria-hidden="true" />
                  </Link>
                </div>
              </FormSection>
            </div>
          </div>
          <div className="page-content">
            {invoicesEnabled && (
              <section
                aria-label="Monthly billing goal"
                className="detail-panel dashboard-goal"
              >
                <div className="dashboard-panel-heading">
                  <span className="dashboard-section-icon">
                    <Target aria-hidden="true" />
                  </span>
                  <h2>Monthly billing goal</h2>
                </div>
                <p className="text-secondary">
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
                    <div key={g.currency} className="dashboard-goal-currency">
                      <p className="dashboard-goal-amount">
                        <span>Month billing: {g.currency}</span>{" "}
                        <strong>
                          <MoneyText currency={g.currency} minor={g.month} />
                        </strong>
                      </p>
                      {g.currency === orgCurrency && (
                        <>
                          <p className="dashboard-goal-target">
                            <span>Target</span>{" "}
                            <MoneyText
                              currency={orgCurrency}
                              minor={toMinor(
                                500000,
                                exponentForCurrency(orgCurrency),
                              )}
                            />
                          </p>
                          <progress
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
                          <p className="dashboard-goal-percentage">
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
                        </>
                      )}
                    </div>
                  ))
                )}
              </section>
            )}
          </div>
        </div>
        {modules.includes("projects") && (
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
            <div className="page-actions">
              <span>
                Showing {Math.min(5, data.projects_profitability.length)} of{" "}
                {data.projects_profitability.length} projects
              </span>
              <Link
                className={buttonVariants({ variant: "ghost" })}
                to={`${base}/projects`}
              >
                View all projects
              </Link>
            </div>
          </FormSection>
        )}
      </DashboardPage>
    </div>
  );
}
