import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import {
  DataTable,
  MoneyText,
  DateText,
  StatusBadge,
  InlineAlert,
  LoadingState,
  ErrorState,
} from "../../design-system";
import { FormSection } from "../../layouts";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { queryKey } from "../../auth/session";
import { billingApi } from "../../api/billing";
import { safeMessage } from "../../api/errors";
import { useDocuments } from "../documents/hooks";
import {
  effectiveCurrency,
  savedMinor,
  type DocumentRow,
} from "../documents/model";
import { DocumentBillingActions } from "./document-actions";
import { useContracts } from "./hooks";
export function ProjectFinancials({ projectId }: { projectId: number }) {
  const { modules, context } = useWorkspace();
  return (
    <>
      <Profitability projectId={projectId} />
      {modules.includes("invoices") && (
        <LinkedDocuments
          key={JSON.stringify([context, projectId])}
          projectId={projectId}
        />
      )}
    </>
  );
}
function LinkedDocuments({ projectId }: { projectId: number }) {
  const { context, organization } = useWorkspace();
  const query = useDocuments("invoice");
  const columns: ColumnDef<DocumentRow>[] = [
    {
      accessorKey: "reference",
      header: "Invoice",
      cell: ({ row }) => (
        <Link to={`/org/${context.orgId}/invoices/${row.original.id}`}>
          {row.original.reference}
        </Link>
      ),
    },
    { accessorKey: "recipient", header: "Client" },
    {
      accessorKey: "issue_date",
      header: "Issued",
      cell: ({ row }) => <DateText value={row.original.issue_date} />,
    },
    {
      accessorKey: "status",
      header: "Status",
      cell: ({ row }) => (
        <StatusBadge domain="invoice" value={row.original.status} />
      ),
    },
    {
      accessorKey: "total",
      header: "Total",
      meta: { align: "right" },
      cell: ({ row }) => {
        const c = effectiveCurrency(row.original, organization.currency);
        return (
          <MoneyText
            currency={c}
            minor={savedMinor(row.original.total_minor, row.original.total, c)}
          />
        );
      },
    },
    {
      accessorKey: "balance_due",
      header: "Balance",
      meta: { align: "right" },
      cell: ({ row }) => {
        const c = effectiveCurrency(row.original, organization.currency);
        return (
          <MoneyText
            currency={c}
            minor={savedMinor(
              row.original.balance_due_minor,
              row.original.balance_due,
              c,
            )}
          />
        );
      },
    },
    {
      accessorKey: "retention_amount",
      header: "Retention",
      meta: { align: "right" },
      cell: ({ row }) => {
        const c = effectiveCurrency(row.original, organization.currency);
        return (
          <MoneyText
            currency={c}
            minor={savedMinor(
              row.original.retention_amount_minor,
              row.original.retention_amount,
              c,
            )}
          />
        );
      },
    },
    {
      accessorKey: "retention_release_date",
      header: "Release date",
      cell: ({ row }) => (
        <DateText value={row.original.retention_release_date} />
      ),
    },
    {
      accessorKey: "retention_status",
      header: "Retention status",
      cell: ({ row }) => (
        <StatusBadge domain="retention" value={row.original.retention_status} />
      ),
    },
    {
      id: "actions",
      header: "Actions",
      enableSorting: false,
      cell: ({ row }) => <DocumentBillingActions row={row.original} />,
    },
  ];
  return (
    <FormSection title="Linked invoices and retention">
      <DataTable
        mode="client"
        label="Project invoices"
        data={(query.data ?? []).filter((r) => r.project_id === projectId)}
        columns={columns}
        getRowId={(r) => String(r.id)}
        loading={query.isPending}
        error={query.isError ? safeMessage(query.error) : undefined}
        onRetry={() => void query.refetch()}
      />
    </FormSection>
  );
}
const moneyMetrics = [
  ["contract_value_minor", "Original contract"],
  ["revised_contract_value_minor", "Revised contract"],
  ["revenue_minor", "Billed revenue"],
  ["cost_minor", "Job costs"],
  ["profit_minor", "Gross profit"],
  ["cash_collected_minor", "Cash collected"],
  ["outstanding_receivable_minor", "Outstanding receivable"],
  ["retention_held_minor", "Retention held"],
  ["unbilled_work_minor", "Unbilled work"],
  ["subcontractor_commitments_minor", "Subcontractor commitments"],
  ["projected_profit_minor", "Projected profit"],
] as const;
const metrics = [
  ["gross_margin_percent", "Gross margin"],
  ["projected_margin_percent", "Projected margin"],
  ["cost_burn_rate_percent", "Cost burn"],
  ["invoiced_progress_percent", "Invoiced progress"],
  ["cash_realization_percent", "Cash realization"],
] as const;
function Profitability({ projectId }: { projectId: number }) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const contracts = useContracts(projectId);
  const query = useQuery({
    queryKey: queryKey(context, "profitability", projectId),
    queryFn: ({ signal }) =>
      billingApi.profitability(store.api, context, projectId, signal),
    retry: false,
  });
  if (query.isPending || contracts.isPending)
    return (
      <FormSection title="Job profitability">
        <LoadingState />
      </FormSection>
    );
  if (query.isError || contracts.isError)
    return (
      <FormSection title="Job profitability">
        <ErrorState
          description={safeMessage(query.error ?? contracts.error)}
          onRetry={() => {
            void query.refetch();
            void contracts.refetch();
          }}
        />
      </FormSection>
    );
  const p = query.data;
  const unsafe = contracts.data.some(
    (c) => c.status !== "TERMINATED" && c.currency !== p.currency,
  );
  return (
    <FormSection
      title="Job profitability"
      description={`Server report in ${p.currency}. Revenue includes issued invoices in this currency only; no FX conversion.`}
    >
      {unsafe ? (
        <InlineAlert tone="warning">
          Mixed contract currencies cannot be reliably attributed by this
          backend report. Financial aggregates and derived health metrics are
          unavailable. Review each contract in its stored currency.
        </InlineAlert>
      ) : (
        <>
          {(p.is_at_risk || p.is_over_budget) && (
            <InlineAlert tone="warning">
              {p.is_over_budget ? "Job is over budget." : "Job is at risk."}
            </InlineAlert>
          )}
          <div className="metric-grid">
            {moneyMetrics.map(
              ([key, label]) =>
                p[key] !== undefined && (
                  <p key={key}>
                    {label}: <MoneyText currency={p.currency} minor={p[key]} />
                  </p>
                ),
            )}
          </div>
          <div className="metric-grid">
            {metrics.map(
              ([key, label]) =>
                p[key] !== undefined && (
                  <p key={key}>
                    {label}: {p[key]}%
                  </p>
                ),
            )}
          </div>
          <FormSection title="Cost composition">
            {Object.entries(p.cost_breakdown ?? {})
              .filter(([key]) => key.endsWith("_minor"))
              .map(([key, value]) => (
                <p key={key}>
                  {key.replace(/_minor$/, "").replaceAll("_", " ")}:{" "}
                  <MoneyText currency={p.currency} minor={value} />
                </p>
              ))}
          </FormSection>
        </>
      )}
      <FormSection title="Labor hours">
        {Object.entries(p.labor_hours ?? {}).map(([key, value]) => (
          <p key={key}>
            {key.replaceAll("_", " ")}: {value}
          </p>
        ))}
      </FormSection>
      <p>
        Invoices: {p.invoices_count ?? "—"} · Expenses:{" "}
        {p.expenses_count ?? "—"} · Timesheets: {p.timesheets_count ?? "—"} ·
        Reimbursements: {p.reimbursements_count ?? "—"}
      </p>
    </FormSection>
  );
}
export function PortfolioProfitability() {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const contracts = useContracts();
  const query = useQuery({
    queryKey: queryKey(context, "portfolio"),
    queryFn: ({ signal }) => billingApi.portfolio(store.api, context, signal),
    retry: false,
  });
  if (query.isPending || contracts.isPending)
    return (
      <FormSection title="Portfolio profitability">
        <LoadingState />
      </FormSection>
    );
  if (query.isError || contracts.isError)
    return (
      <FormSection title="Portfolio profitability">
        <ErrorState
          description={safeMessage(query.error ?? contracts.error)}
          onRetry={() => {
            void query.refetch();
            void contracts.refetch();
          }}
        />
      </FormSection>
    );
  const p = query.data,
    unsafeIds = new Set(
      contracts.data
        .filter((c) => c.status !== "TERMINATED" && c.currency !== p.currency)
        .map((c) => c.project_id),
    );
  type Row = (typeof p.projects)[number];
  const columns: ColumnDef<Row>[] = [
    {
      accessorKey: "name",
      header: "Project",
      cell: ({ row }) => (
        <Link to={`/org/${context.orgId}/projects/${row.original.id}`}>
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
        "revised_contract_value_minor",
        "revenue_minor",
        "cost_minor",
        "profit_minor",
        "cash_collected_minor",
      ] as const
    ).map((key) => ({
      accessorKey: key,
      header: key.replace(/_minor$/, "").replaceAll("_", " "),
      meta: { align: "right" as const },
      cell: ({ row }: { row: { original: Row } }) =>
        unsafeIds.has(row.original.id) ? (
          "Unavailable"
        ) : row.original[key] === undefined ? (
          "—"
        ) : (
          <MoneyText
            currency={row.original.currency}
            minor={row.original[key]}
          />
        ),
    })),
    {
      id: "health",
      header: "Health",
      cell: ({ row }) =>
        unsafeIds.has(row.original.id)
          ? "Unavailable"
          : row.original.is_over_budget
            ? "Over budget"
            : row.original.is_at_risk
              ? "At risk"
              : "On track",
    },
  ];
  return (
    <FormSection
      title="Portfolio profitability"
      description={`Server portfolio in ${p.currency}. Issued same-currency invoice revenue only.`}
    >
      {unsafeIds.size > 0 ? (
        <InlineAlert tone="warning">
          Mixed contract currencies make portfolio financial aggregates and
          affected project metrics unavailable. Contract values remain visible
          in their own currencies.
        </InlineAlert>
      ) : (
        <div className="metric-grid">
          <p>
            Scope:{" "}
            <MoneyText
              currency={p.currency}
              minor={p.portfolio_revised_contract_value_minor}
            />
          </p>
          <p>
            Revenue:{" "}
            <MoneyText
              currency={p.currency}
              minor={p.portfolio_revenue_minor}
            />
          </p>
          <p>
            Job costs:{" "}
            <MoneyText currency={p.currency} minor={p.portfolio_cost_minor} />
          </p>
          <p>
            Profit:{" "}
            <MoneyText currency={p.currency} minor={p.portfolio_profit_minor} />
          </p>
          <p>
            Cash:{" "}
            <MoneyText
              currency={p.currency}
              minor={p.portfolio_cash_collected_minor}
            />
          </p>
          <p>
            Gross margin: {p.portfolio_margin_percent}% · Cost burn:{" "}
            {p.portfolio_burn_rate_percent}%
          </p>
        </div>
      )}
      <p>
        Projects: {p.total_projects} · Active: {p.active_projects}
        {unsafeIds.size === 0 && (
          <>
            {" "}
            · At risk: {p.at_risk_projects_count} · Over budget:{" "}
            {p.over_budget_projects_count}
          </>
        )}
      </p>
      <DataTable
        mode="client"
        label="Portfolio jobs"
        data={p.projects}
        columns={columns}
        getRowId={(r) => String(r.id)}
      />
    </FormSection>
  );
}
