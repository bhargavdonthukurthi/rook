import { linePricingNotes } from "../../domain/document";
import { useMemo, useState } from "react";
import {
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  Copy,
  CreditCard,
  Download,
  ExternalLink,
  FolderKanban,
  Landmark,
  ShieldCheck,
} from "lucide-react";
import type {
  PortalPaymentRow,
  PortalPermissions,
} from "../../api/communications";
import { safeMessage } from "../../api/errors";
import { Badge, Button, DateText, MoneyText } from "../../design-system";
import {
  extractDocumentMetadata,
  portalPostTaxAdjustments,
  extractTaxSlabs,
  isBankCopyable,
  normalizePortalBankRows,
  numVal,
  parsePortalLineTables,
  strVal,
} from "./portal-helpers";

function InvoiceStatusPill({
  status,
  isPaidInFull,
}: {
  status: string;
  isPaidInFull: boolean;
}) {
  if (isPaidInFull || status === "paid") {
    return <Badge tone="success">Paid</Badge>;
  }
  if (status === "overdue") {
    return <Badge tone="danger">Overdue</Badge>;
  }
  if (status === "void") {
    return <Badge tone="neutral">Void</Badge>;
  }
  if (status === "partially_paid" || status === "partial") {
    return <Badge tone="warning">Partially Paid</Badge>;
  }
  return <Badge tone="warning">Payment Due</Badge>;
}

function FintechBankCard({ bankDetailsRaw }: { bankDetailsRaw: string }) {
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);
  const rows = normalizePortalBankRows(bankDetailsRaw);
  if (rows.length === 0) return null;

  const copyValue = async (val: string, idx: number) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(val);
      }
      setCopiedIndex(idx);
      window.setTimeout(() => {
        setCopiedIndex((cur) => (cur === idx ? null : cur));
      }, 2000);
    } catch {
      // Clipboard may be unavailable inside restricted iframes.
    }
  };

  return (
    <section className="portal-fintech-card p-5 space-y-3">
      <div className="flex items-center gap-2 portal-kicker">
        <Landmark className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
        <span>Bank transfer &amp; wire instructions</span>
      </div>
      <div className="divide-y divide-border border-t border-border">
        {rows.map((row, idx) => {
          const copyTarget = row.value;
          const canCopy = copyTarget.length > 0 && isBankCopyable(row.label, copyTarget);
          const copied = copiedIndex === idx;
          return (
            <div
              key={`${row.label}-${idx}`}
              className="flex items-center justify-between gap-3 py-2.5 text-xs"
            >
              <div className="min-w-0">
                {row.label && (
                  <p className="text-muted-foreground">{row.label}</p>
                )}
                <p className="font-mono font-medium text-foreground break-all mt-0.5">
                  {row.value || row.label}
                </p>
              </div>
              {canCopy && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  aria-label={
                    copied
                      ? `Copied ${row.label || "bank value"}`
                      : `Copy ${row.label || "bank value"}`
                  }
                  onClick={() => void copyValue(copyTarget, idx)}
                  className="portal-no-print shrink-0"
                >
                  {copied ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-success" aria-hidden="true" />
                      <span className="text-success">Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                      <span>Copy</span>
                    </>
                  )}
                </Button>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function PortalInvoiceView({
  doc,
  organization,
  clientTaxId,
  paidMinor,
  creditedMinor,
  payments,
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
  payBusy,
  onStartPay,
}: {
  doc: Record<string, unknown>;
  organization: Record<string, unknown>;
  clientTaxId?: string | null;
  paidMinor?: number;
  creditedMinor?: number;
  payments: PortalPaymentRow[];
  allowPayment: boolean;
  portalPermissions?: PortalPermissions;
  onDownloadServerPdf?: () => Promise<Blob>;
  stripeEnabled: boolean;
  expiresAt?: string | null;
  payBusy: boolean;
  onStartPay: () => Promise<void>;
}) {
  const [pdfPending, setPdfPending] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [termsOpen, setTermsOpen] = useState(false);

  const orgName = strVal(organization, "name", "Organization");
  const orgTaxId = strVal(organization, "tax_id");
  const defaultCurrency = strVal(organization, "currency", "AED");

  const docKind = strVal(doc, "kind", "invoice");
  const docStatus = strVal(doc, "status", "draft");
  const reference = strVal(doc, "reference", "Invoice");
  const issueDate = strVal(doc, "issue_date");
  const dueDate = strVal(doc, "due_date");
  const currency = strVal(doc, "currency", defaultCurrency) || defaultCurrency;

  const clientName = strVal(doc, "recipient", "Client");
  const clientEmail = strVal(doc, "client_email");
  const clientAddress = strVal(doc, "client_address");

  const totalMinor = numVal(doc, "total_minor");
  const balanceMinor = numVal(doc, "balance_due_minor");
  const subtotalMinor = numVal(doc, "subtotal_minor");
  const discountMinor = numVal(doc, "discount_amount_minor");
  const taxMinor = numVal(doc, "tax_amount_minor");
  const postTaxAdjustments = portalPostTaxAdjustments(doc);
  const shippingMinor = numVal(doc, "shipping_charges_minor");
  const adjustmentMinor = numVal(doc, "adjustment_minor");
  const roundOffMinor = numVal(doc, "round_off_minor");
  const retentionMinor = numVal(doc, "retention_amount_minor");
  const effectivePaidMinor =
    paidMinor ?? payments.reduce((sum, p) => sum + (p.amount_minor || 0), 0);

  const paymentTerms = strVal(doc, "payment_terms");
  const notes = strVal(doc, "notes");
  const bankDetailsRaw = strVal(doc, "bank_details");

  const meta = useMemo(() => extractDocumentMetadata(doc), [doc]);
  const parsedLines = useMemo(
    () => parsePortalLineTables(doc, currency),
    [doc, currency],
  );
  const taxSlabs = useMemo(() => extractTaxSlabs(doc), [doc]);

  const canPayOnline =
    docKind === "invoice" &&
    allowPayment &&
    stripeEnabled &&
    balanceMinor > 0 &&
    docStatus !== "void" &&
    docStatus !== "draft";
  const isPaidInFull =
    docKind === "invoice" && (docStatus === "paid" || balanceMinor <= 0);

  const objectLabel =
    numVal(doc, "is_debit_note") === 1
      ? "Debit Note"
      : docKind === "credit_note"
      ? "Tax Credit Note"
      : orgTaxId
        ? "Tax Invoice"
        : "Invoice";

  const termsPreview = useMemo(() => {
    const raw = paymentTerms || notes;
    if (!raw) return "";
    const firstLine = (raw.split(/\r?\n/)[0] ?? "").trim();
    const prefix = paymentTerms ? "Payment terms: " : "";
    const combined = `${prefix}${firstLine}`;
    return combined.length > 56 ? `${combined.slice(0, 56)}…` : combined;
  }, [paymentTerms, notes]);

  const showQty = !meta.hiddenColumns.has("quantity") && !meta.hiddenColumns.has("qty");
  const showRate =
    !meta.hiddenColumns.has("unit_price") &&
    !meta.hiddenColumns.has("rate") &&
    !meta.hiddenColumns.has("unitPrice");
  const showAmount = !meta.hiddenColumns.has("amount");

  const handlePdfAction = (mode: "view" | "download") => {
    setPdfError(null);
    setPdfPending(true);
    const previewTab = mode === "view" ? window.open("", "_blank") : null;
    const run = async () => {
      if (onDownloadServerPdf) {
        const blob = await onDownloadServerPdf();
        const url = URL.createObjectURL(blob);
        if (mode === "view") {
          if (previewTab && !previewTab.closed) {
            previewTab.opener = null;
            previewTab.location.href = url;
          } else {
            const a = document.createElement("a");
            a.href = url;
            a.target = "_blank";
            a.rel = "noopener noreferrer";
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
          }
          window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
        } else {
          const a = document.createElement("a");
          a.href = url;
          a.download = `${reference}.pdf`;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        }
        return;
      }
      throw new Error("The issued PDF is currently unavailable. Please contact the sender.");
    };
    void run()
      .catch((err) => {
        if (previewTab && !previewTab.closed) previewTab.close();
        setPdfError(safeMessage(err));
      })
      .finally(() => setPdfPending(false));
  };

  return (
    <>
      <div className="space-y-4">
        {/* Hero Card */}
        <section className="portal-fintech-card p-5 space-y-3.5">
          <div className="space-y-1.5">
            <p className="portal-kicker">{objectLabel}</p>
            <h2 className="text-2xl font-semibold tracking-tight text-foreground portal-tabular">
              {reference}
            </h2>
            <div className="pt-0.5">
              <InvoiceStatusPill status={docStatus} isPaidInFull={isPaidInFull} />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-2 border-t border-border text-xs text-muted-foreground">
            {issueDate && (
              <span className="inline-flex items-center gap-1.5">
                <Calendar className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                <span>
                  Issued:{" "}
                  <strong className="font-medium text-foreground">
                    <DateText value={issueDate} />
                  </strong>
                </span>
              </span>
            )}
            {dueDate && (
              <span className="inline-flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                <span>
                  Due:{" "}
                  <strong className="font-medium text-foreground">
                    <DateText value={dueDate} />
                  </strong>
                </span>
              </span>
            )}
            {meta.project && (
              <span className="inline-flex items-center gap-1.5">
                <FolderKanban className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                <span>
                  Project:{" "}
                  <strong className="font-medium text-foreground">{meta.project}</strong>
                </span>
              </span>
            )}
          </div>
        </section>

        {/* Parties Summary */}
        <section className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="portal-fintech-card p-4 space-y-1">
            <p className="portal-kicker">From</p>
            <p className="text-sm font-semibold text-foreground">{orgName}</p>
            {orgTaxId && (
              <p className="text-xs text-muted-foreground portal-tabular">TRN: {orgTaxId}</p>
            )}
          </div>
          <div className="portal-fintech-card p-4 space-y-1">
            <p className="portal-kicker">Bill to</p>
            <p className="text-sm font-semibold text-foreground">{clientName}</p>
            {clientEmail && (
              <p className="text-xs text-muted-foreground break-all">{clientEmail}</p>
            )}
            {clientTaxId && (
              <p className="text-xs text-muted-foreground portal-tabular">TRN: {clientTaxId}</p>
            )}
            {clientAddress && (
              <p className="text-xs text-muted-foreground whitespace-pre-line">{clientAddress}</p>
            )}
          </div>
        </section>

        {/* Line Items & Single Totals Block */}
        <section className="portal-fintech-card overflow-hidden">
          {!parsedLines.isCustomTable && parsedLines.standardLines.length > 0 && (
            <div className="overflow-x-auto">
              <div className="portal-lines-grid" role="table" aria-label="Line items">
                <div
                  className="portal-lines-head grid gap-3 px-5 py-3"
                  role="row"
                  style={{
                    gridTemplateColumns: `minmax(0, 1fr)${showQty ? " 4.5rem" : ""}${showRate ? " 6.5rem" : ""}${showAmount ? " 6.5rem" : ""}`,
                  }}
                >
                  <span role="columnheader">Description</span>
                  {showQty && <span role="columnheader" className="text-right whitespace-nowrap">Qty</span>}
                  {showRate && <span role="columnheader" className="text-right whitespace-nowrap">Unit Rate</span>}
                  {showAmount && <span role="columnheader" className="text-right whitespace-nowrap">Amount</span>}
                </div>
                {parsedLines.standardLines.map((line) => (
                  <div
                    key={line.id}
                    className="portal-lines-row grid gap-3 px-5 py-3.5 items-start"
                    role="row"
                    style={{
                      gridTemplateColumns: `minmax(0, 1fr)${showQty ? " 4.5rem" : ""}${showRate ? " 6.5rem" : ""}${showAmount ? " 6.5rem" : ""}`,
                    }}
                  >
                    <span role="cell" className="text-foreground font-medium whitespace-pre-line">
                      {line.description}
                      {linePricingNotes(line).map((note) => <span key={note} className="block text-xs font-normal text-muted-foreground">{note}</span>)}
                    </span>
                    {showQty && (
                      <span role="cell" className="text-right text-muted-foreground portal-tabular whitespace-nowrap">
                        {line.type === "descriptionOnly" ? "—" : String(line.quantity)}
                      </span>
                    )}
                    {showRate && (
                      <span role="cell" className="text-right text-muted-foreground portal-tabular whitespace-nowrap">
                        {line.type === "descriptionOnly" ? (
                          "—"
                        ) : (
                          <MoneyText minor={line.unitPriceMinor} currency={currency} />
                        )}
                      </span>
                    )}
                    {showAmount && (
                      <span role="cell" className="text-right text-foreground font-medium portal-tabular whitespace-nowrap">
                        {line.type === "descriptionOnly" ? (
                          "—"
                        ) : (
                          <MoneyText minor={line.amountMinor} currency={currency} />
                        )}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {parsedLines.isCustomTable && parsedLines.customTables.length > 0 && (
            <div className="p-5 space-y-4">
              {parsedLines.customTables.map((table) => (
                <div key={table.id} className="overflow-x-auto">
                  {table.label && (
                    <p className="portal-kicker mb-2">{table.label}</p>
                  )}
                  <div className="portal-lines-grid" role="table" aria-label={table.label || "Line items"}>
                    {!table.hideHeaders && table.headers.length > 0 && (
                      <div
                        className="portal-lines-head grid gap-3 py-2"
                        role="row"
                        style={{ gridTemplateColumns: `repeat(${table.headers.length}, minmax(0, 1fr))` }}
                      >
                        {table.headers.map((h, i) => (
                          <span key={i} role="columnheader" className="text-left">
                            {h}
                          </span>
                        ))}
                      </div>
                    )}
                    {table.rows.map((row) => (
                      <div
                        key={row.id}
                        className="portal-lines-row grid gap-3 py-2.5"
                        role="row"
                        style={{ gridTemplateColumns: `repeat(${Math.max(row.cells.length, 1)}, minmax(0, 1fr))` }}
                      >
                        {row.cells.map((cell, ci) => (
                          <span key={ci} role="cell" className="text-foreground portal-tabular">
                            {cell || "—"}
                          </span>
                        ))}
                      </div>
                    ))}
                  </div>
                  {table.subtotalMinor !== null && (
                    <div className="flex items-baseline justify-end gap-1.5 pt-2 text-xs text-muted-foreground portal-tabular">
                      <span>Table subtotal:</span>
                      <span className="font-mono text-sm font-semibold text-foreground">
                        <MoneyText minor={table.subtotalMinor} currency={currency} />
                      </span>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Single Totals Block */}
          <div className="border-t border-border bg-surface-muted px-5 py-4 flex justify-end">
            <div className="w-full max-w-xs space-y-2 text-sm portal-tabular">
              <div className="flex justify-between gap-4 text-muted-foreground">
                <span>Subtotal</span>
                <span className="text-foreground">
                  <MoneyText minor={subtotalMinor} currency={currency} />
                </span>
              </div>
              {discountMinor !== 0 && (
                <div className="flex justify-between gap-4 text-muted-foreground">
                  <span>Discount</span>
                  <span className="text-foreground">
                    <MoneyText minor={-discountMinor} currency={currency} />
                  </span>
                </div>
              )}
              {taxSlabs.length > 0
                ? taxSlabs.map((slab) => (
                    <div
                      key={`${slab.label}-${slab.rate}`}
                      className="flex justify-between gap-4 text-muted-foreground"
                    >
                      <span>{slab.label}</span>
                      <span className="text-foreground">
                        <MoneyText minor={slab.amountMinor} currency={currency} />
                      </span>
                    </div>
                  ))
                : taxMinor !== 0 && (
                    <div className="flex justify-between gap-4 text-muted-foreground">
                      <span>
                        {orgTaxId ? "VAT" : "Tax"} ({numVal(doc, "tax_percent")}%)
                      </span>
                      <span className="text-foreground">
                        <MoneyText minor={taxMinor} currency={currency} />
                      </span>
                    </div>
                  )}
              {postTaxAdjustments.invalid && <p role="alert" className="text-muted-foreground">Some adjustment details are unavailable. Contact the sender for a copy of the document.</p>}
              {postTaxAdjustments.rows.map((entry, index) => (
                <div key={index} className="flex justify-between gap-4 text-muted-foreground">
                  <span>{entry.label}</span><MoneyText minor={entry.amountMinor} currency={currency} />
                </div>
              ))}
              {shippingMinor !== 0 && (
                <div className="flex justify-between gap-4 text-muted-foreground">
                  <span>Shipping</span>
                  <span className="text-foreground">
                    <MoneyText minor={shippingMinor} currency={currency} />
                  </span>
                </div>
              )}
              {adjustmentMinor !== 0 && (
                <div className="flex justify-between gap-4 text-muted-foreground">
                  <span>Adjustment</span>
                  <span className="text-foreground">
                    <MoneyText minor={adjustmentMinor} currency={currency} />
                  </span>
                </div>
              )}
              {roundOffMinor !== 0 && (
                <div className="flex justify-between gap-4 text-muted-foreground">
                  <span>Round off</span>
                  <span className="text-foreground">
                    <MoneyText minor={roundOffMinor} currency={currency} />
                  </span>
                </div>
              )}
              <div className="flex justify-between gap-4 border-t border-border pt-2 text-sm font-medium text-foreground">
                <span>Total</span>
                <MoneyText minor={totalMinor} currency={currency} />
              </div>
              {retentionMinor !== 0 && (
                <div className="flex justify-between gap-4 text-muted-foreground">
                  <span>Retention withheld ({numVal(doc, "retention_percent")}%)</span>
                  <span>
                    <MoneyText minor={-retentionMinor} currency={currency} />
                  </span>
                </div>
              )}
              {(creditedMinor ?? 0) > 0 && (
                <div className="flex justify-between gap-4 text-muted-foreground">
                  <span>Credits applied</span>
                  <span>
                    <MoneyText minor={-(creditedMinor ?? 0)} currency={currency} />
                  </span>
                </div>
              )}
              {effectivePaidMinor > 0 && (
                <div className="flex justify-between gap-4 text-muted-foreground">
                  <span>Payments and customer credits applied</span>
                  <span>
                    <MoneyText minor={-effectivePaidMinor} currency={currency} />
                  </span>
                </div>
              )}
              <div className="flex justify-between gap-4 border-t border-border pt-2.5 text-base font-semibold text-foreground">
                <span>Balance due</span>
                <MoneyText minor={balanceMinor} currency={currency} />
              </div>
            </div>
          </div>
        </section>

        {/* Paid in full confirmation */}
        {isPaidInFull && (
          <section className="portal-fintech-card portal-settled-card p-4 flex items-center gap-2.5 text-sm">
            <CheckCircle2 className="h-5 w-5 text-success shrink-0" aria-hidden="true" />
            <span className="font-medium">This invoice has been settled in full.</span>
          </section>
        )}

        {/* Payments recorded */}
        {payments.length > 0 && (
          <section className="portal-fintech-card p-5 space-y-3">
            <h3 className="portal-kicker">Payments recorded</h3>
            <div className="divide-y divide-border border-t border-border">
              {payments.map((p, idx) => (
                <div
                  key={String(p.id ?? `${p.payment_date}-${p.amount_minor}-${idx}`)}
                  className="flex items-center justify-between gap-3 py-2.5 text-xs"
                >
                  <div className="min-w-0">
                    <p className="font-medium text-foreground">
                      {p.method || "Payment"}
                    </p>
                    <p className="text-muted-foreground">
                      {p.payment_date ? <DateText value={p.payment_date} /> : "—"}
                      {p.notes ? ` • ${p.notes}` : ""}
                    </p>
                  </div>
                  <span className="font-medium text-foreground portal-tabular shrink-0">
                    <MoneyText
                      minor={p.amount_minor}
                      currency={p.currency || currency}
                    />
                  </span>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Terms & Notes */}
        {(paymentTerms || notes) && (
          <section className="portal-fintech-card overflow-hidden">
            <Button
              type="button"
              variant="ghost"
              onClick={() => setTermsOpen((prev) => !prev)}
              aria-expanded={termsOpen}
              className="w-full h-auto px-5 py-3.5 justify-between text-left"
            >
              <div className="min-w-0">
                <p className="text-sm font-semibold text-foreground">Terms &amp; Notes</p>
                {!termsOpen && termsPreview && (
                  <p className="text-xs text-muted-foreground truncate mt-0.5">{termsPreview}</p>
                )}
              </div>
              <ChevronDown
                className={`h-4 w-4 text-muted-foreground shrink-0 transition-transform ${
                  termsOpen ? "rotate-180" : ""
                }`}
                aria-hidden="true"
              />
            </Button>
            {termsOpen && (
              <div className="px-5 pb-4 pt-1 border-t border-border space-y-3 text-sm">
                {paymentTerms && (
                  <div>
                    <p className="portal-kicker mb-1">Payment Terms</p>
                    <p className="text-foreground whitespace-pre-line">{paymentTerms}</p>
                  </div>
                )}
                {notes && (
                  <div>
                    <p className="portal-kicker mb-1">Notes</p>
                    <p className="text-foreground whitespace-pre-line">{notes}</p>
                  </div>
                )}
              </div>
            )}
          </section>
        )}

        {/* PDF Actions */}
        {portalPermissions.can_download_pdf && (
          <div className="portal-no-print space-y-1.5">
            <div className="flex gap-2.5">
              <Button
                type="button"
                variant="secondary"
                disabled={pdfPending || !onDownloadServerPdf}
                onClick={() => handlePdfAction("view")}
                className="flex-1"
              >
                <ExternalLink className="h-4 w-4" aria-hidden="true" />
                <span>View PDF</span>
              </Button>
              <Button
                type="button"
                variant="secondary"
                disabled={pdfPending || !onDownloadServerPdf}
                onClick={() => handlePdfAction("download")}
                className="flex-1"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                <span>Download PDF</span>
              </Button>
            </div>
            {!onDownloadServerPdf && <p className="text-xs text-muted-foreground px-1">The issued PDF is unavailable. Please contact the sender.</p>}
            {pdfError && <p className="text-xs text-danger px-1">{pdfError}</p>}
          </div>
        )}

        {/* Bank transfer card */}
        {bankDetailsRaw && <FintechBankCard bankDetailsRaw={bankDetailsRaw} />}

        {/* Footer reference when not showing sticky bar */}
        {!canPayOnline && (
          <div className="text-center text-xs text-muted-foreground pt-2">
            Reference: {reference}
            {expiresAt && (
              <>
                {" • Link expires "}
                <DateText value={expiresAt} />
              </>
            )}
          </div>
        )}
      </div>

      {/* Sticky Bottom Pay Bar */}
      {canPayOnline && (
        <div className="portal-no-print portal-sticky-bar">
          <div className="max-w-2xl mx-auto space-y-2">
            <Button
              type="button"
              disabled={payBusy}
              onClick={() => void onStartPay()}
              className="w-full"
            >
              <CreditCard className="h-4 w-4" aria-hidden="true" />
              <span>{payBusy ? "Opening checkout..." : "Pay Online"}</span>
            </Button>
            <p className="flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Secured card checkout by Stripe • Reference: {reference}</span>
            </p>
          </div>
        </div>
      )}
    </>
  );
}
