import {
  formatQuoteRevision,
  formatQuoteRevisionLong,
  quoteRevisionFilenameSuffix,
} from "../../domain/quote-revision";
import { useMemo, useState, type FormEvent } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import {
  CheckCircle2,
  CreditCard,
  Download,
  MessageSquare,
  Printer,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import {
  Badge,
  Button,
  CurrencyAmount,
  DataTable,
  DateText,
  DetailGrid,
  DetailPanel,
  FormField,
  Input,
  MoneyText,
  StatusBadge,
  Textarea,
  tableAmountColumn,
  tableTextColumn,
  tableTokenColumn,
} from "../../design-system";
import type {
  PortalPaymentRow,
  PortalPermissions,
  QuoteResponseRow,
} from "../../api/communications";
import { safeMessage } from "../../api/errors";
import { PortalBankCard } from "./portal-bank-card";
import { downloadPortalDocumentPdf } from "./portal-pdf";
import {
  extractDocumentMetadata,
  extractTaxSlabs,
  formatDueUrgency,
  formatVatCategory,
  mapDocumentStatusForBadge,
  numVal,
  parsePortalLineTables,
  strVal,
  type PortalCustomTable,
  type PortalCustomTableRow,
  type PortalLine,
} from "./portal-helpers";

function CustomBoqTable({ table }: { table: PortalCustomTable }) {
  const columns = useMemo<ColumnDef<PortalCustomTableRow>[]>(() => {
    const colCount = Math.max(
      table.headers.length,
      ...table.rows.map((r) => r.cells.length),
      1,
    );
    return Array.from({ length: colCount }, (_, colIdx) =>
      tableTextColumn<PortalCustomTableRow>({
        id: `col-${colIdx}`,
        header: table.hideHeaders ? "" : (table.headers[colIdx] || `Column ${colIdx + 1}`),
        enableSorting: false,
        cell: ({ row }) => (
          <span className={colIdx === 0 ? "font-medium text-foreground" : "text-foreground"}>
            {row.original.cells[colIdx] ?? "—"}
          </span>
        ),
      }),
    );
  }, [table]);

  return (
    <div className="space-y-2">
      {table.label && (
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {table.label}
        </p>
      )}
      <DataTable
        mode="client"
        variant="embedded"
        label={table.label || "Schedule table"}
        data={table.rows}
        columns={columns}
        getRowId={(r) => r.id}
      />
    </div>
  );
}

export function PortalDocumentView({
  doc,
  organization,
  clientTaxId,
  paidMinor,
  creditedMinor,
  payments,
  quoteResponses,
  allowPayment,
  portalPermissions = {
    can_accept: true,
    can_decline: true,
    can_request_changes: true,
    can_download_pdf: true,
  },
  onDownloadServerPdf,
  stripeEnabled,
  expiresAt,
  responderName,
  setResponderName,
  responderEmail,
  setResponderEmail,
  reason,
  setReason,
  submitting,
  payBusy,
  onRespond,
  onStartPay,
}: {
  doc: Record<string, unknown>;
  organization: Record<string, unknown>;
  clientTaxId?: string | null;
  paidMinor?: number;
  creditedMinor?: number;
  payments: PortalPaymentRow[];
  quoteResponses: QuoteResponseRow[];
  allowPayment: boolean;
  portalPermissions?: PortalPermissions;
  onDownloadServerPdf?: () => Promise<Blob>;
  stripeEnabled: boolean;
  expiresAt?: string | null;
  responderName: string;
  setResponderName: (v: string) => void;
  responderEmail: string;
  setResponderEmail: (v: string) => void;
  reason: string;
  setReason: (v: string) => void;
  submitting: boolean;
  payBusy: boolean;
  onRespond: (decision: "accepted" | "rejected" | "changes_requested") => Promise<void>;
  onStartPay: () => Promise<void>;
}) {
  const [pdfPending, setPdfPending] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const orgName = strVal(organization, "name", "Organization");
  const orgTaxId = strVal(organization, "tax_id");
  const orgAddress = strVal(organization, "address");
  const orgBank = strVal(organization, "bank_details");
  const defaultCurrency = strVal(organization, "currency", "AED");

  const docKind = strVal(doc, "kind", "invoice");
  const docStatus = strVal(doc, "status", "draft");
  const reference = strVal(doc, "reference", "Document");
  const issueDate = strVal(doc, "issue_date");
  const dueDate = strVal(doc, "due_date");
  const quoteExpiresAt = strVal(doc, "quote_expires_at");
  const validUntilDate = docKind === "quote" ? quoteExpiresAt || dueDate : dueDate;
  const currency = strVal(doc, "currency", defaultCurrency) || defaultCurrency;
  const ratesOnly =
    docKind === "quote" &&
    doc.meta_json &&
    typeof doc.meta_json === "object" &&
    !Array.isArray(doc.meta_json) &&
    (doc.meta_json as Record<string, unknown>).quote_pricing_mode === "rates_only";
  const totalMinor = numVal(doc, "total_minor");
  const balanceMinor = numVal(doc, "balance_due_minor");
  const subtotalMinor = numVal(doc, "subtotal_minor");
  const discountMinor = numVal(doc, "discount_amount_minor");
  const taxMinor = numVal(doc, "tax_amount_minor");
  const shippingMinor = numVal(doc, "shipping_charges_minor");
  const adjustmentMinor = numVal(doc, "adjustment_minor");
  const roundOffMinor = numVal(doc, "round_off_minor");
  const retentionMinor = numVal(doc, "retention_amount_minor");
  const effectivePaidMinor =
    paidMinor ?? payments.reduce((sum, p) => sum + (p.amount_minor || 0), 0);

  const meta = useMemo(() => extractDocumentMetadata(doc), [doc]);
  const parsedLines = useMemo(
    () => parsePortalLineTables(doc, currency),
    [doc, currency],
  );
  const taxSlabs = useMemo(() => extractTaxSlabs(doc), [doc]);
  const urgency = useMemo(
    () => formatDueUrgency(validUntilDate, docStatus, docKind, balanceMinor),
    [validUntilDate, docStatus, docKind, balanceMinor],
  );

  const revisionNumber = numVal(doc, "revision_number") || 1;
  const canRespondQuote =
    docKind === "quote" &&
    ["open", "changes_requested"].includes(docStatus);
  const latestAcceptedReceipt = quoteResponses.find((r) => r.decision === "accepted");
  const canPayOnline =
    docKind === "invoice" &&
    allowPayment &&
    stripeEnabled &&
    balanceMinor > 0 &&
    docStatus !== "void" &&
    docStatus !== "draft";
  const isPaidInFull =
    docKind === "invoice" && (docStatus === "paid" || balanceMinor <= 0);
  const bankDetailsRaw = strVal(doc, "bank_details") || (docKind === "invoice" ? orgBank : "");

  const lineColumns = useMemo<ColumnDef<PortalLine>[]>(() => {
    const showQty = !meta.hiddenColumns.has("quantity") && !meta.hiddenColumns.has("qty");
    const showRate = !meta.hiddenColumns.has("unit_price") && !meta.hiddenColumns.has("rate") && !meta.hiddenColumns.has("unitPrice");
    const showAmount = !meta.hiddenColumns.has("amount");

    return [
      tableTextColumn<PortalLine>({
        id: "description",
        header: "Description",
        enableSorting: false,
        cell: ({ row }) => (
          <div>
            <p className="font-medium text-foreground whitespace-pre-line">
              {row.original.description}
            </p>
            {row.original.taxCategory && (
              <p className="text-xs text-muted-foreground">
                Tax: {formatVatCategory(row.original.taxCategory)}
              </p>
            )}
            {row.original.type !== "descriptionOnly" && Boolean(row.original.discountPercent) && <p className="text-xs text-muted-foreground">Discount: {row.original.discountPercent}%</p>}
          </div>
        ),
      }),
      ...(showQty
        ? [
            tableTokenColumn<PortalLine>({
              id: "qty",
              header: "Qty",
              enableSorting: false,
              cell: ({ row }) =>
                row.original.type === "descriptionOnly"
                  ? "—"
                  : String(row.original.quantity),
            }),
          ]
        : []),
      ...(showRate
        ? [
            tableAmountColumn<PortalLine>({
              id: "unit_price",
              header: "Unit Rate",
              enableSorting: false,
              cell: ({ row }) =>
                row.original.type === "descriptionOnly" ? (
                  <span>—</span>
                ) : (
                  <CurrencyAmount
                    minor={row.original.unitPriceMinor}
                    currency={currency}
                  />
                ),
            }),
          ]
        : []),
      ...(showAmount
        ? [
            tableAmountColumn<PortalLine>({
              id: "amount",
              header: "Amount",
              enableSorting: false,
              cell: ({ row }) =>
                row.original.type === "descriptionOnly" ? (
                  <span>—</span>
                ) : (
                  <CurrencyAmount
                    minor={row.original.amountMinor}
                    currency={currency}
                  />
                ),
            }),
          ]
        : []),
    ];
  }, [currency, meta.hiddenColumns]);

  const paymentColumns = useMemo<ColumnDef<PortalPaymentRow>[]>(
    () => [
      tableTokenColumn<PortalPaymentRow>({
        id: "date",
        header: "Payment Date",
        enableSorting: false,
        cell: ({ row }) =>
          row.original.payment_date ? (
            <DateText value={row.original.payment_date} />
          ) : (
            "—"
          ),
      }),
      tableTextColumn<PortalPaymentRow>({
        id: "method",
        header: "Method",
        enableSorting: false,
        cell: ({ row }) => row.original.method || "Payment",
      }),
      tableTextColumn<PortalPaymentRow>({
        id: "notes",
        header: "Reference / Notes",
        enableSorting: false,
        cell: ({ row }) => row.original.notes || "—",
      }),
      tableAmountColumn<PortalPaymentRow>({
        id: "amount",
        header: "Amount",
        enableSorting: false,
        cell: ({ row }) => (
          <CurrencyAmount
            minor={row.original.amount_minor}
            currency={row.original.currency || currency}
          />
        ),
      }),
    ],
    [currency],
  );

  const handleFormSubmit = (
    e: FormEvent,
    decision: "accepted" | "rejected" | "changes_requested",
  ) => {
    e.preventDefault();
    void onRespond(decision);
  };

  const objectLabel =
    docKind === "credit_note"
      ? "Tax Credit Note"
      : docKind === "quote"
        ? "Quotation"
        : orgTaxId
          ? "Tax Invoice"
          : "Invoice";

  return (
    <div className="portal-split-grid">
      <div className="space-y-4 min-w-0">
        <section className="portal-doc-sheet space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
            <div className="space-y-1">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {objectLabel}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-xl font-semibold text-foreground portal-tabular">
                  {reference}
                </h2>
                <StatusBadge
                  domain={docKind === "quote" ? "quote" : "invoice"}
                  variant="record"
                  value={mapDocumentStatusForBadge(docStatus)}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
              <div>
                <p className="text-muted-foreground">Issue date</p>
                <p className="font-medium text-foreground">
                  {issueDate ? <DateText value={issueDate} /> : "—"}
                </p>
              </div>
              <div>
                <p className="text-muted-foreground">
                  {docKind === "quote" ? "Valid until" : "Due date"}
                </p>
                <p className="font-medium text-foreground">
                  {validUntilDate ? <DateText value={validUntilDate} /> : "—"}
                </p>
              </div>
              {meta.project && (
                <div>
                  <p className="text-muted-foreground">Project</p>
                  <p className="font-medium text-foreground">{meta.project}</p>
                </div>
              )}
              {meta.poNumber && (
                <div>
                  <p className="text-muted-foreground">PO Reference</p>
                  <p className="font-medium text-foreground">{meta.poNumber}</p>
                </div>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="border border-border bg-surface-subtle p-4 space-y-1 text-xs">
              <p className="font-semibold uppercase tracking-wide text-muted-foreground">
                From
              </p>
              <p className="text-sm font-semibold text-foreground">{orgName}</p>
              {orgTaxId && (
                <p className="text-muted-foreground">Tax ID / TRN: {orgTaxId}</p>
              )}
              {orgAddress && (
                <p className="text-muted-foreground whitespace-pre-line">{orgAddress}</p>
              )}
            </div>

            <div className="border border-border bg-surface-subtle p-4 space-y-1 text-xs">
              <p className="font-semibold uppercase tracking-wide text-muted-foreground">
                {docKind === "quote" ? "Prepared for" : "Bill to"}
              </p>
              <p className="text-sm font-semibold text-foreground">
                {strVal(doc, "recipient", "Client")}
              </p>
              {clientTaxId && (
                <p className="text-muted-foreground">Tax ID / TRN: {clientTaxId}</p>
              )}
              {strVal(doc, "client_email") && (
                <p className="text-muted-foreground">{strVal(doc, "client_email")}</p>
              )}
              {strVal(doc, "client_address") && (
                <p className="text-muted-foreground whitespace-pre-line">
                  {strVal(doc, "client_address")}
                </p>
              )}
            </div>
          </div>

          {meta.customFields.length > 0 && (
            <DetailGrid
              items={meta.customFields.map((field) => ({
                label: field.label,
                value: field.value,
              }))}
            />
          )}

          {!parsedLines.isCustomTable && parsedLines.standardLines.length > 0 && (
            <div className="space-y-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Line items
              </p>
              <DataTable
                mode="client"
                variant="embedded"
                label="Document line items"
                data={parsedLines.standardLines}
                columns={lineColumns}
                getRowId={(r) => r.id}
              />
            </div>
          )}

          {parsedLines.isCustomTable && parsedLines.customTables.length > 0 && (
            <div className="space-y-4">
              {parsedLines.customTables.map((table) => (
                <CustomBoqTable key={table.id} table={table} />
              ))}
            </div>
          )}

          <div className="border-t border-border pt-4 flex flex-col items-end gap-1.5 text-sm portal-tabular">
            <div className="flex justify-between w-full max-w-xs gap-4">
              <span className="text-muted-foreground">Subtotal</span>
              <MoneyText minor={subtotalMinor} currency={currency} />
            </div>
            {discountMinor > 0 && (
              <div className="flex justify-between w-full max-w-xs gap-4">
                <span className="text-muted-foreground">Discount</span>
                <MoneyText minor={-discountMinor} currency={currency} />
              </div>
            )}
            {taxSlabs.length > 0
              ? taxSlabs.map((slab) => (
                  <div
                    key={`${slab.label}-${slab.rate}`}
                    className="flex justify-between w-full max-w-xs gap-4"
                  >
                    <span className="text-muted-foreground">{slab.label}</span>
                    <MoneyText minor={slab.amountMinor} currency={currency} />
                  </div>
                ))
              : taxMinor > 0 && (
                  <div className="flex justify-between w-full max-w-xs gap-4">
                    <span className="text-muted-foreground">
                      {orgTaxId ? "VAT" : "Tax"} ({numVal(doc, "tax_percent")}%)
                    </span>
                    <MoneyText minor={taxMinor} currency={currency} />
                  </div>
                )}
            {shippingMinor !== 0 && (
              <div className="flex justify-between w-full max-w-xs gap-4">
                <span className="text-muted-foreground">Shipping</span>
                <MoneyText minor={shippingMinor} currency={currency} />
              </div>
            )}
            {adjustmentMinor !== 0 && (
              <div className="flex justify-between w-full max-w-xs gap-4">
                <span className="text-muted-foreground">Adjustment</span>
                <MoneyText minor={adjustmentMinor} currency={currency} />
              </div>
            )}
            {roundOffMinor !== 0 && (
              <div className="flex justify-between w-full max-w-xs gap-4">
                <span className="text-muted-foreground">Round off</span>
                <MoneyText minor={roundOffMinor} currency={currency} />
              </div>
            )}
            <div className="flex justify-between w-full max-w-xs gap-4 font-semibold text-foreground border-t border-border pt-2">
              <span>Total</span>
              <MoneyText minor={totalMinor} currency={currency} />
            </div>
            {retentionMinor > 0 && (
              <div className="flex justify-between w-full max-w-xs gap-4">
                <span className="text-muted-foreground">
                  Retention withheld ({numVal(doc, "retention_percent")}%)
                </span>
                <MoneyText minor={-retentionMinor} currency={currency} />
              </div>
            )}
            {(creditedMinor ?? 0) > 0 && (
              <div className="flex justify-between w-full max-w-xs gap-4">
                <span className="text-muted-foreground">Credits applied</span>
                <MoneyText minor={-(creditedMinor ?? 0)} currency={currency} />
              </div>
            )}
            {effectivePaidMinor > 0 && (
              <div className="flex justify-between w-full max-w-xs gap-4">
                <span className="text-muted-foreground">Payments received</span>
                <MoneyText minor={-effectivePaidMinor} currency={currency} />
              </div>
            )}
            {docKind === "invoice" && (
              <div className="flex justify-between w-full max-w-xs gap-4 font-semibold text-foreground border-t border-border pt-2">
                <span>Balance due</span>
                <MoneyText minor={balanceMinor} currency={currency} />
              </div>
            )}
          </div>
        </section>

        {payments.length > 0 && (
          <DetailPanel title="Payments recorded">
            <DataTable
              mode="client"
              variant="embedded"
              label="Payments recorded"
              data={payments}
              columns={paymentColumns}
              getRowId={(r) =>
                String(r.id ?? `${r.payment_date}-${r.amount_minor}-${r.method}-${r.notes}`)
              }
            />
          </DetailPanel>
        )}

        {(strVal(doc, "payment_terms") || strVal(doc, "notes")) && (
          <DetailPanel title="Terms & notes">
            <DetailGrid
              items={[
                ...(strVal(doc, "payment_terms")
                  ? [{ label: "Payment terms", value: strVal(doc, "payment_terms") }]
                  : []),
                ...(strVal(doc, "notes")
                  ? [{ label: "Notes", value: strVal(doc, "notes") }]
                  : []),
              ]}
            />
          </DetailPanel>
        )}

        {quoteResponses.length > 0 && (
          <DetailPanel title="Recorded responses">
            <div className="space-y-2">
              {quoteResponses.map((resp, idx) => (
                <div
                  key={`${resp.responded_at}-${idx}`}
                  className="flex flex-wrap items-center justify-between gap-2 border border-border p-3 text-sm"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge
                      tone={
                        resp.decision === "accepted"
                          ? "success"
                          : resp.decision === "changes_requested"
                            ? "warning"
                            : "danger"
                      }
                    >
                      {resp.decision === "changes_requested"
                        ? "Changes requested"
                        : resp.decision === "accepted"
                          ? "Accepted"
                          : "Declined"}
                    </Badge>
                    <Badge tone="neutral">
                      {formatQuoteRevision(resp.revision_number)} · Round {resp.approval_round}
                    </Badge>
                    <span className="font-medium">{resp.responder_name}</span>
                    {resp.receipt_number && (
                      <span className="text-xs font-mono text-muted-foreground">
                        {resp.receipt_number}
                      </span>
                    )}
                    {resp.reason && (
                      <span className="text-muted-foreground">— {resp.reason}</span>
                    )}
                  </div>
                  <DateText value={resp.responded_at} />
                </div>
              ))}
            </div>
          </DetailPanel>
        )}
      </div>

      <aside className="portal-action-rail space-y-4">
        <div className="portal-rail-card portal-no-print space-y-2">
          <div className="flex flex-wrap gap-2">
            {portalPermissions.can_download_pdf && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="flex-1"
                pending={pdfPending}
                onClick={() => {
                  setPdfError(null);
                  setPdfPending(true);
                  const run = async () => {
                    if (onDownloadServerPdf) {
                      const blob = await onDownloadServerPdf();
                      const url = URL.createObjectURL(blob);
                      window.open(url, "_blank", "noopener,noreferrer");
                      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
                      return;
                    }
                    if (docKind === "quote") {
                      throw new Error(
                        "The issued PDF for this quotation is currently unavailable. Please contact the sender.",
                      );
                    }
                    await downloadPortalDocumentPdf({
                      doc,
                      organization,
                      clientTaxId: clientTaxId ?? undefined,
                      paidMinor: effectivePaidMinor,
                    });
                  };
                  void run()
                    .catch((err) => setPdfError(safeMessage(err)))
                    .finally(() => setPdfPending(false));
                }}
              >
                View PDF
              </Button>
            )}
            {portalPermissions.can_download_pdf && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="flex-1"
                pending={pdfPending}
                onClick={() => {
                  setPdfError(null);
                  setPdfPending(true);
                  const run = async () => {
                    if (onDownloadServerPdf) {
                      const blob = await onDownloadServerPdf();
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement("a");
                      a.href = url;
                      a.download =
                        docKind === "quote"
                          ? `${reference}${quoteRevisionFilenameSuffix(revisionNumber)}.pdf`
                          : `${reference}.pdf`;
                      a.click();
                      URL.revokeObjectURL(url);
                      return;
                    }
                    if (docKind === "quote") {
                      throw new Error(
                        "The issued PDF for this quotation is currently unavailable. Please contact the sender.",
                      );
                    }
                    await downloadPortalDocumentPdf({
                      doc,
                      organization,
                      clientTaxId: clientTaxId ?? undefined,
                      paidMinor: effectivePaidMinor,
                    });
                  };
                  void run()
                    .catch((err) => setPdfError(safeMessage(err)))
                    .finally(() => setPdfPending(false));
                }}
              >
                <Download aria-hidden="true" />
                Download PDF
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => window.print()}
            >
              <Printer aria-hidden="true" />
              Print
            </Button>
          </div>
          {pdfError && <p className="text-xs text-danger">{pdfError}</p>}
          {docKind === "quote" && portalPermissions.can_download_pdf && !onDownloadServerPdf && (
            <p className="text-xs text-muted-foreground">
              The issued PDF file is not yet available for this quotation.
            </p>
          )}
        </div>

        {docKind === "invoice" && (
          <div className="portal-rail-card space-y-3">
            <div className="space-y-1">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Balance due
              </p>
              <div className="text-2xl font-semibold text-foreground portal-tabular">
                <MoneyText minor={balanceMinor} currency={currency} />
              </div>
              {urgency && !["paid", "approved", "accepted", "rejected", "declined"].includes(docStatus) && (
                <div className="pt-0.5">
                  <Badge tone={urgency.tone}>{urgency.label}</Badge>
                </div>
              )}
            </div>

            {isPaidInFull && (
              <div className="border border-border bg-surface-subtle p-3 flex items-center gap-2 text-xs text-foreground">
                <CheckCircle2 className="h-4 w-4 text-brand shrink-0" aria-hidden="true" />
                <span>This invoice has been settled in full.</span>
              </div>
            )}

            {canPayOnline && (
              <div className="portal-no-print space-y-2 pt-1">
                <Button
                  className="w-full"
                  pending={payBusy}
                  onClick={() => void onStartPay()}
                >
                  <CreditCard aria-hidden="true" />
                  Pay Online
                </Button>
                <p className="text-xs text-muted-foreground flex items-center justify-center gap-1">
                  <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Secured card checkout by Stripe</span>
                </p>
              </div>
            )}
          </div>
        )}

        {docKind === "quote" && (
          <div className="portal-rail-card space-y-3">
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {ratesOnly ? "Pricing" : "Quoted total"}
                </p>
                {revisionNumber > 1 && (
                  <Badge tone="info">
                    {formatQuoteRevisionLong(revisionNumber)}
                  </Badge>
                )}
              </div>
              <div className="text-2xl font-semibold text-foreground portal-tabular">
                {ratesOnly ? "Rates only" : <MoneyText minor={totalMinor} currency={currency} />}
              </div>
              {urgency && !["paid", "approved", "accepted", "rejected", "declined"].includes(docStatus) && (
                <div className="pt-0.5">
                  <Badge tone={urgency.tone}>{urgency.label}</Badge>
                </div>
              )}
            </div>

            {docStatus === "approved" && latestAcceptedReceipt && (
              <div className="border border-border bg-surface-subtle p-3 space-y-1 text-xs">
                <div className="flex items-center gap-1.5 font-semibold text-foreground">
                  <CheckCircle2 className="h-4 w-4 text-brand shrink-0" aria-hidden="true" />
                  <span>Acceptance confirmation</span>
                </div>
                {latestAcceptedReceipt.receipt_number && (
                  <p className="font-mono text-muted-foreground">
                    Receipt: {latestAcceptedReceipt.receipt_number}
                  </p>
                )}
                <p className="text-muted-foreground">
                  Accepted by {latestAcceptedReceipt.responder_name} (
                  {formatQuoteRevision(latestAcceptedReceipt.revision_number)}, Round{" "}
                  {latestAcceptedReceipt.approval_round})
                </p>
              </div>
            )}

            {canRespondQuote && (
              <form className="portal-no-print space-y-3 border-t border-border pt-3">
                <p className="text-xs font-semibold text-foreground">
                  Respond to this quote
                </p>
                <FormField label="Your name" required>
                  <Input
                    value={responderName}
                    onChange={(e) => setResponderName(e.target.value)}
                    placeholder="Full name"
                    disabled={submitting}
                  />
                </FormField>
                <FormField label="Email (optional)">
                  <Input
                    type="email"
                    value={responderEmail}
                    onChange={(e) => setResponderEmail(e.target.value)}
                    placeholder="you@company.com"
                    disabled={submitting}
                  />
                </FormField>
                <FormField label="Notes, change request, or PO #">
                  <Textarea
                    rows={2}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="PO number, requested revisions, or feedback..."
                    disabled={submitting}
                  />
                </FormField>
                <div className="flex flex-col gap-2">
                  {portalPermissions.can_accept && (
                    <Button
                      type="button"
                      pending={submitting}
                      onClick={(e) => handleFormSubmit(e, "accepted")}
                    >
                      <CheckCircle2 aria-hidden="true" />
                      Accept quote
                    </Button>
                  )}
                  {portalPermissions.can_request_changes && (
                    <Button
                      type="button"
                      variant="secondary"
                      pending={submitting}
                      onClick={(e) => handleFormSubmit(e, "changes_requested")}
                    >
                      <MessageSquare aria-hidden="true" />
                      Request changes
                    </Button>
                  )}
                  {portalPermissions.can_decline && (
                    <Button
                      type="button"
                      variant="secondary"
                      pending={submitting}
                      onClick={(e) => handleFormSubmit(e, "rejected")}
                    >
                      <XCircle aria-hidden="true" />
                      Decline quote
                    </Button>
                  )}
                </div>
              </form>
            )}
          </div>
        )}

        {bankDetailsRaw && <PortalBankCard bankDetailsRaw={bankDetailsRaw} />}

        <div className="text-xs text-muted-foreground px-1 space-y-1">
          <p>Reference: {reference}</p>
          {expiresAt && (
            <p>
              Link expires <DateText value={expiresAt} />
            </p>
          )}
        </div>
      </aside>
    </div>
  );
}
