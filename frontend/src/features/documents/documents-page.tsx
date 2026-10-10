import { useMemo } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import {
  DataTable,
  MoneyText,
  DateText,
  StatusBadge,
  Select,
  FormField,
  StatCard,
  InlineAlert,
} from "../../design-system";
import { readTableState, writeTableState } from "../../design-system/table-url";
import { ListPage } from "../../layouts";
import { useWorkspace } from "../../app/workspace-context";
import { useDocuments } from "./hooks";
import {
  filterDocuments,
  financialSummary,
  effectiveCurrency,
  currencyConflict,
  savedMinor,
  type DocumentRow,
} from "./model";
import { safeMessage } from "../../api/errors";
export default function DocumentsPage() {
  const location = useLocation();
  const kind = location.pathname.includes("/quotes") ? "quote" : "invoice";
  const { context, organization, role } = useWorkspace();
  const query = useDocuments(kind);
  const [params, setParams] = useSearchParams();
  const filter = params.get("status") ?? "all";
  const setFilter = (v: string) => {
    const next = new URLSearchParams(params);
    next.set("status", v);
    next.set("table.page", "0");
    setParams(next);
  };
  const path = `/org/${context.orgId}/${kind === "quote" ? "quotes" : "invoices"}`;
  const columns = useMemo<ColumnDef<DocumentRow>[]>(
    () => [
      {
        accessorKey: "reference",
        header: "Reference",
        cell: ({ row }) => (
          <Link to={`${path}/${row.original.id}`}>
            {row.original.reference}
          </Link>
        ),
      },
      {
        id: "recipient",
        accessorFn: (r) =>
          `${typeof r.meta_json.client_display_name === "string" && r.meta_json.client_display_name.trim() ? r.meta_json.client_display_name.trim() : r.recipient} ${r.recipient}`,
        cell: ({ row }) =>
          typeof row.original.meta_json.client_display_name === "string" &&
          row.original.meta_json.client_display_name.trim()
            ? row.original.meta_json.client_display_name.trim()
            : row.original.recipient,
        header: "Client",
      },
      { accessorKey: "project", header: "Project" },
      {
        accessorKey: "issue_date",
        header: "Issue date",
        cell: ({ row }) => <DateText value={row.original.issue_date} />,
      },
      {
        accessorKey: "due_date",
        header: kind === "quote" ? "Valid until" : "Due date",
        cell: ({ row }) => <DateText value={row.original.due_date} />,
      },
      {
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => (
          <StatusBadge domain={kind} value={row.original.status} />
        ),
      },
      ...(["total", "balance_due"] as const)
        .filter((key) => kind === "invoice" || key === "total")
        .map((key) => ({
          id: key,
          accessorFn: (r: DocumentRow) =>
            savedMinor(
              r[`${key}_minor`],
              r[key],
              effectiveCurrency(r, organization.currency),
            ),
          header: key === "total" ? "Total" : "Outstanding",
          meta: { align: "right" as const },
          cell: ({ row }: { row: { original: DocumentRow } }) => (
            <MoneyText
              currency={effectiveCurrency(row.original, organization.currency)}
              minor={savedMinor(
                row.original[`${key}_minor`],
                row.original[key],
                effectiveCurrency(row.original, organization.currency),
              )}
            />
          ),
        })),
    ],
    [path, kind, organization.currency],
  );
  const rows = query.data ?? [];
  const data = filterDocuments(rows, kind, filter);
  const groups = query.isSuccess
    ? financialSummary(rows, organization.currency)
    : [];
  return (
    <ListPage
      title={kind === "quote" ? "Quotes" : "Invoices"}
      actions={role !== "viewer" && <Link to={`${path}/new`}>New {kind}</Link>}
      filters={
        <FormField label="Status filter">
          <Select value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="all">All statuses</option>
            {(kind === "quote"
              ? ["pending", "draft", "approved", "rejected"]
              : [
                  "unpaid",
                  "draft",
                  "open",
                  "pending_approval",
                  "approved",
                  "overdue",
                  "partially_paid",
                  "paid_retention",
                  "paid",
                  "void",
                ]
            ).map((s) => (
              <option key={s} value={s}>
                {s.replaceAll("_", " ")}
              </option>
            ))}
          </Select>
        </FormField>
      }
      metrics={
        <>
          {groups.map((g) => (
            <section
              key={g.currency}
              aria-label={`${g.currency} summary`}
              className="metric-grid"
            >
              {(kind === "quote"
                ? ["total", "approved", "pending"]
                : (["outstanding", "overdue", "dueToday", "due30"] as const)
              ).map((key) => (
                <StatCard
                  key={key}
                  label={
                    {
                      total: "Total quoted",
                      approved: "Approved quotes",
                      pending: "Other quotes",
                      outstanding: "Outstanding",
                      overdue: "Overdue",
                      dueToday: "Due today",
                      due30: "Due within 30 days",
                    }[key as "total"]
                  }
                  scope={g.currency}
                  value={
                    <MoneyText
                      currency={g.currency}
                      minor={g[key as "total"]}
                    />
                  }
                />
              ))}
              {kind === "invoice" && (
                <StatCard
                  label="Average days to pay"
                  scope={`${g.currency} paid invoices`}
                  value={
                    g.paidCount
                      ? String(g.paidDays / g.paidCount)
                      : "No paid history"
                  }
                />
              )}
            </section>
          ))}
        </>
      }
    >
      {rows.some(currencyConflict) && (
        <InlineAlert tone="warning">
          Stored document currency is used. Metadata contains a different
          currency; no conversion has been made.
        </InlineAlert>
      )}
      <DataTable
        label={kind === "quote" ? "Quotes" : "Invoices"}
        mode="client"
        state={readTableState(params)}
        onStateChange={(state) => setParams(writeTableState(params, state))}
        data={data}
        columns={columns}
        getRowId={(r) => String(r.id)}
        loading={query.isPending}
        error={query.isError ? safeMessage(query.error) : undefined}
        onRetry={() => void query.refetch()}
      />
    </ListPage>
  );
}
