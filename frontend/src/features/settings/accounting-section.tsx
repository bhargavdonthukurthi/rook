import { useState } from "react";
import { Download, FileCode, FileSpreadsheet } from "lucide-react";
import {
  Button,
  InlineAlert,
  Input,
} from "../../design-system";
import { SettingsSection } from "../../layouts";
import { useWorkspace } from "../../app/workspace-context";
import { useCsvExport } from "../../api/exports";
import { canManage } from "../../auth/permissions";
import { localCalendarDate } from "../../domain/dates";
import { orgTaxJurisdiction } from "./schemas";

export function AccountingSection() {
  const { organization, role, modules = [] } = useWorkspace();
  const jurisdiction = orgTaxJurisdiction(organization);
  const isUae = jurisdiction === "uae";
  const isIndia = jurisdiction === "india";
  const manage = canManage(role);
  const exporting = useCsvExport();

  const hasPosExport =
    modules.includes("sales") && modules.includes("customer_accounts");
  const hasInvoices = modules.includes("invoices");
  const hasPayments = modules.includes("payments");
  const hasSuppliers = modules.includes("suppliers");

  const b2bCards = [
    ...(hasInvoices
      ? [
          {
            title: "Xero Invoices CSV",
            desc: isUae
              ? "Invoices only; credit notes are excluded. Review UAE tax mappings and reconcile complex invoices."
              : "Invoices only; credit notes are excluded. Review tax mappings and reconcile complex invoices.",
            route: "exports/accounting/xero",
            name: "xero-invoices",
            ext: "csv" as const,
          },
          {
            title: "QuickBooks Online CSV",
            desc: "Invoices only; credit notes are excluded. Review tax mappings and reconcile complex invoices.",
            route: "exports/accounting/quickbooks",
            name: "quickbooks-invoices",
            ext: "csv" as const,
          },
          {
            title: isUae ? "B2B Accounting Voucher XML" : "B2B Tally Sales XML",
            desc: isUae
              ? "B2B Invoices & Credit Notes mapped for standard ERP voucher XML import."
              : "B2B Invoices & Credit Notes mapped for Tally Prime XML import.",
            route: "exports/accounting/tally",
            name: isUae ? "accounting-b2b-vouchers" : "tally-b2b",
            ext: "xml" as const,
          },
          {
            title: "Invoices Register CSV",
            desc: isUae
              ? "All issued & open B2B invoices with TRN, subtotal, VAT, retention & balance due."
              : isIndia
                ? "All issued & open B2B invoices with GSTIN, subtotal, CGST/SGST/IGST, retention & balance due."
                : "All issued & open B2B invoices with Tax ID, subtotal, tax, retention & balance due.",
            route: "invoices/export",
            name: "invoices",
            ext: "csv" as const,
          },
          {
            title: "Credit Notes CSV",
            desc: isUae
              ? "Issued credit notes and UAE VAT adjustments for the period."
              : isIndia
                ? "Issued credit notes and GST tax adjustments for the period."
                : "Issued credit notes and tax adjustments for the period.",
            route: "credit-notes/export",
            name: "credit-notes",
            ext: "csv" as const,
          },
        ]
      : []),
    ...(hasPayments
      ? [
          {
            title: "Invoice Payments CSV",
            desc: "Invoice payments, multi-invoice allocations, and payment groups.",
            route: "payments/export",
            name: "invoice-payments",
            ext: "csv" as const,
          },
        ]
      : []),
    ...(hasSuppliers
      ? [
          {
            title: "Supplier Purchases CSV",
            desc: isUae
              ? "Supplier bills and recoverable Input VAT for UAE VAT 201 preparation."
              : isIndia
                ? "Supplier bills and GST Input Tax Credit (ITC) breakdown for GSTR-2B reconciliation."
                : "Supplier bills and recoverable input tax for the selected period.",
            route: "purchases/export",
            name: "purchases",
            ext: "csv" as const,
          },
        ]
      : []),
  ];

  const now = new Date();
  const firstOfMonth = localCalendarDate(new Date(now.getFullYear(), now.getMonth(), 1));
  const todayStr = localCalendarDate(now);

  const [dateFrom, setDateFrom] = useState<string>(firstOfMonth);
  const [dateTo, setDateTo] = useState<string>(todayStr);

  const queryParams = {
    date_from: dateFrom || undefined,
    date_to: dateTo || undefined,
  };

  return (
    <div className="settings-section-stack">
      <SettingsSection
        settingId="accounting-exports"
        title={
          isUae
            ? "Accounting & UAE VAT exports"
            : "Accounting & Tally Prime integration"
        }
        description={
          isUae
            ? "Export sales vouchers and daybook reports formatted for UAE Federal Tax Authority (FTA) VAT 201 filing and auditors."
            : "Export sales vouchers and daybook reports formatted specifically for Chartered Accountants, auditors, and direct Tally Prime import."
        }
      >
        {!manage && (
          <InlineAlert tone="info">
            Only organization owners and administrators can export accounting files.
          </InlineAlert>
        )}

        <div className="settings-field-group">
          <h3 className="settings-group-title">Export Date Range</h3>
          <div className="settings-field-grid">
            <div className="flex flex-col gap-1">
              <label htmlFor="acc-from" className="text-sm font-medium">
                From Date
              </label>
              <Input
                id="acc-from"
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
              />
            </div>
            <div className="flex-1 flex flex-col gap-1">
              <label htmlFor="acc-to" className="text-sm font-medium">
                To Date
              </label>
              <Input
                id="acc-to"
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
              />
            </div>
          </div>
        </div>

        {hasPosExport && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-4">
            <div className="p-4 border bg-card flex flex-col justify-between gap-4">
              <div className="flex flex-col gap-2">
                <div className="flex items-center gap-2 text-primary font-semibold">
                  <FileCode className="h-5 w-5 text-brand" aria-hidden="true" />
                  <span>
                    {isUae
                      ? "Accounting Voucher XML"
                      : "Tally Prime XML (Vouchers)"}
                  </span>
                </div>
                <p className="text-sm text-muted">
                  {isUae
                    ? "Import-ready XML file containing standard Sales Vouchers. Maps Customer ledger, Sales Account, Output VAT (5% / 0%), and Round-Off."
                    : "Import-ready XML file containing standard Sales Vouchers. Automatically maps Customer ledger, Sales Account, Output CGST, SGST, IGST, and Round-Off."}
                </p>
                <div className="text-xs text-muted bg-surface-muted/40 p-2.5">
                  {isUae ? (
                    <>
                      <strong>Ledger Import:</strong> Standard XML sales voucher format for UAE accounting software and ERP reconciliation.
                    </>
                  ) : (
                    <>
                      <strong>How to import in Tally:</strong> Open Tally Prime &rarr; Press <code>Alt + O</code> (Import) &rarr; Transactions &rarr; Select this file.
                    </>
                  )}
                </div>
              </div>
              <Button
                variant="secondary"
                pending={exporting.pending}
                disabled={!manage}
                onClick={() =>
                  void exporting.start({
                    route: "sales/export/tally",
                    name: isUae ? "accounting-vouchers" : "tally-sales",
                    extension: "xml",
                    query: queryParams,
                  })
                }
              >
                <Download aria-hidden="true" />
                {isUae ? "Download Voucher XML" : "Download Tally XML"}
              </Button>
            </div>

            <div className="p-4 border bg-card flex flex-col justify-between gap-4">
              <div className="flex flex-col gap-2">
                <div className="flex items-center gap-2 text-primary font-semibold">
                  <FileSpreadsheet className="h-5 w-5 text-brand" aria-hidden="true" />
                  <span>
                    {isUae
                      ? "Comprehensive Daybook & VAT Excel"
                      : "Comprehensive Daybook & GST Excel"}
                  </span>
                </div>
                <p className="text-sm text-muted">
                  {isUae
                    ? "Full sales register with itemized Output VAT, Customer TRN numbers, Outlet locations, and Salesperson tags for UAE VAT 201 preparation."
                    : "Full sales register with itemized CGST, SGST, IGST, Customer GSTIN numbers, Outlet locations, and Salesperson tags for monthly GSTR-1 preparation."}
                </p>
                <div className="text-xs text-muted bg-surface-muted/40 p-2.5">
                  <strong>For your Auditor / Tax Agent:</strong> Excel-friendly CSV with all {isUae ? "VAT" : "tax"} columns and customer ledger balances.
                </div>
              </div>
              <Button
                variant="secondary"
                pending={exporting.pending}
                disabled={!manage}
                onClick={() =>
                  void exporting.start({
                    route: "sales/export/daybook",
                    name: "daybook",
                    extension: "csv",
                    query: queryParams,
                  })
                }
              >
                <Download aria-hidden="true" />
                Download Daybook CSV
              </Button>
            </div>
          </div>
        )}
      </SettingsSection>

      {b2bCards.length > 0 && (
        <SettingsSection
          settingId="accounting-b2b"
          title="B2B Accounting Software & Ledger CSVs"
          description={
            isUae
              ? "Download invoices, credit notes, payments, purchases, and Xero, QuickBooks, or ERP XML imports for the selected period."
              : "Download invoices, credit notes, payments, purchases, and Xero/QuickBooks/Tally imports for the selected period."
          }
        >
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {b2bCards.map((card) => (
              <div key={card.route} className="p-4 border bg-card flex flex-col justify-between gap-3">
                <div className="space-y-1">
                  <p className="font-semibold text-sm text-foreground">{card.title}</p>
                  <p className="text-xs text-muted">{card.desc}</p>
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  pending={exporting.pending}
                  disabled={!manage}
                  onClick={() =>
                    void exporting.start({
                      route: card.route,
                      name: card.name,
                      extension: card.ext,
                      query: queryParams,
                    })
                  }
                >
                  <Download aria-hidden="true" />
                  Download {card.ext.toUpperCase()}
                </Button>
              </div>
            ))}
          </div>
        </SettingsSection>
      )}
    </div>
  );
}
