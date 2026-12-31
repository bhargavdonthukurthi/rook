import { useState, useMemo, useCallback } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import {
  Copy,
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
  CurrencyAmount,
  DataTable,
  DateText,
  ErrorState,
  FilterField,
  ListHeader,
  MoneyText,
  Select,
  StatusBadge,
  SummaryStrip,
  SummaryTile,
  Tabs,
  TabsList,
  TabsTrigger,
  buttonVariants,
  readTableState,
  tableAmountColumn,
  tableTextColumn,
  tableTokenColumn,
  writeTableState,
  type DataTableState,
  useOptionalToast,
} from "../../design-system";
import { ListPage } from "../../layouts";
import { ModuleReportPage } from "../../layouts/module-report";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { useWorkspace } from "../../app/workspace-context";
import { canEditNonRetail } from "../../auth/permissions";
import { paymentApplicationsApi } from "../../api/payment-applications";
import type { PaymentApplicationRecord } from "../../domain/payment-application";
import { paymentApplicationSpec } from "./payment-application-spec";
import { PaymentApplicationPreviewDialog } from "./payment-application-preview";
import { renderDocumentPdf } from "../../api/render-document-pdf";
import { useBrandedStyledSpec } from "../documents/public";
import { safeMessage } from "../../api/errors";
import { normalizeCurrency } from "../../domain/money";
import type { PdfDocumentSpec } from "../../document-engine";
import "./payment-applications.css";

export function PaymentApplicationsListPage() {
  const { store } = useAuth();
  const { context, organization, role } = useWorkspace();
  const toast = useOptionalToast();
  const brandedStyledSpec = useBrandedStyledSpec();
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

  function reportMetrics() {
    const matchingCurrencyApps = allApps.filter(
      (app) => (normalizeCurrency(app.currency) || currency) === currency,
    );
    const hasMixedCurrencies = matchingCurrencyApps.length !== allApps.length;
    let totalContractsValue = 0;
    let cumulativeWorkDone = 0;
    let retentionWithheld = 0;
    let pendingAmount = 0;
    let pendingCount = 0;

    for (const app of matchingCurrencyApps) {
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
      hasMixedCurrencies,
    };
  }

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
    nextParams.delete("search");
    nextParams.delete("q");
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
        const spec = await brandedStyledSpec(
          paymentApplicationSpec(organization, app),
        );
        const blob = await renderDocumentPdf(spec, () => true);
        const { saveLocalPdf } = await import("../../api/render-branded");
        const filename = `${app.reference.replace(/[/\\?%*:|"<>]/g, "-") || "payment-application"}.pdf`;
        await saveLocalPdf(blob, filename);
      } catch (err: unknown) {
        toast?.notify({ tone: "error", title: safeMessage(err) });
      }
    },
    [organization, toast, brandedStyledSpec],
  );

  const basePath = `/org/${context.orgId}/payment-applications`;

  const columns = useMemo<ColumnDef<PaymentApplicationRecord>[]>(
    () => [
      tableTokenColumn(
        {
          id: "application_number",
          enableHiding: false,
          accessorKey: "application_number",
          header: "App #",
          cell: ({ row }) => (
            <Link
              to={`${basePath}/${row.original.id}`}
              className="font-semibold text-primary payment-apps-ref-link"
            >
              #{row.original.application_number}
            </Link>
          ),
        },
        "reference",
      ),
      tableTokenColumn({
        id: "reference",
        accessorKey: "reference",
        header: "Reference",
        cell: ({ row }) => (
          <Link
            to={`${basePath}/${row.original.id}`}
            className="text-secondary detail-field-mono"
          >
            {row.original.reference}
          </Link>
        ),
      }),
      tableTextColumn({
        id: "project_name",
        accessorKey: "project_name",
        header: "Project",
        cell: ({ row }) => row.original.project_name,
      }),
      tableTextColumn({
        id: "client_name",
        accessorKey: "client_name",
        header: "Client",
        cell: ({ row }) => row.original.client_name,
      }),
      tableTokenColumn({
        id: "issue_date",
        accessorKey: "issue_date",
        header: "Date",
        cell: ({ row }) => <DateText value={row.original.issue_date} />,
      }),
      tableAmountColumn({
        id: "total_amount_minor",
        accessorKey: "total_amount_minor",
        header: "Claim Amount",
        cell: ({ row }) => (
          <CurrencyAmount
            minor={row.original.total_amount_minor}
            currency={row.original.currency}
            locale="en-US"
          />
        ),
      }),
      tableTokenColumn({
        id: "status",
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => <StatusBadge domain="payment_application" value={row.original.status} />,
      }),
      tableTokenColumn(
        {
          id: "actions",
          header: "Actions",
          enableSorting: false,
          cell: ({ row }) => {
            const app = row.original;
            return (
              <div className="payment-apps-row-actions">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    const spec = paymentApplicationSpec(organization, app);
                    setPreviewSpec(spec);
                  }}
                >
                  <Eye aria-hidden="true" />
                  View
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => void handleDownload(app)}
                >
                  <Download aria-hidden="true" />
                  PDF
                </Button>
                {canEditNonRetail(role) && (
                  <Link
                    to={`${basePath}/new?duplicateFrom=${app.id}`}
                    className={buttonVariants({ variant: "ghost", size: "sm" })}
                    title="Duplicate as new draft"
                  >
                    <Copy aria-hidden="true" />
                    Duplicate
                  </Link>
                )}
              </div>
            );
          },
        },
        "actions",
      ),
    ],
    [organization, handleDownload, basePath, role],
  );

  const canCreate = canEditNonRetail(role);

  const newButton = canCreate ? (
    <Link
      to={`${basePath}/new`}
      className={buttonVariants({ variant: "primary" })}
    >
      <Plus aria-hidden="true" />
      New Payment Application
    </Link>
  ) : undefined;

  if (params.get("section") === "report") {
    const metrics = reportMetrics();
    return (
      <ModuleReportPage title="Payment applications report">
        <p className="text-secondary">Across all application statuses, in {currency}. Directory filters do not change these totals.</p>
        {query.isError ? (
          <ErrorState description={safeMessage(query.error)} onRetry={() => void query.refetch()} />
        ) : (
          <SummaryStrip label="Payment applications summary">
            <SummaryTile
              label="Total Contracts Value"
              icon={FileSpreadsheet}
              tone="info"
              pending={query.isPending}
              value={<MoneyText minor={metrics.totalContractsValue} currency={currency} locale="en-US" />}
              scope={metrics.hasMixedCurrencies ? `Showing ${currency} claims only` : "Across all contracts"}
            />
            <SummaryTile
              label="Cumulative Work Done"
              icon={TrendingUp}
              tone="success"
              pending={query.isPending}
              value={<MoneyText minor={metrics.cumulativeWorkDone} currency={currency} locale="en-US" />}
              scope="Total work completed to date"
            />
            <SummaryTile
              label="Retention Withheld"
              icon={ShieldCheck}
              tone="warning"
              pending={query.isPending}
              value={<MoneyText minor={metrics.retentionWithheld} currency={currency} locale="en-US" />}
              scope="Cumulative retention deducted"
            />
            <SummaryTile
              label="Pending Approval"
              icon={Clock}
              tone={metrics.pendingCount > 0 ? "warning" : "neutral"}
              pending={query.isPending}
              value={<MoneyText minor={metrics.pendingAmount} currency={currency} locale="en-US" />}
              scope={`${metrics.pendingCount} claim${metrics.pendingCount === 1 ? "" : "s"} pending review`}
            />
          </SummaryStrip>
        )}
      </ModuleReportPage>
    );
  }
  const quickStatusTabs = ["all", "draft", "submitted", "certified"] as const;
  const allStatusOptions = [
    { value: "all", label: "All" },
    { value: "draft", label: "Draft" },
    { value: "submitted", label: "Submitted" },
    { value: "certified", label: "Certified" },
    { value: "invoiced", label: "Invoiced" },
    { value: "void", label: "Void" },
  ] as const;
  const activeQuickTab = quickStatusTabs.includes(
    statusFilter as (typeof quickStatusTabs)[number],
  )
    ? statusFilter
    : "";
  const statusChips =
    statusFilter !== "all"
      ? [
          {
            id: "status",
            label: `Status: ${
              allStatusOptions.find((opt) => opt.value === statusFilter)?.label ??
              statusFilter
            }`,
            onRemove: () => handleTabChange("all"),
          },
        ]
      : [];
  return (
    <Tabs
      value={activeQuickTab}
      onValueChange={(next) => {
        if (next) handleTabChange(next);
      }}
      className="payment-apps-contents"
    >
      <ListPage
        operational
        title="Subcontractor Payment Applications"
        description="Automated cumulative progress tracking, retention calculations, and invoice conversions."
        filters={
          <>
            <ListHeader
              icon={<FileSpreadsheet />}
              objectLabel="Payment applications"
              title="All payment applications"
              primaryAction={newButton}
              resultCount={
                query.isPending || query.isError
                  ? undefined
                  : `${filteredData.length} ${filteredData.length === 1 ? "application" : "applications"}`
              }
            />
            <TabsList variant="status" label="Payment application status">
              {quickStatusTabs.map((tab) => (
                <TabsTrigger key={tab} value={tab}>
                  {allStatusOptions.find((opt) => opt.value === tab)?.label ?? tab}
                </TabsTrigger>
              ))}
            </TabsList>
          </>
        }
      >
        <DataTable
          operational={{ userId: context.userId, orgId: context.orgId, tableId: "payment-applications.list" }}
          label="payment applications"
          itemLabel={["payment application", "payment applications"]}
          mode="client"
          state={tableState}
          onStateChange={handleTableStateChange}
          data={filteredData}
          columns={columns}
          getRowId={(r) => String(r.id)}
          filters={
            <FilterField label="Status">
              <Select
                value={statusFilter}
                onChange={(event) => handleTabChange(event.target.value)}
              >
                {allStatusOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </FilterField>
          }
          filterChips={statusChips}
          loading={query.isPending}
          error={query.isError ? safeMessage(query.error) : undefined}
          onRetry={() => void query.refetch()}
          isFiltered={statusFilter !== "all" || Boolean(tableState.globalFilter)}
          onClearAllFilters={handleResetFilters}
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
