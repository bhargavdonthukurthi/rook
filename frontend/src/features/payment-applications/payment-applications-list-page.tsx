import { useState, useMemo, useCallback } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import {
  Plus,
  Eye,
  Download,
  FileSpreadsheet,
  TrendingUp,
  ShieldCheck,
  Clock,
} from "lucide-react";
import {
  Button,
  DataTable,
  DateText,
  MoneyText,
  Badge,
  SummaryStrip,
  SummaryTile,
  Tabs,
  TabsList,
  TabsTrigger,
  buttonVariants,
  readTableState,
  writeTableState,
  type DataTableState,
  useOptionalToast,
} from "../../design-system";
import { ListPage } from "../../layouts";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { useWorkspace } from "../../app/workspace-context";
import { paymentApplicationsApi } from "../../api/payment-applications";
import type { PaymentApplicationRecord } from "../../domain/payment-application";
import { paymentApplicationSpec } from "./payment-application-spec";
import { PaymentApplicationPreviewDialog } from "./payment-application-preview";
import { renderDocumentPdf } from "../../api/render-document-pdf";
import { safeMessage } from "../../api/errors";
import { normalizeCurrency } from "../../domain/money";
import type { PdfDocumentSpec } from "../../document-engine";
import "./payment-applications.css";

export function StatusBadge({
  status,
  value,
}: {
  status?: string;
  domain?: string;
  value?: string;
}) {
  const raw = status ?? value ?? "";
  const normalized = raw.toLowerCase();
  const tone: "neutral" | "warning" | "success" | "info" =
    normalized === "certified"
      ? "success"
      : normalized === "submitted"
        ? "warning"
        : normalized === "invoiced"
          ? "info"
          : "neutral";
  const label =
    normalized === "draft"
      ? "Draft"
      : normalized === "submitted"
        ? "Submitted"
        : normalized === "certified"
          ? "Certified"
          : normalized === "invoiced"
            ? "Invoiced"
            : raw;
  return <Badge tone={tone}>{label}</Badge>;
}

export function PaymentApplicationsListPage() {
  const { store } = useAuth();
  const { context, organization, role } = useWorkspace();
  const toast = useOptionalToast();
  const currency = normalizeCurrency(organization.currency) || "USD";

  const [params, setParams] = useSearchParams();
  const statusFilter = params.get("status") ?? "all";

  const [previewSpec, setPreviewSpec] = useState<PdfDocumentSpec | null>(null);

  const query = useQuery({
    queryKey: queryKey(context, "payment-applications"),
    queryFn: ({ signal }) =>
      paymentApplicationsApi.list(store.api, context, undefined, signal),
  });

  const allApps = useMemo(() => query.data ?? [], [query.data]);

  const metrics = useMemo(() => {
    let totalContractsValue = 0;
    let cumulativeWorkDone = 0;
    let retentionWithheld = 0;
    let pendingAmount = 0;
    let pendingCount = 0;

    for (const app of allApps) {
      totalContractsValue += app.contract_total_minor || 0;
      cumulativeWorkDone += app.cumulative_work_minor || 0;
      retentionWithheld += app.retention_amount_minor || 0;
      if (app.status === "submitted") {
        pendingAmount += app.total_amount_minor || 0;
        pendingCount += 1;
      }
    }

    return {
      totalContractsValue,
      cumulativeWorkDone,
      retentionWithheld,
      pendingAmount,
      pendingCount,
    };
  }, [allApps]);

  const tableState = useMemo(() => {
    const read = readTableState(params);
    const q = params.get("search") || params.get("q") || read.globalFilter;
    return { ...read, globalFilter: q };
  }, [params]);

  const filteredData = useMemo(() => {
    if (statusFilter === "all") return allApps;
    return allApps.filter(
      (app) => app.status.toLowerCase() === statusFilter.toLowerCase(),
    );
  }, [allApps, statusFilter]);

  const handleTabChange = (nextStatus: string) => {
    const nextParams = new URLSearchParams(params);
    if (nextStatus === "all") {
      nextParams.delete("status");
    } else {
      nextParams.set("status", nextStatus);
    }
    nextParams.delete("table.page");
    setParams(nextParams, { replace: true });
  };

  const handleTableStateChange = (nextState: DataTableState) => {
    const nextParams = writeTableState(params, nextState);
    if (statusFilter !== "all") {
      nextParams.set("status", statusFilter);
    } else {
      nextParams.delete("status");
    }
    setParams(nextParams, { replace: true });
  };

  const handleResetFilters = () => {
    const nextParams = new URLSearchParams(params);
    nextParams.delete("status");
    nextParams.delete("table.q");
    nextParams.delete("table.page");
    nextParams.delete("search");
    nextParams.delete("q");
    setParams(nextParams, { replace: true });
  };

  const handleDownload = useCallback(
    async (app: PaymentApplicationRecord) => {
      try {
        const spec = paymentApplicationSpec(organization, app);
        const blob = await renderDocumentPdf(spec, () => true);
        const { saveLocalPdf } = await import("../../api/render-branded");
        const filename = `${app.reference.replace(/[/\\?%*:|"<>]/g, "-") || "payment-application"}.pdf`;
        await saveLocalPdf(blob, filename);
      } catch (err: unknown) {
        toast?.notify({ tone: "error", title: safeMessage(err) });
      }
    },
    [organization, toast],
  );

  const basePath = `/org/${context.orgId}/payment-applications`;

  const columns = useMemo<ColumnDef<PaymentApplicationRecord>[]>(
    () => [
      {
        id: "application_number",
        accessorKey: "application_number",
        header: "App #",
        cell: ({ row }) => (
          <Link
            to={`${basePath}/${row.original.id}`}
            className="font-semibold text-primary"
            style={{ textDecoration: "none" }}
          >
            #{row.original.application_number}
          </Link>
        ),
      },
      {
        id: "reference",
        accessorKey: "reference",
        header: "Reference",
        cell: ({ row }) => (
          <Link
            to={`${basePath}/${row.original.id}`}
            className="text-secondary"
            style={{ fontFamily: "monospace", textDecoration: "underline" }}
          >
            {row.original.reference}
          </Link>
        ),
      },
      {
        id: "project_name",
        accessorKey: "project_name",
        header: "Project",
        cell: ({ row }) => row.original.project_name,
      },
      {
        id: "client_name",
        accessorKey: "client_name",
        header: "Client",
        cell: ({ row }) => row.original.client_name,
      },
      {
        id: "issue_date",
        accessorKey: "issue_date",
        header: "Date",
        cell: ({ row }) => <DateText value={row.original.issue_date} />,
      },
      {
        id: "total_amount_minor",
        accessorKey: "total_amount_minor",
        header: "Claim Amount",
        cell: ({ row }) => (
          <MoneyText
            minor={row.original.total_amount_minor}
            currency={row.original.currency}
            locale="en-US"
          />
        ),
      },
      {
        id: "status",
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => <StatusBadge status={row.original.status} />,
      },
      {
        id: "actions",
        header: "Actions",
        cell: ({ row }) => {
          const app = row.original;
          return (
            <div style={{ display: "flex", gap: "6px" }}>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  const spec = paymentApplicationSpec(organization, app);
                  setPreviewSpec(spec);
                }}
              >
                <Eye size={14} style={{ marginRight: 4 }} /> View
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void handleDownload(app)}
              >
                <Download size={14} style={{ marginRight: 4 }} /> PDF
              </Button>
            </div>
          );
        },
      },
    ],
    [organization, handleDownload, basePath],
  );

  const canCreate = role !== "viewer";

  const newButton = canCreate ? (
    <Link
      to={`${basePath}/new`}
      className={buttonVariants({ variant: "primary" })}
    >
      <Plus aria-hidden="true" style={{ marginRight: 4 }} />
      + New Payment Application
    </Link>
  ) : undefined;

  return (
    <Tabs
      value={statusFilter}
      onValueChange={handleTabChange}
      style={{ display: "contents" }}
    >
      <ListPage
        title="Subcontractor Payment Applications"
        description="Automated cumulative progress tracking, retention calculations, and invoice conversions."
        actions={newButton}
        metrics={
          <SummaryStrip label="Payment applications summary">
            <SummaryTile
              label="Total Contracts Value"
              icon={FileSpreadsheet}
              tone="info"
              pending={query.isPending}
              value={
                <MoneyText
                  minor={metrics.totalContractsValue}
                  currency={currency}
                  locale="en-US"
                />
              }
              scope="Across all contracts"
            />
            <SummaryTile
              label="Cumulative Work Done"
              icon={TrendingUp}
              tone="success"
              pending={query.isPending}
              value={
                <MoneyText
                  minor={metrics.cumulativeWorkDone}
                  currency={currency}
                  locale="en-US"
                />
              }
              scope="Total work completed to date"
            />
            <SummaryTile
              label="Retention Withheld"
              icon={ShieldCheck}
              tone="warning"
              pending={query.isPending}
              value={
                <MoneyText
                  minor={metrics.retentionWithheld}
                  currency={currency}
                  locale="en-US"
                />
              }
              scope="Cumulative retention deducted"
            />
            <SummaryTile
              label="Pending Approval"
              icon={Clock}
              tone={metrics.pendingCount > 0 ? "warning" : "neutral"}
              pending={query.isPending}
              value={
                <MoneyText
                  minor={metrics.pendingAmount}
                  currency={currency}
                  locale="en-US"
                />
              }
              scope={`${metrics.pendingCount} claim${metrics.pendingCount === 1 ? "" : "s"} pending review`}
            />
          </SummaryStrip>
        }
        filters={
          <TabsList label="Payment application status">
            <TabsTrigger value="all" count={allApps.length}>
              All
            </TabsTrigger>
            <TabsTrigger
              value="draft"
              count={allApps.filter((a) => a.status === "draft").length}
            >
              Draft
            </TabsTrigger>
            <TabsTrigger
              value="submitted"
              count={allApps.filter((a) => a.status === "submitted").length}
            >
              Submitted
            </TabsTrigger>
            <TabsTrigger
              value="certified"
              count={allApps.filter((a) => a.status === "certified").length}
            >
              Certified
            </TabsTrigger>
            <TabsTrigger
              value="invoiced"
              count={allApps.filter((a) => a.status === "invoiced").length}
            >
              Invoiced
            </TabsTrigger>
          </TabsList>
        }
      >
        <DataTable
          label="payment applications"
          itemLabel={["payment application", "payment applications"]}
          mode="client"
          state={tableState}
          onStateChange={handleTableStateChange}
          data={filteredData}
          columns={columns}
          getRowId={(r) => String(r.id)}
          loading={query.isPending}
          error={query.isError ? safeMessage(query.error) : undefined}
          onRetry={() => void query.refetch()}
          isFiltered={statusFilter !== "all" || Boolean(tableState.globalFilter)}
          onResetFilters={handleResetFilters}
          emptyTitle="No payment applications yet"
          emptyDescription="Create a payment application to track subcontractor progress and cumulative claims."
          emptyAction={newButton}
          resultCount
        />

        <PaymentApplicationPreviewDialog
          open={Boolean(previewSpec)}
          spec={previewSpec}
          onClose={() => setPreviewSpec(null)}
        />
      </ListPage>
    </Tabs>
  );
}

export default PaymentApplicationsListPage;
