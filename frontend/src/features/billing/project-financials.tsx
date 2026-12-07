import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import {
  Badge,
  CurrencyAmount,
  DataTable,
  DetailGrid,
  MoneyText,
  DateText,
  StatusBadge,
  InlineAlert,
  RelatedList,
  tableAmountColumn,
  tableTextColumn,
  tableTokenColumn,
  type DetailGridItem,
} from "../../design-system";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { queryKey } from "../../auth/session";
import { billingApi } from "../../api/billing";
import { safeMessage } from "../../api/errors";
import { formatHours, formatNumber } from "../../domain/number-format";
import { useDocuments } from "../documents/hooks";
import {
  effectiveCurrency,
  savedMinor,
  type DocumentRow,
} from "../documents/model";
import { DocumentBillingActions } from "./document-actions";
import { useContracts } from "./hooks";
import "../projects/projects.css";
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
    tableTokenColumn(
      {
        accessorKey: "reference",
        header: "Invoice",
        cell: ({ row }) => (
          <Link to={`/org/${context.orgId}/invoices/${row.original.id}`}>
            {row.original.reference}
          </Link>
        ),
      },
      "reference",
    ),
    tableTextColumn({ accessorKey: "recipient", header: "Client" }),
    tableTokenColumn({
      accessorKey: "issue_date",
      header: "Issued",
      cell: ({ row }) => <DateText value={row.original.issue_date} />,
    }),
    tableTokenColumn({
      accessorKey: "status",
      header: "Status",
      cell: ({ row }) => (
        <StatusBadge domain="invoice" value={row.original.status} />
      ),
    }),
    tableAmountColumn({
      accessorKey: "total",
      header: "Total",
      cell: ({ row }) => {
        const c = effectiveCurrency(row.original, organization.currency);
        return (
          <CurrencyAmount
            currency={c}
            minor={savedMinor(row.original.total_minor, row.original.total, c)}
          />
        );
      },
    }),
    tableAmountColumn({
      accessorKey: "balance_due",
      header: "Balance",
      cell: ({ row }) => {
        const c = effectiveCurrency(row.original, organization.currency);
        return (
          <CurrencyAmount
            currency={c}
            minor={savedMinor(
              row.original.balance_due_minor,
              row.original.balance_due,
              c,
            )}
          />
        );
      },
    }),
    tableAmountColumn({
      accessorKey: "retention_amount",
      header: "Retention",
      cell: ({ row }) => {
        const c = effectiveCurrency(row.original, organization.currency);
        return (
          <CurrencyAmount
            currency={c}
            minor={savedMinor(
              row.original.retention_amount_minor,
              row.original.retention_amount,
              c,
            )}
          />
        );
      },
    }),
    tableTokenColumn({
      accessorKey: "retention_release_date",
      header: "Release date",
      cell: ({ row }) => (
        <DateText value={row.original.retention_release_date} />
      ),
    }),
    tableTokenColumn({
      accessorKey: "retention_status",
      header: "Retention status",
      cell: ({ row }) => (
        <StatusBadge domain="retention" value={row.original.retention_status} />
      ),
    }),
    tableTokenColumn(
      {
        id: "actions",
        header: "Actions",
        enableSorting: false,
        cell: ({ row }) => <DocumentBillingActions row={row.original} />,
      },
      "actions",
    ),
  ];
  const rows = (query.data ?? []).filter((r) => r.project_id === projectId);
  return (
    <RelatedList
      title="Linked invoices and retention"
      count={query.data ? rows.length : undefined}
      flush
    >
      <div className="sticky-first-column">
        <DataTable
          mode="client"
          variant="embedded"
          pageSize={10}
          label="Project invoices"
          itemLabel={["invoice", "invoices"]}
          data={rows}
          columns={columns}
          getRowId={(r) => String(r.id)}
          loading={query.isPending}
          error={query.isError ? safeMessage(query.error) : undefined}
          onRetry={() => void query.refetch()}
          emptyTitle="No linked invoices yet"
          emptyDescription="Invoices raised against this project appear here."
        />
      </div>
    </RelatedList>
  );
}
const contractBillingMetrics = [
  ["contract_value_minor", "Original contract"],
  ["revised_contract_value_minor", "Revised contract"],
  ["revenue_minor", "Billed revenue"],
  ["cash_collected_minor", "Cash collected"],
  ["outstanding_receivable_minor", "Outstanding receivable"],
  ["retention_held_minor", "Retention held"],
] as const;
const profitabilityMetrics = [
  ["cost_minor", "Job costs"],
  ["profit_minor", "Gross profit"],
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
/** "cost_of_labor" -> "Cost of labor". */
function sentence(key: string): string {
  const text = key.replaceAll("_", " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}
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
    return <RelatedList title="Job profitability" state="loading" />;
  if (query.isError || contracts.isError)
    return (
      <RelatedList
        title="Job profitability"
        state="error"
        errorText={safeMessage(query.error ?? contracts.error)}
        onRetry={() => {
          void query.refetch();
          void contracts.refetch();
        }}
      />
    );
  const p = query.data;
  const unsafe = contracts.data.some(
    (c) => c.status !== "TERMINATED" && c.currency !== p.currency,
  );
  const contractItems: DetailGridItem[] = [
    ...contractBillingMetrics.flatMap(([key, label]) => {
      const minor = p[key];
      return minor === undefined
        ? []
        : [{ label, value: <MoneyText currency={p.currency} minor={minor} /> }];
    }),
    ...(p.contract_value_minor !== undefined &&
    p.revised_contract_value_minor !== undefined
      ? [
          {
            label: "Approved variations",
            value: (
              <MoneyText
                currency={p.currency}
                minor={p.revised_contract_value_minor - p.contract_value_minor}
              />
            ),
          },
        ]
      : []),
    ...(p.revised_contract_value_minor !== undefined &&
    p.revenue_minor !== undefined
      ? [
          {
            label: "Remaining to bill",
            value: (
              <MoneyText
                currency={p.currency}
                minor={Math.max(
                  0,
                  p.revised_contract_value_minor - p.revenue_minor,
                )}
              />
            ),
          },
        ]
      : []),
  ];
  const profitItems: DetailGridItem[] = profitabilityMetrics.flatMap(
    ([key, label]) => {
      const minor = p[key];
      return minor === undefined
        ? []
        : [{ label, value: <MoneyText currency={p.currency} minor={minor} /> }];
    },
  );
  const percentItems: DetailGridItem[] = metrics.flatMap(([key, label]) => {
    const value = p[key];
    return value === undefined
      ? []
      : [{ label, value: `${formatNumber(value)}%` }];
  });
  const costItems: DetailGridItem[] = Object.entries(p.cost_breakdown ?? {})
    .filter(([key]) => key.endsWith("_minor"))
    .map(([key, value]) => ({
      label: sentence(key.replace(/_minor$/, "")),
      value: <MoneyText currency={p.currency} minor={value} />,
    }));
  const laborItems: DetailGridItem[] = Object.entries(p.labor_hours ?? {}).map(
    ([key, value]) => ({ label: sentence(key), value: formatHours(value) }),
  );
  const count = (value: number | undefined) =>
    value === undefined ? undefined : formatNumber(value);
  return (
    <RelatedList title="Job profitability">
      <p className="text-secondary">
        {`Server report in ${p.currency}. Revenue includes issued invoices in this currency only; no FX conversion.`}
      </p>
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
          <h3>Contract &amp; billing position</h3>
          <DetailGrid aria-label="Contract and billing position" items={contractItems} />
          <h3>Job profitability</h3>
          <DetailGrid aria-label="Job financials" items={profitItems} />
          <DetailGrid aria-label="Job health metrics" items={percentItems} />
          <div className="border-t border-border pt-3 text-xs text-muted-foreground grid gap-1">
            <p>
              <strong>Billed revenue:</strong> Issued/approved invoices excluding
              drafts and voids. <strong>Cash collected:</strong> Posted
              payments received. <strong>Outstanding receivable:</strong> Unpaid
              invoice balances due. <strong>Retention held:</strong> Withheld
              amounts awaiting release date. <strong>Projected profit:</strong>{" "}
              Revised contract minus logged costs and subcontractor commitments.
            </p>
          </div>
          {costItems.length > 0 && (
            <>
              <h3>Cost composition</h3>
              <DetailGrid aria-label="Cost composition" items={costItems} />
            </>
          )}
        </>
      )}
      {laborItems.length > 0 && (
        <>
          <h3>Labor hours</h3>
          <DetailGrid aria-label="Labor hours" items={laborItems} />
        </>
      )}
      <DetailGrid
        aria-label="Record counts"
        items={[
          { label: "Invoices", value: count(p.invoices_count) },
          { label: "Expenses", value: count(p.expenses_count) },
          { label: "Timesheets", value: count(p.timesheets_count) },
          { label: "Reimbursements", value: count(p.reimbursements_count) },
        ]}
      />
    </RelatedList>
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
    return <RelatedList title="Portfolio profitability" state="loading" />;
  if (query.isError || contracts.isError)
    return (
      <RelatedList
        title="Portfolio profitability"
        state="error"
        errorText={safeMessage(query.error ?? contracts.error)}
        onRetry={() => {
          void query.refetch();
          void contracts.refetch();
        }}
      />
    );
  const p = query.data,
    unsafeIds = new Set(
      contracts.data
        .filter((c) => c.status !== "TERMINATED" && c.currency !== p.currency)
        .map((c) => c.project_id),
    );
  type Row = (typeof p.projects)[number];
  const columns: ColumnDef<Row>[] = [
    tableTextColumn({
      accessorKey: "name",
      header: "Project",
      cell: ({ row }) => (
        <Link to={`/org/${context.orgId}/projects/${row.original.id}`}>
          {row.original.name}
        </Link>
      ),
    }),
    tableTokenColumn({
      accessorKey: "status",
      header: "Status",
      cell: ({ row }) => (
        <StatusBadge domain="project" value={row.original.status} />
      ),
    }),
    ...(
      [
        "revised_contract_value_minor",
        "revenue_minor",
        "cost_minor",
        "profit_minor",
        "cash_collected_minor",
      ] as const
    ).map((key) =>
      tableAmountColumn<Row>({
        accessorKey: key,
        header: sentence(key.replace(/_minor$/, "")),
        cell: ({ row }) =>
          unsafeIds.has(row.original.id) ? (
            "Unavailable"
          ) : row.original[key] === undefined ? (
            "—"
          ) : (
            <CurrencyAmount
              currency={row.original.currency}
              minor={row.original[key]}
            />
          ),
      }),
    ),
    tableTokenColumn({
      id: "health",
      header: "Health",
      cell: ({ row }) =>
        unsafeIds.has(row.original.id) ? (
          "Unavailable"
        ) : row.original.is_over_budget ? (
          <Badge tone="danger">Over budget</Badge>
        ) : row.original.is_at_risk ? (
          <Badge tone="warning">At risk</Badge>
        ) : (
          <Badge tone="success">On track</Badge>
        ),
    }),
  ];
  return (
    <RelatedList title="Portfolio profitability">
      <p className="text-secondary">
        {`Server portfolio in ${p.currency}. Issued same-currency invoice revenue only.`}
      </p>
      {unsafeIds.size > 0 ? (
        <InlineAlert tone="warning">
          Mixed contract currencies make portfolio financial aggregates and
          affected project metrics unavailable. Contract values remain visible
          in their own currencies.
        </InlineAlert>
      ) : (
        <DetailGrid
          aria-label="Portfolio totals"
          items={[
            {
              label: "Scope",
              value: (
                <MoneyText
                  currency={p.currency}
                  minor={p.portfolio_revised_contract_value_minor}
                />
              ),
            },
            {
              label: "Revenue",
              value: (
                <MoneyText
                  currency={p.currency}
                  minor={p.portfolio_revenue_minor}
                />
              ),
            },
            {
              label: "Job costs",
              value: (
                <MoneyText
                  currency={p.currency}
                  minor={p.portfolio_cost_minor}
                />
              ),
            },
            {
              label: "Profit",
              value: (
                <MoneyText
                  currency={p.currency}
                  minor={p.portfolio_profit_minor}
                />
              ),
            },
            {
              label: "Cash",
              value: (
                <MoneyText
                  currency={p.currency}
                  minor={p.portfolio_cash_collected_minor}
                />
              ),
            },
            {
              label: "Gross margin",
              value: `${formatNumber(p.portfolio_margin_percent)}%`,
            },
            {
              label: "Cost burn",
              value: `${formatNumber(p.portfolio_burn_rate_percent)}%`,
            },
          ]}
        />
      )}
      <DetailGrid
        aria-label="Portfolio project counts"
        items={[
          { label: "Projects", value: formatNumber(p.total_projects) },
          { label: "Active", value: formatNumber(p.active_projects) },
          ...(unsafeIds.size === 0
            ? [
                {
                  label: "At risk",
                  value: formatNumber(p.at_risk_projects_count),
                },
                {
                  label: "Over budget",
                  value: formatNumber(p.over_budget_projects_count),
                },
              ]
            : []),
        ]}
      />
      <DataTable
        mode="client"
        variant="embedded"
        pageSize={10}
        label="Portfolio jobs"
        itemLabel={["job", "jobs"]}
        data={p.projects}
        columns={columns}
        getRowId={(r) => String(r.id)}
      />
    </RelatedList>
  );
}
