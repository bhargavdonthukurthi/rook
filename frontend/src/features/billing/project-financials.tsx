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
import { canSeeCost } from "../../auth/permissions";
import { useWorkspace } from "../../app/workspace-context";
import { queryKey } from "../../auth/session";
import { billingApi } from "../../api/billing";
import { safeMessage } from "../../api/errors";
import { formatHours, formatNumber } from "../../domain/number-format";
import { useDocuments } from "../documents/public";
import {
  effectiveCurrency,
  savedMinor,
  type DocumentRow,
} from "../documents/public";
import { DocumentBillingActions } from "./document-actions";
import { useContracts } from "./hooks";
import "../projects/public";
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
/** "cost_of_labor" -> "Cost of labor". */
function sentence(key: string): string {
  const text = key.replaceAll("_", " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}
function isPositive(value: number | null | undefined): value is number {
  return typeof value === "number" && value > 0;
}
function Profitability({ projectId }: { projectId: number }) {
  const { store } = useAuth();
  const { context, role } = useWorkspace();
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
  const showCosts = canSeeCost(role) && p.cost_visible !== false;
  const isRateOnly = p.pricing_mode === "RATE_ONLY";
  const variationsMinor =
    p.contract_value_minor != null && p.revised_contract_value_minor != null
      ? p.revised_contract_value_minor - p.contract_value_minor
      : 0;
  const unpaidMinor = p.unpaid_balance_minor ?? p.outstanding_receivable_minor;

  const contractItems: DetailGridItem[] = [
    ...(!isRateOnly && p.contract_value_minor != null
      ? [
          {
            label: "Original contract",
            value: <MoneyText currency={p.currency} minor={p.contract_value_minor} />,
          },
        ]
      : []),
    ...(!isRateOnly && variationsMinor !== 0
      ? [
          {
            label: "Approved variations",
            value: <MoneyText currency={p.currency} minor={variationsMinor} />,
          },
        ]
      : []),
    ...(!isRateOnly && p.revised_contract_value_minor != null
      ? [
          {
            label: "Revised contract",
            value: (
              <MoneyText
                currency={p.currency}
                minor={p.revised_contract_value_minor}
              />
            ),
          },
        ]
      : []),
    ...(isPositive(p.estimated_value_minor)
      ? [
          {
            label: "Estimated value",
            value: (
              <MoneyText currency={p.currency} minor={p.estimated_value_minor} />
            ),
          },
        ]
      : []),
    ...(isPositive(p.lpo_cap_minor)
      ? [
          {
            label: "LPO cap",
            value: <MoneyText currency={p.currency} minor={p.lpo_cap_minor} />,
          },
        ]
      : []),
    {
      label: "Billed revenue",
      value: <MoneyText currency={p.currency} minor={p.revenue_minor} />,
    },
    ...(isPositive(p.credit_notes_minor)
      ? [
          {
            label: "Approved credit notes",
            value: (
              <MoneyText currency={p.currency} minor={p.credit_notes_minor} />
            ),
          },
        ]
      : []),
    ...(p.cash_collected_minor != null
      ? [
          {
            label: "Cash collected",
            value: (
              <MoneyText currency={p.currency} minor={p.cash_collected_minor} />
            ),
          },
        ]
      : []),
    ...(unpaidMinor != null
      ? [
          {
            label: "Outstanding receivable",
            value: <MoneyText currency={p.currency} minor={unpaidMinor} />,
          },
        ]
      : []),
    ...(isPositive(p.retention_held_minor)
      ? [
          {
            label: "Retention held",
            value: (
              <MoneyText currency={p.currency} minor={p.retention_held_minor} />
            ),
          },
        ]
      : []),
    ...(!isRateOnly && p.revised_contract_value_minor != null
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

  const forecastMinor = p.forecast_profit_minor ?? p.projected_profit_minor;
  const forecastMargin = p.forecast_margin_percent ?? p.projected_margin_percent;
  const profitItems: DetailGridItem[] = showCosts
    ? [
        ...(p.profit_minor != null
          ? [
              {
                label: "Gross profit",
                value: <MoneyText currency={p.currency} minor={p.profit_minor} />,
              },
            ]
          : []),
        ...(p.gross_margin_percent != null
          ? [
              {
                label: "Gross margin",
                value: `${formatNumber(p.gross_margin_percent)}%`,
              },
            ]
          : []),
        ...(p.cost_minor != null
          ? [
              {
                label: "Job costs",
                value: <MoneyText currency={p.currency} minor={p.cost_minor} />,
              },
            ]
          : []),
        ...(p.pricing_mode === "LUMP_SUM" || p.pricing_mode === "MIXED"
          ? [
              {
                label: "Forecast profit",
                value:
                  p.forecast_available !== false && forecastMinor != null ? (
                    <MoneyText currency={p.currency} minor={forecastMinor} />
                  ) : (
                    "Unavailable"
                  ),
              },
              ...(p.forecast_available !== false && forecastMargin != null
                ? [
                    {
                      label: "Forecast margin",
                      value: `${formatNumber(forecastMargin)}%`,
                    },
                  ]
                : []),
            ]
          : p.pricing_mode == null
            ? [
                ...(forecastMinor != null
                  ? [
                      {
                        label: "Projected profit",
                        value: (
                          <MoneyText currency={p.currency} minor={forecastMinor} />
                        ),
                      },
                    ]
                  : []),
                ...(forecastMargin != null
                  ? [
                      {
                        label: "Projected margin",
                        value: `${formatNumber(forecastMargin)}%`,
                      },
                    ]
                  : []),
              ]
            : []),
        ...(p.cost_burn_rate_percent != null &&
        (!isRateOnly || p.cost_burn_rate_percent > 0)
          ? [
              {
                label: "Cost burn",
                value: `${formatNumber(p.cost_burn_rate_percent)}%`,
              },
            ]
          : []),
        ...(p.invoiced_progress_percent != null && !isRateOnly
          ? [
              {
                label: "Invoiced progress",
                value: `${formatNumber(p.invoiced_progress_percent)}%`,
              },
            ]
          : []),
        ...(p.cash_realization_percent != null && p.revenue_minor > 0
          ? [
              {
                label: "Cash realization",
                value: `${formatNumber(p.cash_realization_percent)}%`,
              },
            ]
          : []),
      ]
    : [];

  const cb = p.cost_breakdown ?? {};
  const hasSplitLabor = "timesheet_or_payroll_labor_minor" in cb;
  const costRows: DetailGridItem[] = [];
  if (showCosts) {
    if (hasSplitLabor) {
      if (isPositive(cb.timesheet_or_payroll_labor_minor)) {
        costRows.push({
          label: "Timesheet & payroll labour",
          value: (
            <MoneyText
              currency={p.currency}
              minor={cb.timesheet_or_payroll_labor_minor}
            />
          ),
        });
      }
      if (isPositive(cb.unlinked_labor_expense_minor)) {
        costRows.push({
          label: "Unlinked labour expenses",
          value: (
            <MoneyText
              currency={p.currency}
              minor={cb.unlinked_labor_expense_minor}
            />
          ),
        });
      }
    } else if (isPositive(cb.labor_minor)) {
      costRows.push({
        label: "Labour",
        value: <MoneyText currency={p.currency} minor={cb.labor_minor} />,
      });
    }
    const otherCostKeys: Array<[string, string]> = [
      ["materials_minor", "Materials"],
      ["equipment_minor", "Equipment"],
      ["subcontractor_minor", "Subcontractor"],
      ["reimbursements_minor", "Reimbursements"],
      ["purchase_bills_minor", "Purchase bills"],
      ["travel_minor", "Travel"],
      ["overhead_minor", "Overhead"],
      ["other_minor", "Other"],
    ];
    for (const [key, label] of otherCostKeys) {
      const val = cb[key];
      if (isPositive(val)) {
        costRows.push({
          label,
          value: <MoneyText currency={p.currency} minor={val} />,
        });
      }
    }
    const costTotal = cb.total_minor ?? p.cost_minor;
    if (costRows.length > 0 && costTotal != null) {
      costRows.push({
        label: "Total job costs",
        value: <MoneyText currency={p.currency} minor={costTotal} />,
      });
    }
  }
  const linkedLaborMinor = showCosts ? cb.linked_labor_expense_minor : undefined;

  const commitmentItems: DetailGridItem[] = [
    ...(isPositive(p.unbilled_work_minor)
      ? [
          {
            label: "Unbilled work",
            value: (
              <MoneyText currency={p.currency} minor={p.unbilled_work_minor} />
            ),
          },
        ]
      : []),
    ...(isPositive(p.subcontractor_commitments_minor)
      ? [
          {
            label: "Subcontractor commitments",
            value: (
              <MoneyText
                currency={p.currency}
                minor={p.subcontractor_commitments_minor}
              />
            ),
          },
        ]
      : []),
  ];

  const lh = p.labor_hours ?? {};
  const laborItems: DetailGridItem[] = [];
  const totalHoursVal = lh.total_hours;
  if (typeof totalHoursVal === "number" && totalHoursVal > 0) {
    if (isPositive(lh.regular_hours)) {
      laborItems.push({
        label: "Regular hours",
        value: formatHours(lh.regular_hours),
      });
    }
    if (isPositive(lh.overtime_hours)) {
      laborItems.push({
        label: "Overtime hours",
        value: formatHours(lh.overtime_hours),
      });
    }
    laborItems.push({
      label: "Total hours",
      value: formatHours(totalHoursVal),
    });
  } else {
    for (const [key, value] of Object.entries(lh)) {
      if (key.endsWith("_milli") || value <= 0) continue;
      laborItems.push({ label: sentence(key), value: formatHours(value) });
    }
  }

  const activityItems: DetailGridItem[] = [
    ...(isPositive(p.invoices_count)
      ? [{ label: "Invoices", value: formatNumber(p.invoices_count) }]
      : []),
    ...(isPositive(p.expenses_count)
      ? [{ label: "Expenses", value: formatNumber(p.expenses_count) }]
      : []),
    ...(isPositive(p.linked_expenses_count)
      ? [
          {
            label: "Linked payroll expenses",
            value: formatNumber(p.linked_expenses_count),
          },
        ]
      : []),
    ...(isPositive(p.timesheets_count)
      ? [{ label: "Timesheets", value: formatNumber(p.timesheets_count) }]
      : []),
    ...(isPositive(p.reimbursements_count)
      ? [
          {
            label: "Reimbursements",
            value: formatNumber(p.reimbursements_count),
          },
        ]
      : []),
  ];

  const scopeNote = isRateOnly
    ? `Financial summary in ${p.currency}. Rate-only scope: showing margin to date on ex-VAT issued invoices.`
    : p.pricing_mode === "MIXED"
      ? `Financial summary in ${p.currency}. Mixed scope: ex-VAT issued invoices less approved credit notes.`
      : `Financial summary in ${p.currency}. Ex-VAT issued invoices less approved credit notes; no FX conversion.`;

  return (
    <RelatedList title="Job profitability">
      <p className="text-secondary">{scopeNote}</p>
      {unsafe ? (
        <InlineAlert tone="warning">
          Mixed contract currencies cannot be reliably attributed in this
          summary. Financial aggregates and derived health metrics are
          unavailable. Review each contract in its stored currency.
        </InlineAlert>
      ) : (
        <>
          {showCosts && (p.is_at_risk || p.is_over_budget) && (
            <InlineAlert tone="warning">
              {p.is_over_budget ? "Job is over budget." : "Job is at risk."}
            </InlineAlert>
          )}
          <h3>Contract &amp; billing</h3>
          <DetailGrid
            aria-label="Contract and billing position"
            items={contractItems}
          />
          {showCosts ? (
            <>
              <h3>Job profitability</h3>
              <DetailGrid aria-label="Job financials" items={profitItems} />
              {(p.pricing_mode === "LUMP_SUM" || p.pricing_mode === "MIXED") &&
                p.forecast_available === false &&
                p.forecast_unavailable_reason && (
                  <p className="text-xs text-muted-foreground">
                    {p.forecast_unavailable_reason}
                  </p>
                )}
            </>
          ) : (
            <InlineAlert tone="info">
              Job costs, margin, and forecast figures are visible to editors and
              administrators only.
            </InlineAlert>
          )}
          {commitmentItems.length > 0 && (
            <>
              <h3>Unbilled work &amp; commitments</h3>
              <DetailGrid
                aria-label="Unbilled work and commitments"
                items={commitmentItems}
              />
            </>
          )}
          {(costRows.length > 0 || isPositive(linkedLaborMinor)) && (
            <>
              <h3>Cost breakdown</h3>
              {costRows.length > 0 && (
                <DetailGrid aria-label="Cost composition" items={costRows} />
              )}
              {isPositive(linkedLaborMinor) && (
                <p className="text-xs text-muted-foreground">
                  {"Linked labour expenses (already covered by timesheets or payroll, excluded from total): "}
                  <MoneyText currency={p.currency} minor={linkedLaborMinor} />
                </p>
              )}
            </>
          )}
        </>
      )}
      {laborItems.length > 0 && (
        <>
          <h3>Labour hours</h3>
          <DetailGrid aria-label="Labor hours" items={laborItems} />
        </>
      )}
      {activityItems.length > 0 && (
        <>
          <h3>Activity counts</h3>
          <DetailGrid aria-label="Record counts" items={activityItems} />
        </>
      )}
    </RelatedList>
  );
}
export function PortfolioProfitability() {
  const { store } = useAuth();
  const { context, role } = useWorkspace();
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
    showCosts = canSeeCost(role) && p.cost_visible !== false,
    unsafeIds = new Set(
      contracts.data
        .filter((c) => c.status !== "TERMINATED" && c.currency !== p.currency)
        .map((c) => c.project_id),
    );
  type Row = (typeof p.projects)[number];
  const amountKeys = (
    showCosts
      ? [
          "revised_contract_value_minor",
          "revenue_minor",
          "cost_minor",
          "profit_minor",
          "cash_collected_minor",
        ]
      : ["revised_contract_value_minor", "revenue_minor", "cash_collected_minor"]
  ) as ReadonlyArray<
    | "revised_contract_value_minor"
    | "revenue_minor"
    | "cost_minor"
    | "profit_minor"
    | "cash_collected_minor"
  >;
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
    ...amountKeys.map((key) =>
      tableAmountColumn<Row>({
        accessorKey: key,
        header: sentence(key.replace(/_minor$/, "")),
        cell: ({ row }) =>
          unsafeIds.has(row.original.id) ? (
            "Unavailable"
          ) : row.original[key] == null ? (
            "—"
          ) : (
            <CurrencyAmount
              currency={row.original.currency}
              minor={row.original[key]}
            />
          ),
      }),
    ),
    ...(showCosts
      ? [
          tableTokenColumn<Row>({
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
        ]
      : []),
  ];
  return (
    <RelatedList title="Portfolio profitability">
      <p className="text-secondary">
        {`Portfolio summary in ${p.currency}. Ex-VAT issued same-currency invoice revenue only.`}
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
            ...(showCosts && p.portfolio_cost_minor != null
              ? [
                  {
                    label: "Job costs",
                    value: (
                      <MoneyText
                        currency={p.currency}
                        minor={p.portfolio_cost_minor}
                      />
                    ),
                  },
                ]
              : []),
            ...(showCosts && p.portfolio_profit_minor != null
              ? [
                  {
                    label: "Profit",
                    value: (
                      <MoneyText
                        currency={p.currency}
                        minor={p.portfolio_profit_minor}
                      />
                    ),
                  },
                ]
              : []),
            {
              label: "Cash",
              value: (
                <MoneyText
                  currency={p.currency}
                  minor={p.portfolio_cash_collected_minor}
                />
              ),
            },
            ...(showCosts && p.portfolio_margin_percent != null
              ? [
                  {
                    label: "Gross margin",
                    value: `${formatNumber(p.portfolio_margin_percent)}%`,
                  },
                ]
              : []),
            ...(showCosts && p.portfolio_burn_rate_percent != null
              ? [
                  {
                    label: "Cost burn",
                    value: `${formatNumber(p.portfolio_burn_rate_percent)}%`,
                  },
                ]
              : []),
          ]}
        />
      )}
      <DetailGrid
        aria-label="Portfolio project counts"
        items={[
          { label: "Projects", value: formatNumber(p.total_projects) },
          { label: "Active", value: formatNumber(p.active_projects) },
          ...(showCosts && unsafeIds.size === 0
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
