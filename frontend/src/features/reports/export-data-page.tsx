import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Download } from "lucide-react";
import { ListPage } from "../../layouts";
import {
  Button,
  DetailPanel,
  EmptyState,
  FormField,
  InlineAlert,
  Input,
  Select,
} from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { can, canManage } from "../../auth/permissions";
import { useCsvExport, type ExportSpec } from "../../api/exports";
import { usePriceLists } from "../../api/price-lists";
import { payrollApi } from "../../api/payroll";
import { orgTaxJurisdiction } from "../../domain/sales-tax";

type DatasetId =
  | "clients"
  | "projects"
  | "suppliers"
  | "purchases"
  | "employees"
  | "timesheets"
  | "payroll"
  | "quotes"
  | "invoices"
  | "credit_notes"
  | "invoice_payments"
  | "customer_payments"
  | "customer_accounts"
  | "sales"
  | "stock"
  | "goods_ledger"
  | "items"
  | "price_list";

type FormatOption = {
  id: string;
  label: string;
  description: string;
  extension?: "csv" | "xml";
};

type DatasetDef = {
  id: DatasetId;
  label: string;
  moduleId: string;
  adminOnly?: boolean;
  supportsDates?: boolean;
  supportsStatus?: boolean;
  supportsMethod?: boolean;
  requiresRun?: boolean;
  requiresPriceList?: boolean;
  scopeNote: string;
  formats: readonly FormatOption[];
};

export default function ExportDataPage() {
  const { store } = useAuth();
  const { context, organization, role, modules } = useWorkspace();
  const exporting = useCsvExport();

  const isUae = orgTaxJurisdiction(organization) === "uae";
  const allowExport = can(role, "export");

  const allDatasets: DatasetDef[] = [
    {
      id: "clients",
      label: "Clients",
      moduleId: "clients",
      scopeNote: "Exports all client records in this workspace (no date filter supported by this endpoint).",
      formats: [{ id: "csv", label: "Clients directory (CSV)", description: "All client profiles" }],
    },
    {
      id: "projects",
      label: "Projects",
      moduleId: "projects",
      scopeNote: "Exports all project records in this workspace (no date filter supported by this endpoint).",
      formats: [{ id: "csv", label: "Projects directory (CSV)", description: "All project records" }],
    },
    {
      id: "suppliers",
      label: "Suppliers",
      moduleId: "suppliers",
      scopeNote: "Exports all supplier records in this workspace (no date filter supported by this endpoint).",
      formats: [{ id: "csv", label: "Supplier directory (CSV)", description: "All suppliers" }],
    },
    {
      id: "purchases",
      label: "Purchases & AP ledger",
      moduleId: "suppliers",
      scopeNote: "Exports all purchase and AP ledger entries in this workspace (no date filter supported by this endpoint).",
      formats: [{ id: "csv", label: "Purchases & AP ledger (CSV)", description: "All purchase records" }],
    },
    {
      id: "employees",
      label: "Employees",
      moduleId: "employees",
      scopeNote: "Exports all employee records visible to your role (no date filter supported by this endpoint).",
      formats: [{ id: "csv", label: "Employees directory (CSV)", description: "Role-scoped employee records" }],
    },
    {
      id: "timesheets",
      label: "Timesheets",
      moduleId: "timesheets",
      supportsDates: true,
      supportsStatus: true,
      scopeNote: "Leave dates blank to export all dates. Direct labor cost is included for owners and admins only.",
      formats: [{ id: "csv", label: "Timesheets (CSV)", description: "Work logs & hours" }],
    },
    {
      id: "payroll",
      label: "Payroll run (CSV / UAE WPS)",
      moduleId: "payroll",
      adminOnly: true,
      requiresRun: true,
      scopeNote: "Select a single pay run. Restricted to owners and admins.",
      formats: [
        { id: "csv", label: "Payroll run (CSV)", description: "All payslips in the selected run" },
        { id: "wps", label: "UAE WPS bank file (CSV)", description: "Bank disbursement file for the selected run" },
      ],
    },
    {
      id: "quotes",
      label: "Quotes",
      moduleId: "quotes",
      supportsDates: true,
      supportsStatus: true,
      scopeNote: "Leave dates blank to export all quotes across all dates.",
      formats: [{ id: "csv", label: "Quotes (CSV)", description: "Standard quotation list" }],
    },
    {
      id: "invoices",
      label: "Invoices",
      moduleId: "invoices",
      supportsDates: true,
      supportsStatus: true,
      scopeNote: "Leave dates blank to export all invoices across all dates. Accounting formats accept date range only.",
      formats: [
        { id: "standard", label: "Invoices (CSV)", description: "Standard invoice export" },
        { id: "xero", label: "Xero Invoices CSV", description: "Invoices only; credit notes excluded and complex invoices require reconciliation" },
        { id: "quickbooks", label: "QuickBooks Online CSV", description: "Invoices only; credit notes excluded and complex invoices require reconciliation" },
        { id: "tally", label: "Accounting Voucher XML", description: "Tally Prime / B2B XML vouchers", extension: "xml" },
      ],
    },
    {
      id: "credit_notes",
      label: "Credit notes",
      moduleId: "invoices",
      supportsDates: true,
      supportsStatus: true,
      scopeNote: "Leave dates blank to export all credit notes across all dates.",
      formats: [{ id: "csv", label: "Credit notes (CSV)", description: "Standard credit note list" }],
    },
    {
      id: "invoice_payments",
      label: "Invoice payments",
      moduleId: "payments",
      scopeNote: "Exports all invoice payment records in this workspace (no date filter supported by this endpoint).",
      formats: [{ id: "csv", label: "Invoice payments (CSV)", description: "All recorded invoice payments" }],
    },
    {
      id: "customer_payments",
      label: "Customer account payments",
      moduleId: "customer_accounts",
      supportsMethod: true,
      scopeNote: "Exports customer-account payment entries. Leave method blank for all payment methods.",
      formats: [{ id: "csv", label: "Customer payments (CSV)", description: "All customer account payments" }],
    },
    {
      id: "customer_accounts",
      label: "Customer accounts",
      moduleId: "customer_accounts",
      scopeNote: "Exports all customer account balances in this workspace (no date filter supported by this endpoint).",
      formats: [{ id: "csv", label: "Customer accounts (CSV)", description: "Balances & credit profiles" }],
    },
    {
      id: "sales",
      label: "Sales register",
      moduleId: "sales",
      supportsDates: true,
      supportsStatus: true,
      scopeNote: "Leave dates blank to export all sales across all dates.",
      formats: [
        { id: "standard", label: "Sales register (CSV)", description: "Standard sales ledger with items & totals" },
        {
          id: "daybook",
          label: isUae ? "Daybook & VAT report (CSV)" : "Daybook & GST report (CSV)",
          description: isUae
            ? "Includes VAT breakdown, outlet & salesperson"
            : "Includes GST splits, outlet & salesperson",
        },
        {
          id: "tally",
          label: isUae ? "Accounting Voucher XML" : "Tally Prime XML",
          description: "Direct sales voucher XML for accounting import",
          extension: "xml",
        },
      ],
    },
    {
      id: "stock",
      label: "Inventory / Stock",
      moduleId: "inventory",
      scopeNote: "Exports all tracked stock items and current quantities (no date filter supported by this endpoint).",
      formats: [{ id: "csv", label: "Stock levels (CSV)", description: "All tracked items" }],
    },
    {
      id: "goods_ledger",
      label: "Goods held ledger",
      moduleId: "goods_ledger",
      scopeNote: "Exports all goods-held ledger records across all dates.",
      formats: [{ id: "csv", label: "Goods held (CSV)", description: "All holdings" }],
    },
    {
      id: "items",
      label: "Price book items",
      moduleId: "price_book",
      scopeNote: "Exports all catalog items in this workspace (no date filter supported by this endpoint).",
      formats: [{ id: "csv", label: "Items catalog (CSV)", description: "All catalog items" }],
    },
    {
      id: "price_list",
      label: "Price list overrides",
      moduleId: "price_book",
      requiresPriceList: true,
      scopeNote: "Select a single price list to export its item prices.",
      formats: [{ id: "csv", label: "Price list (CSV)", description: "Selected price list entries" }],
    },
  ];

  const available = allDatasets.filter(
    (d) =>
      allowExport &&
      modules.includes(d.moduleId) &&
      (d.id !== "invoice_payments" || modules.includes("invoices")) &&
      (!d.adminOnly || canManage(role)),
  );

  const [datasetId, setDatasetId] = useState<DatasetId | "">(
    () => available[0]?.id ?? "",
  );
  const activeDataset =
    available.find((d) => d.id === datasetId) ?? available[0];

  const [formatId, setFormatId] = useState("");
  const activeFormat =
    activeDataset?.formats.find((f) => f.id === formatId) ??
    activeDataset?.formats[0];

  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [status, setStatus] = useState("");
  const [method, setMethod] = useState("");
  const [runId, setRunId] = useState("");
  const [priceListId, setPriceListId] = useState("");

  // Narrow selectors are fetched ONLY when the user picks a record-scoped dataset.
  const payrollRuns = useQuery({
    queryKey: queryKey(context, "payroll", "export-selector"),
    queryFn: ({ signal }) => payrollApi.list(store.api, context, signal),
    enabled: Boolean(activeDataset?.requiresRun && canManage(role)),
    retry: false,
  });
  const priceLists = usePriceLists(
    {},
    Boolean(activeDataset?.requiresPriceList),
  );

  if (!allowExport || available.length === 0) {
    return (
      <ListPage
        title="Export data"
        breadcrumbs={
          <Link to={`/org/${context.orgId}/reports`}>Reports</Link>
        }
        description="Download bulk CSV or accounting exports for your enabled modules."
      >
        <EmptyState
          title="No bulk exports available"
          description="Your role or enabled modules do not include bulk data exports."
        />
      </ListPage>
    );
  }

  function buildSpec(): ExportSpec | null {
    if (!activeDataset || !activeFormat) return null;
    const from = dateFrom.trim() || undefined;
    const to = dateTo.trim() || undefined;
    const st = status.trim() || undefined;
    const m = method.trim() || undefined;

    switch (activeDataset.id) {
      case "clients":
        return { route: "clients/export", name: "clients" };
      case "projects":
        return { route: "projects/export", name: "projects" };
      case "suppliers":
        return { route: "suppliers/export", name: "suppliers" };
      case "purchases":
        return { route: "purchases/export", name: "purchases" };
      case "employees":
        return { route: "employees/export", name: "employees" };
      case "timesheets":
        return {
          route: "timesheets/export",
          name: "timesheets",
          query: { start_date: from, end_date: to, status: st },
        };
      case "payroll": {
        const id = Number(runId);
        if (!id) return null;
        return {
          route: `payroll-runs/${id}/export`,
          name: activeFormat.id === "wps" ? `wps-run-${id}` : `payroll-run-${id}`,
          query: { format: activeFormat.id },
        };
      }
      case "quotes":
        return {
          route: "quotes/export",
          name: "quotes",
          query: { date_from: from, date_to: to, status: st },
        };
      case "invoices":
        if (activeFormat.id === "xero") {
          return {
            route: "exports/accounting/xero",
            name: "xero-invoices",
            query: { date_from: from, date_to: to },
          };
        }
        if (activeFormat.id === "quickbooks") {
          return {
            route: "exports/accounting/quickbooks",
            name: "quickbooks-invoices",
            query: { date_from: from, date_to: to },
          };
        }
        if (activeFormat.id === "tally") {
          return {
            route: "exports/accounting/tally",
            name: "accounting-b2b-vouchers",
            extension: "xml",
            query: { date_from: from, date_to: to },
          };
        }
        return {
          route: "invoices/export",
          name: "invoices",
          query: { date_from: from, date_to: to, status: st },
        };
      case "credit_notes":
        return {
          route: "credit-notes/export",
          name: "credit-notes",
          query: { date_from: from, date_to: to, status: st },
        };
      case "invoice_payments":
        return { route: "payments/export", name: "invoice-payments" };
      case "customer_payments":
        return {
          route: "customer-accounts/payments/export",
          name: "payments-received",
          query: { method: m },
        };
      case "customer_accounts":
        return { route: "customer-accounts/export", name: "customers" };
      case "sales":
        if (activeFormat.id === "daybook") {
          return {
            route: "sales/export/daybook",
            name: "daybook",
            query: { date_from: from, date_to: to, status: st },
          };
        }
        if (activeFormat.id === "tally") {
          return {
            route: "sales/export/tally",
            name: "tally-sales",
            extension: "xml",
            query: { date_from: from, date_to: to, status: st },
          };
        }
        return {
          route: "sales/export",
          name: "sales",
          query: { date_from: from, date_to: to, status: st },
        };
      case "stock":
        return { route: "stock/export", name: "stock" };
      case "goods_ledger":
        return { route: "goods-ledger/export", name: "goods-held" };
      case "items":
        return { route: "items/export", name: "items" };
      case "price_list": {
        const id = Number(priceListId);
        if (!id) return null;
        return {
          route: `price-lists/${id}/export`,
          name: `price-list-${id}`,
        };
      }
    }
  }

  const spec = buildSpec();

  const isAccountingInvoiceFormat =
    activeDataset?.id === "invoices" && activeFormat?.id !== "standard";

  return (
    <ListPage
      title="Export data"
      breadcrumbs={
        <Link to={`/org/${context.orgId}/reports`}>Reports</Link>
      }
      description="Download bulk datasets and accounting files with an explicit scope."
    >
      <DetailPanel title="Choose dataset and scope">
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <FormField label="Dataset">
              <Select
                value={activeDataset?.id ?? ""}
                onChange={(e) => {
                  setDatasetId(e.target.value as DatasetId);
                  setFormatId("");
                  setStatus("");
                  setMethod("");
                  setRunId("");
                  setPriceListId("");
                }}
              >
                {available.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.label}
                  </option>
                ))}
              </Select>
            </FormField>

            {activeDataset && activeDataset.formats.length > 1 && (
              <FormField label="Format">
                <Select
                  value={activeFormat?.id ?? ""}
                  onChange={(e) => setFormatId(e.target.value)}
                >
                  {activeDataset.formats.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.label}
                    </option>
                  ))}
                </Select>
              </FormField>
            )}

            {activeDataset?.requiresRun && (
              <FormField label="Payroll run">
                <Select
                  value={runId}
                  onChange={(e) => setRunId(e.target.value)}
                  disabled={payrollRuns.isPending}
                >
                  <option value="">
                    {payrollRuns.isPending
                      ? "Loading payroll runs..."
                      : "Select a payroll run"}
                  </option>
                  {(payrollRuns.data ?? []).map((r) => (
                    <option key={r.id} value={String(r.id)}>
                      {r.run_number || `Run #${r.id}`} ({r.period_start} to{" "}
                      {r.period_end})
                    </option>
                  ))}
                </Select>
              </FormField>
            )}

            {activeDataset?.requiresPriceList && (
              <FormField label="Price list">
                <Select
                  value={priceListId}
                  onChange={(e) => setPriceListId(e.target.value)}
                  disabled={priceLists.isPending}
                >
                  <option value="">
                    {priceLists.isPending
                      ? "Loading price lists..."
                      : "Select a price list"}
                  </option>
                  {(priceLists.data?.data ?? []).map((list) => (
                    <option key={list.id} value={String(list.id)}>
                      {list.name}
                    </option>
                  ))}
                </Select>
              </FormField>
            )}

            {activeDataset?.supportsDates && (
              <>
                <FormField label="Date from (optional)">
                  <Input
                    type="date"
                    value={dateFrom}
                    onChange={(e) => setDateFrom(e.target.value)}
                  />
                </FormField>
                <FormField label="Date to (optional)">
                  <Input
                    type="date"
                    value={dateTo}
                    onChange={(e) => setDateTo(e.target.value)}
                  />
                </FormField>
              </>
            )}

            {activeDataset?.supportsStatus && !isAccountingInvoiceFormat && (
              <FormField label="Status (optional)">
                <Input
                  value={status}
                  onChange={(e) => setStatus(e.target.value)}
                  placeholder="All statuses"
                />
              </FormField>
            )}

            {activeDataset?.supportsMethod && (
              <FormField label="Payment method (optional)">
                <Input
                  value={method}
                  onChange={(e) => setMethod(e.target.value)}
                  placeholder="All methods"
                />
              </FormField>
            )}
          </div>

          {activeDataset && (
            <InlineAlert tone="info">{activeDataset.scopeNote}</InlineAlert>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              pending={exporting.pending}
              disabled={!spec}
              onClick={() => {
                if (spec) void exporting.start(spec);
              }}
            >
              <Download aria-hidden="true" />
              Download export
            </Button>
            {activeFormat && (
              <span className="text-xs text-muted-foreground">
                {activeFormat.description}
              </span>
            )}
          </div>
        </div>
      </DetailPanel>
    </ListPage>
  );
}
