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
import { DateText, MoneyText } from "../../design-system";
import { downloadPortalDocumentPdf } from "./portal-pdf";
import {
  extractDocumentMetadata,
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
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200/60 px-2.5 py-0.5 text-xs font-medium">
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
        Paid
      </span>
    );
  }
  if (status === "overdue") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-red-50 text-red-700 border border-red-200/60 px-2.5 py-0.5 text-xs font-medium">
        <span className="h-1.5 w-1.5 rounded-full bg-red-500" aria-hidden="true" />
        Overdue
      </span>
    );
  }
  if (status === "void") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 text-slate-600 border border-slate-200/80 px-2.5 py-0.5 text-xs font-medium">
        Void
      </span>
    );
  }
  if (status === "partially_paid" || status === "partial") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200/60 px-2.5 py-0.5 text-xs font-medium">
        <span className="h-1.5 w-1.5 rounded-full bg-amber-500" aria-hidden="true" />
        Partially Paid
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200/60 px-2.5 py-0.5 text-xs font-medium">
      <span className="h-1.5 w-1.5 rounded-full bg-amber-500" aria-hidden="true" />
      Payment Due
    </span>
  );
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
      <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
        <Landmark className="h-4 w-4 text-slate-500" aria-hidden="true" />
        <span>Bank transfer &amp; wire instructions</span>
      </div>
      <div className="divide-y divide-slate-100 border-t border-slate-100">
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
                  <p className="text-slate-500">{row.label}</p>
                )}
                <p className="font-mono font-medium text-slate-900 break-all mt-0.5">
                  {row.value || row.label}
                </p>
              </div>
              {canCopy && (
                <button
                  type="button"
                  aria-label={
                    copied
                      ? `Copied ${row.label || "bank value"}`
                      : `Copy ${row.label || "bank value"}`
                  }
                  onClick={() => void copyValue(copyTarget, idx)}
                  className="portal-no-print inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-600 hover:bg-slate-50 transition-colors shrink-0"
                >
                  {copied ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
                      <span className="text-emerald-700">Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                      <span>Copy</span>
                    </>
                  )}
                </button>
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
  const orgBank = strVal(organization, "bank_details");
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
  const shippingMinor = numVal(doc, "shipping_charges_minor");
  const adjustmentMinor = numVal(doc, "adjustment_minor");
  const roundOffMinor = numVal(doc, "round_off_minor");
  const retentionMinor = numVal(doc, "retention_amount_minor");
  const effectivePaidMinor =
    paidMinor ?? payments.reduce((sum, p) => sum + (p.amount_minor || 0), 0);

  const paymentTerms = strVal(doc, "payment_terms");
  const notes = strVal(doc, "notes");
  const bankDetailsRaw = strVal(doc, "bank_details") || (docKind === "invoice" ? orgBank : "");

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
    docKind === "credit_note"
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
      if (previewTab && !previewTab.closed) previewTab.close();
      await downloadPortalDocumentPdf({
        doc,
        organization,
        clientTaxId: clientTaxId ?? undefined,
        paidMinor: effectivePaidMinor,
      });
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
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              {objectLabel}
            </p>
            <h2 className="text-2xl font-semibold tracking-tight text-slate-900 portal-tabular">
              {reference}
            </h2>
            <div className="pt-0.5">
              <InvoiceStatusPill status={docStatus} isPaidInFull={isPaidInFull} />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-2 border-t border-slate-100 text-xs text-slate-600">
            {issueDate && (
              <span className="inline-flex items-center gap-1.5">
                <Calendar className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                <span>
                  Issued:{" "}
                  <strong className="font-medium text-slate-800">
                    <DateText value={issueDate} />
                  </strong>
                </span>
              </span>
            )}
            {dueDate && (
              <span className="inline-flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                <span>
                  Due:{" "}
                  <strong className="font-medium text-slate-800">
                    <DateText value={dueDate} />
                  </strong>
                </span>
              </span>
            )}
            {meta.project && (
              <span className="inline-flex items-center gap-1.5">
                <FolderKanban className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                <span>
                  Project:{" "}
                  <strong className="font-medium text-slate-800">{meta.project}</strong>
                </span>
              </span>
            )}
          </div>
        </section>

        {/* Parties Summary */}
        <section className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="portal-fintech-card p-4 space-y-1">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              From
            </p>
            <p className="text-sm font-semibold text-slate-900">{orgName}</p>
            {orgTaxId && (
              <p className="text-xs text-slate-500 portal-tabular">TRN: {orgTaxId}</p>
            )}
          </div>
          <div className="portal-fintech-card p-4 space-y-1">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Bill to
            </p>
            <p className="text-sm font-semibold text-slate-900">{clientName}</p>
            {clientEmail && (
              <p className="text-xs text-slate-500 break-all">{clientEmail}</p>
            )}
            {clientTaxId && (
              <p className="text-xs text-slate-500 portal-tabular">TRN: {clientTaxId}</p>
            )}
            {clientAddress && (
              <p className="text-xs text-slate-500 whitespace-pre-line">{clientAddress}</p>
            )}
          </div>
        </section>

        {/* Line Items & Single Totals Block */}
        <section className="portal-fintech-card overflow-hidden">
          {!parsedLines.isCustomTable && parsedLines.standardLines.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-sm border-collapse">
                <thead className="bg-slate-50/80">
                  <tr className="border-b border-slate-100 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    <th className="bg-transparent py-3 pl-5 pr-3 text-left font-semibold text-slate-500">
                      Description
                    </th>
                    {showQty && (
                      <th className="bg-transparent py-3 px-3 text-right font-semibold text-slate-500 whitespace-nowrap">
                        Qty
                      </th>
                    )}
                    {showRate && (
                      <th className="bg-transparent py-3 px-3 text-right font-semibold text-slate-500 whitespace-nowrap">
                        Unit Rate
                      </th>
                    )}
                    {showAmount && (
                      <th className="bg-transparent py-3 pl-3 pr-5 text-right font-semibold text-slate-500 whitespace-nowrap">
                        Amount
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {parsedLines.standardLines.map((line) => (
                    <tr key={line.id}>
                      <td className="py-3.5 pl-5 pr-3 text-slate-800 font-medium whitespace-pre-line align-top">
                        {line.description}
                      </td>
                      {showQty && (
                        <td className="py-3.5 px-3 text-right text-slate-600 portal-tabular align-top whitespace-nowrap">
                          {line.type === "descriptionOnly" ? "—" : String(line.quantity)}
                        </td>
                      )}
                      {showRate && (
                        <td className="py-3.5 px-3 text-right text-slate-600 portal-tabular align-top whitespace-nowrap">
                          {line.type === "descriptionOnly" ? (
                            "—"
                          ) : (
                            <MoneyText minor={line.unitPriceMinor} currency={currency} />
                          )}
                        </td>
                      )}
                      {showAmount && (
                        <td className="py-3.5 pl-3 pr-5 text-right text-slate-900 font-medium portal-tabular align-top whitespace-nowrap">
                          {line.type === "descriptionOnly" ? (
                            "—"
                          ) : (
                            <MoneyText minor={line.amountMinor} currency={currency} />
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {parsedLines.isCustomTable && parsedLines.customTables.length > 0 && (
            <div className="p-5 space-y-4">
              {parsedLines.customTables.map((table) => (
                <div key={table.id} className="overflow-x-auto">
                  {table.label && (
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-2">
                      {table.label}
                    </p>
                  )}
                  <table className="w-full text-sm border-collapse">
                    {!table.hideHeaders && table.headers.length > 0 && (
                      <thead className="bg-slate-50/80">
                        <tr className="border-b border-slate-100 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                          {table.headers.map((h, i) => (
                            <th
                              key={i}
                              className="bg-transparent py-2 pr-3 text-left font-semibold text-slate-500"
                            >
                              {h}
                            </th>
                          ))}
                        </tr>
                      </thead>
                    )}
                    <tbody className="divide-y divide-slate-100">
                      {table.rows.map((row) => (
                        <tr key={row.id}>
                          {row.cells.map((cell, ci) => (
                            <td
                              key={ci}
                              className="py-2.5 pr-3 text-slate-800 portal-tabular"
                            >
                              {cell || "—"}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))}
            </div>
          )}

          {/* Single Totals Block */}
          <div className="border-t border-slate-100 bg-slate-50/40 px-5 py-4 flex justify-end">
            <div className="w-full max-w-xs space-y-2 text-sm portal-tabular">
              <div className="flex justify-between gap-4 text-slate-600">
                <span>Subtotal</span>
                <span className="text-slate-900">
                  <MoneyText minor={subtotalMinor} currency={currency} />
                </span>
              </div>
              {discountMinor > 0 && (
                <div className="flex justify-between gap-4 text-slate-600">
                  <span>Discount</span>
                  <span className="text-slate-900">
                    <MoneyText minor={-discountMinor} currency={currency} />
                  </span>
                </div>
              )}
              {taxSlabs.length > 0
                ? taxSlabs.map((slab) => (
                    <div
                      key={`${slab.label}-${slab.rate}`}
                      className="flex justify-between gap-4 text-slate-600"
                    >
                      <span>{slab.label}</span>
                      <span className="text-slate-900">
                        <MoneyText minor={slab.amountMinor} currency={currency} />
                      </span>
                    </div>
                  ))
                : taxMinor > 0 && (
                    <div className="flex justify-between gap-4 text-slate-600">
                      <span>
                        {orgTaxId ? "VAT" : "Tax"} ({numVal(doc, "tax_percent")}%)
                      </span>
                      <span className="text-slate-900">
                        <MoneyText minor={taxMinor} currency={currency} />
                      </span>
                    </div>
                  )}
              {shippingMinor !== 0 && (
                <div className="flex justify-between gap-4 text-slate-600">
                  <span>Shipping</span>
                  <span className="text-slate-900">
                    <MoneyText minor={shippingMinor} currency={currency} />
                  </span>
                </div>
              )}
              {adjustmentMinor !== 0 && (
                <div className="flex justify-between gap-4 text-slate-600">
                  <span>Adjustment</span>
                  <span className="text-slate-900">
                    <MoneyText minor={adjustmentMinor} currency={currency} />
                  </span>
                </div>
              )}
              {roundOffMinor !== 0 && (
                <div className="flex justify-between gap-4 text-slate-600">
                  <span>Round off</span>
                  <span className="text-slate-900">
                    <MoneyText minor={roundOffMinor} currency={currency} />
                  </span>
                </div>
              )}
              <div className="flex justify-between gap-4 border-t border-slate-200 pt-2 text-sm font-medium text-slate-900">
                <span>Total</span>
                <MoneyText minor={totalMinor} currency={currency} />
              </div>
              {retentionMinor > 0 && (
                <div className="flex justify-between gap-4 text-slate-500">
                  <span>Retention withheld ({numVal(doc, "retention_percent")}%)</span>
                  <span>
                    <MoneyText minor={-retentionMinor} currency={currency} />
                  </span>
                </div>
              )}
              {(creditedMinor ?? 0) > 0 && (
                <div className="flex justify-between gap-4 text-slate-500">
                  <span>Credits applied</span>
                  <span>
                    <MoneyText minor={-(creditedMinor ?? 0)} currency={currency} />
                  </span>
                </div>
              )}
              {effectivePaidMinor > 0 && (
                <div className="flex justify-between gap-4 text-slate-500">
                  <span>Payments received</span>
                  <span>
                    <MoneyText minor={-effectivePaidMinor} currency={currency} />
                  </span>
                </div>
              )}
              <div className="flex justify-between gap-4 border-t border-slate-200 pt-2.5 text-base font-semibold text-slate-900">
                <span>Balance due</span>
                <MoneyText minor={balanceMinor} currency={currency} />
              </div>
            </div>
          </div>
        </section>

        {/* Paid in full confirmation */}
        {isPaidInFull && (
          <section className="portal-fintech-card p-4 flex items-center gap-2.5 border-emerald-200/70 bg-emerald-50/30 text-sm text-emerald-800">
            <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0" aria-hidden="true" />
            <span className="font-medium">This invoice has been settled in full.</span>
          </section>
        )}

        {/* Payments recorded */}
        {payments.length > 0 && (
          <section className="portal-fintech-card p-5 space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Payments recorded
            </h3>
            <div className="divide-y divide-slate-100 border-t border-slate-100">
              {payments.map((p, idx) => (
                <div
                  key={String(p.id ?? `${p.payment_date}-${p.amount_minor}-${idx}`)}
                  className="flex items-center justify-between gap-3 py-2.5 text-xs"
                >
                  <div className="min-w-0">
                    <p className="font-medium text-slate-900">
                      {p.method || "Payment"}
                    </p>
                    <p className="text-slate-500">
                      {p.payment_date ? <DateText value={p.payment_date} /> : "—"}
                      {p.notes ? ` • ${p.notes}` : ""}
                    </p>
                  </div>
                  <span className="font-medium text-slate-900 portal-tabular shrink-0">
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
            <button
              type="button"
              onClick={() => setTermsOpen((prev) => !prev)}
              aria-expanded={termsOpen}
              className="w-full px-5 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-slate-50/70 transition-colors"
            >
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-900">Terms &amp; Notes</p>
                {!termsOpen && termsPreview && (
                  <p className="text-xs text-slate-500 truncate mt-0.5">{termsPreview}</p>
                )}
              </div>
              <ChevronDown
                className={`h-4 w-4 text-slate-400 shrink-0 transition-transform ${
                  termsOpen ? "rotate-180" : ""
                }`}
                aria-hidden="true"
              />
            </button>
            {termsOpen && (
              <div className="px-5 pb-4 pt-1 border-t border-slate-100 space-y-3 text-sm">
                {paymentTerms && (
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1">
                      Payment Terms
                    </p>
                    <p className="text-slate-700 whitespace-pre-line">{paymentTerms}</p>
                  </div>
                )}
                {notes && (
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1">
                      Notes
                    </p>
                    <p className="text-slate-700 whitespace-pre-line">{notes}</p>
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
              <button
                type="button"
                disabled={pdfPending}
                onClick={() => handlePdfAction("view")}
                className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 py-2.5 px-4 text-sm font-medium transition-colors disabled:opacity-60"
              >
                <ExternalLink className="h-4 w-4 text-slate-500" aria-hidden="true" />
                <span>View PDF</span>
              </button>
              <button
                type="button"
                disabled={pdfPending}
                onClick={() => handlePdfAction("download")}
                className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 py-2.5 px-4 text-sm font-medium transition-colors disabled:opacity-60"
              >
                <Download className="h-4 w-4 text-slate-500" aria-hidden="true" />
                <span>Download PDF</span>
              </button>
            </div>
            {pdfError && <p className="text-xs text-red-600 px-1">{pdfError}</p>}
          </div>
        )}

        {/* Bank transfer card */}
        {bankDetailsRaw && <FintechBankCard bankDetailsRaw={bankDetailsRaw} />}

        {/* Footer reference when not showing sticky bar */}
        {!canPayOnline && (
          <div className="text-center text-xs text-slate-400 pt-2">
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
        <div className="portal-no-print fixed bottom-0 inset-x-0 bg-white/95 backdrop-blur border-t border-slate-200/80 px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] z-30">
          <div className="max-w-2xl mx-auto space-y-2">
            <button
              type="button"
              disabled={payBusy}
              onClick={() => void onStartPay()}
              className="w-full inline-flex items-center justify-center gap-2 bg-slate-900 hover:bg-slate-800 text-white font-medium rounded-xl py-3 px-4 text-sm transition-colors disabled:opacity-60"
            >
              <CreditCard className="h-4 w-4" aria-hidden="true" />
              <span>
                {payBusy ? "Opening checkout..." : "Pay Online"}
              </span>
            </button>
            <p className="flex items-center justify-center gap-1.5 text-[11px] text-slate-400">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Secured card checkout by Stripe • Reference: {reference}</span>
            </p>
          </div>
        </div>
      )}
    </>
  );
}
