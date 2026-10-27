import { isRatesOnly } from "../../domain/quote-pricing";
import { useMemo } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import { Plus, Eye, Pencil, Copy, MoreVertical } from "lucide-react";
import {
  Button,
  buttonVariants,
  DataTable,
  MoneyText,
  DateText,
  StatusBadge,
  Select,
  FormField,
  StatCard,
  InlineAlert,
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "../../design-system";
import { cn } from "../../design-system/utils";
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
          <Link
            to={`${path}/${row.original.id}`}
            className="font-medium text-text-primary hover:text-primary transition-colors"
          >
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
            isRatesOnly(r.kind, r.meta_json)
              ? undefined
              : savedMinor(
                  r[`${key}_minor`],
                  r[key],
                  effectiveCurrency(r, organization.currency),
                ),
          header: key === "total" ? "Total" : "Outstanding",
          meta: { align: "right" as const },
          cell: ({ row }: { row: { original: DocumentRow } }) => (
            <div className="font-semibold tabular-nums text-text-primary">
              {isRatesOnly(row.original.kind, row.original.meta_json) ? (
                "Rates only"
              ) : (
                <MoneyText
                  currency={effectiveCurrency(
                    row.original,
                    organization.currency,
                  )}
                  minor={savedMinor(
                    row.original[`${key}_minor`],
                    row.original[key],
                    effectiveCurrency(row.original, organization.currency),
                  )}
                />
              )}
            </div>
          ),
        })),
      {
        id: "actions",
        header: "Actions",
        enableSorting: false,
        cell: ({ row }) => {
          const doc = row.original;
          return (
            <div className="flex items-center justify-end gap-1">
              <Link
                to={`${path}/${doc.id}`}
                className={cn(
                  buttonVariants({ variant: "ghost", size: "sm" }),
                  "h-8 w-8 p-0 text-text-secondary hover:text-text-primary inline-flex items-center justify-center rounded-lg",
                )}
                title="View details"
              >
                <Eye className="h-4 w-4" />
              </Link>
              {role !== "viewer" && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-8 w-8 p-0 text-text-secondary hover:text-text-primary"
                      title="More actions"
                    >
                      <MoreVertical className="h-4 w-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem asChild>
                      <Link to={`${path}/${doc.id}/edit`}>
                        <Pencil className="h-3.5 w-3.5 mr-2 text-text-secondary" />
                        Edit {kind}
                      </Link>
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild>
                      <Link to={`${path}/${doc.id}/edit?duplicate=1`}>
                        <Copy className="h-3.5 w-3.5 mr-2 text-text-secondary" />
                        Duplicate as draft
                      </Link>
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          );
        },
      },
    ],
    [path, kind, organization.currency, role],
  );

  const rows = query.data ?? [];
  const data = filterDocuments(rows, kind, filter);
  const groups = query.isSuccess
    ? financialSummary(rows, organization.currency)
    : [];

  return (
    <ListPage
      title={kind === "quote" ? "Quotes" : "Invoices"}
      description={
        kind === "quote"
          ? "Create, track, and convert client proposals and cost estimates."
          : "Manage billing, track outstanding receivables, and record retention."
      }
      actions={
        role !== "viewer" && (
          <Link to={`${path}/new`} className={cn(buttonVariants(), "gap-2")}>
            <Plus className="h-4 w-4" />
            New {kind === "quote" ? "Quote" : "Invoice"}
          </Link>
        )
      }
      filters={
        <div className="w-56">
          <FormField label="Status Filter">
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
        </div>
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
                      ? `${Math.round(g.paidDays / g.paidCount)} days`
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
      <div className="rounded-2xl border border-border bg-surface overflow-hidden shadow-xs">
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
      </div>
    </ListPage>
  );
}
