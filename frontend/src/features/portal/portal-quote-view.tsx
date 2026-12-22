import { useEffect, useMemo, useRef, useState } from "react";
import {
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  Download,
  ExternalLink,
  FolderKanban,
  MessageSquare,
  X,
} from "lucide-react";
import {
  formatQuoteRevision,
  quoteRevisionFilenameSuffix,
} from "../../domain/quote-revision";
import type {
  PortalPermissions,
  QuoteResponseRow,
} from "../../api/communications";
import { safeMessage } from "../../api/errors";
import { DateText, MoneyText } from "../../design-system";
import {
  extractDocumentMetadata,
  extractTaxSlabs,
  numVal,
  parsePortalLineTables,
  strVal,
} from "./portal-helpers";

type SheetDecision = "accepted" | "changes_requested" | "rejected" | null;

function QuoteStatusPill({ status }: { status: string }) {
  if (status === "approved" || status === "accepted") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200/60 px-2.5 py-0.5 text-xs font-medium">
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
        Accepted
      </span>
    );
  }
  if (status === "rejected" || status === "declined") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-red-50 text-red-700 border border-red-200/60 px-2.5 py-0.5 text-xs font-medium">
        <span className="h-1.5 w-1.5 rounded-full bg-red-500" aria-hidden="true" />
        Declined
      </span>
    );
  }
  if (status === "changes_requested") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200/60 px-2.5 py-0.5 text-xs font-medium">
        <span className="h-1.5 w-1.5 rounded-full bg-amber-500" aria-hidden="true" />
        Changes Requested
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200/60 px-2.5 py-0.5 text-xs font-medium">
      <span className="h-1.5 w-1.5 rounded-full bg-amber-500" aria-hidden="true" />
      Awaiting Approval
    </span>
  );
}

export function PortalQuoteView({
  doc,
  organization,
  clientTaxId,
  quoteResponses,
  portalPermissions = {
    can_accept: true,
    can_decline: true,
    can_request_changes: true,
    can_download_pdf: true,
  },
  onDownloadServerPdf,
  expiresAt,
  responderName,
  setResponderName,
  responderEmail,
  setResponderEmail,
  reason,
  setReason,
  submitting,
  actionError,
  setActionError,
  onRespond,
}: {
  doc: Record<string, unknown>;
  organization: Record<string, unknown>;
  clientTaxId?: string | null;
  quoteResponses: QuoteResponseRow[];
  portalPermissions?: PortalPermissions;
  onDownloadServerPdf?: () => Promise<Blob>;
  expiresAt?: string | null;
  responderName: string;
  setResponderName: (v: string) => void;
  responderEmail: string;
  setResponderEmail: (v: string) => void;
  reason: string;
  setReason: (v: string) => void;
  submitting: boolean;
  actionError?: string | null;
  setActionError?: (v: string | null) => void;
  onRespond: (decision: "accepted" | "rejected" | "changes_requested") => Promise<boolean | void>;
}) {
  const [pdfPending, setPdfPending] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [termsOpen, setTermsOpen] = useState(false);
  const [activeSheet, setActiveSheet] = useState<SheetDecision>(null);
  const [overrideEmail, setOverrideEmail] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [reasonError, setReasonError] = useState<string | null>(null);

  const sheetRef = useRef<HTMLDivElement>(null);
  const firstInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const orgName = strVal(organization, "name", "Organization");
  const orgTaxId = strVal(organization, "tax_id");
  const defaultCurrency = strVal(organization, "currency", "AED");

  const docStatus = strVal(doc, "status", "draft");
  const reference = strVal(doc, "reference", "Quotation");
  const issueDate = strVal(doc, "issue_date");
  const dueDate = strVal(doc, "due_date");
  const quoteExpiresAt = strVal(doc, "quote_expires_at");
  const validUntilDate = quoteExpiresAt || dueDate;
  const currency = strVal(doc, "currency", defaultCurrency) || defaultCurrency;

  const clientName = strVal(doc, "recipient", "Client");
  const clientEmail = strVal(doc, "client_email");
  const clientAddress = strVal(doc, "client_address");

  const totalMinor = numVal(doc, "total_minor");
  const subtotalMinor = numVal(doc, "subtotal_minor");
  const discountMinor = numVal(doc, "discount_amount_minor");
  const taxMinor = numVal(doc, "tax_amount_minor");
  const shippingMinor = numVal(doc, "shipping_charges_minor");
  const adjustmentMinor = numVal(doc, "adjustment_minor");
  const roundOffMinor = numVal(doc, "round_off_minor");
  const retentionMinor = numVal(doc, "retention_amount_minor");
  const revisionNumber = numVal(doc, "revision_number") || 1;

  const paymentTerms = strVal(doc, "payment_terms");
  const notes = strVal(doc, "notes");

  const meta = useMemo(() => extractDocumentMetadata(doc), [doc]);
  const parsedLines = useMemo(
    () => parsePortalLineTables(doc, currency),
    [doc, currency],
  );
  const taxSlabs = useMemo(() => extractTaxSlabs(doc), [doc]);

  const canRespondQuote = ["open", "changes_requested"].includes(docStatus);
  const latestAcceptedReceipt = quoteResponses.find((r) => r.decision === "accepted");
  const isAccepted = docStatus === "approved" || docStatus === "accepted";

  const effectiveEmail = responderEmail.trim() || clientEmail;

  // Close sheet on Escape and focus first interactive control when opening.
  useEffect(() => {
    if (!activeSheet) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setActiveSheet(null);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    const timer = window.setTimeout(() => {
      if (activeSheet === "accepted") {
        firstInputRef.current?.focus();
      } else {
        textareaRef.current?.focus();
      }
    }, 30);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      window.clearTimeout(timer);
    };
  }, [activeSheet]);

  const openSheet = (decision: Exclude<SheetDecision, null>) => {
    setNameError(null);
    setReasonError(null);
    setActionError?.(null);
    if (!responderEmail && clientEmail) {
      setResponderEmail(clientEmail);
    }
    setOverrideEmail(false);
    setActiveSheet(decision);
  };

  const handleSheetSubmit = async () => {
    if (!activeSheet) return;
    let hasError = false;
    setNameError(null);
    setReasonError(null);

    if (!responderName.trim()) {
      setNameError("Please enter your name to continue.");
      hasError = true;
    }
    if (activeSheet === "changes_requested" && !reason.trim()) {
      setReasonError("Please describe the requested changes.");
      hasError = true;
    }
    if (hasError) return;

    const ok = await onRespond(activeSheet);
    if (ok !== false) {
      setActiveSheet(null);
    }
  };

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
      if (!onDownloadServerPdf) {
        throw new Error("The issued PDF file is not yet available for this quotation.");
      }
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
        a.download = `${reference}${quoteRevisionFilenameSuffix(revisionNumber)}.pdf`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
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
        {/* 2. Quotation Hero Card */}
        <section className="portal-fintech-card p-5 space-y-3.5">
          <div className="space-y-1.5">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Quotation
            </p>
            <h2 className="text-2xl font-semibold tracking-tight text-slate-900 portal-tabular">
              {reference}
            </h2>
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <QuoteStatusPill status={docStatus} />
              {revisionNumber > 1 && (
                <span className="inline-flex items-center rounded-full bg-slate-100 text-slate-700 border border-slate-200/80 px-2.5 py-0.5 text-xs font-medium">
                  Revised · {formatQuoteRevision(revisionNumber)}
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-2 border-t border-slate-100 text-xs text-slate-600">
            {issueDate && (
              <span className="inline-flex items-center gap-1.5">
                <Calendar className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                <span>
                  Issued: <strong className="font-medium text-slate-800"><DateText value={issueDate} /></strong>
                </span>
              </span>
            )}
            {validUntilDate && (
              <span className="inline-flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                <span>
                  Valid until: <strong className="font-medium text-slate-800"><DateText value={validUntilDate} /></strong>
                </span>
              </span>
            )}
            {meta.project && (
              <span className="inline-flex items-center gap-1.5">
                <FolderKanban className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                <span>
                  Project: <strong className="font-medium text-slate-800">{meta.project}</strong>
                </span>
              </span>
            )}
          </div>
        </section>

        {/* 3. Parties Summary */}
        <section className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="portal-fintech-card p-4 space-y-1">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              From
            </p>
            <p className="text-sm font-semibold text-slate-900">{orgName}</p>
            {orgTaxId && (
              <p className="text-xs text-slate-500 portal-tabular">
                TRN: {orgTaxId}
              </p>
            )}
          </div>
          <div className="portal-fintech-card p-4 space-y-1">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Prepared for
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

        {/* 4. Line Items & Single Totals Block */}
        <section className="portal-fintech-card overflow-hidden">
          {!parsedLines.isCustomTable && parsedLines.standardLines.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-sm border-collapse">
                <thead className="bg-slate-50/80">
                  <tr className="border-b border-slate-100 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    <th className="bg-transparent py-3 pl-5 pr-3 text-left font-semibold text-slate-500">Description</th>
                    {showQty && (
                      <th className="py-3 px-3 text-right font-semibold whitespace-nowrap">Qty</th>
                    )}
                    {showRate && (
                      <th className="py-3 px-3 text-right font-semibold whitespace-nowrap">Unit Rate</th>
                    )}
                    {showAmount && (
                      <th className="py-3 pl-3 pr-5 text-right font-semibold whitespace-nowrap">Amount</th>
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
                      <thead>
                        <tr className="border-b border-slate-100 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                          {table.headers.map((h, i) => (
                            <th key={i} className="py-2 pr-3 text-left font-semibold">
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
                            <td key={ci} className="py-2.5 pr-3 text-slate-800 portal-tabular">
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
              {retentionMinor > 0 && (
                <div className="flex justify-between gap-4 text-slate-500">
                  <span>Retention withheld ({numVal(doc, "retention_percent")}%)</span>
                  <span>
                    <MoneyText minor={-retentionMinor} currency={currency} />
                  </span>
                </div>
              )}
              <div className="flex justify-between gap-4 border-t border-slate-200 pt-2.5 text-base font-semibold text-slate-900">
                <span>Total</span>
                <MoneyText minor={totalMinor} currency={currency} />
              </div>
            </div>
          </div>
        </section>

        {/* 5. Terms & Notes Collapsible Accordion */}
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

        {/* 6. PDF Actions */}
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
            {!onDownloadServerPdf && !pdfError && (
              <p className="text-xs text-slate-400 px-1">
                PDF will be available once issued by the sender.
              </p>
            )}
          </div>
        )}

        {/* 7. Accepted State Confirmation Card */}
        {isAccepted && latestAcceptedReceipt && (
          <section className="portal-fintech-card p-5 space-y-3 border-emerald-200/70 bg-emerald-50/30">
            <div className="flex items-center gap-2 text-emerald-800">
              <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0" aria-hidden="true" />
              <h3 className="text-sm font-semibold">Acceptance confirmation</h3>
            </div>
            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2 text-xs">
              {latestAcceptedReceipt.receipt_number && (
                <div>
                  <dt className="text-slate-500">Receipt ID</dt>
                  <dd className="font-mono font-medium text-slate-900 mt-0.5">
                    {latestAcceptedReceipt.receipt_number}
                  </dd>
                </div>
              )}
              <div>
                <dt className="text-slate-500">Accepted by</dt>
                <dd className="font-medium text-slate-900 mt-0.5">
                  {latestAcceptedReceipt.responder_name}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Revision / Round</dt>
                <dd className="font-medium text-slate-900 mt-0.5">
                  {formatQuoteRevision(latestAcceptedReceipt.revision_number)} · Round{" "}
                  {latestAcceptedReceipt.approval_round}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Date</dt>
                <dd className="font-medium text-slate-900 mt-0.5">
                  <DateText value={latestAcceptedReceipt.responded_at} />
                </dd>
              </div>
              {latestAcceptedReceipt.reason && (
                <div className="sm:col-span-2">
                  <dt className="text-slate-500">PO # / Note</dt>
                  <dd className="font-medium text-slate-900 mt-0.5">
                    {latestAcceptedReceipt.reason}
                  </dd>
                </div>
              )}
            </dl>
          </section>
        )}

        {/* Footer Reference when not showing sticky bar */}
        {!canRespondQuote && (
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

      {/* 3. Sticky Bottom Action Bar (when awaiting approval) */}
      {canRespondQuote && (
        <div className="portal-no-print fixed bottom-0 inset-x-0 bg-white/95 backdrop-blur border-t border-slate-200/80 px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] z-30">
          <div className="max-w-2xl mx-auto space-y-2.5">
            {effectiveEmail && (
              <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  <CheckCircle2 className="h-3.5 w-3.5 text-slate-400 shrink-0" aria-hidden="true" />
                  <span className="truncate">
                    Accepting as <span className="font-medium text-slate-700">{effectiveEmail}</span>
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    openSheet("accepted");
                    setOverrideEmail(true);
                  }}
                  className="text-slate-900 font-medium underline underline-offset-2 hover:text-slate-700 shrink-0"
                >
                  Not you?
                </button>
              </div>
            )}

            {portalPermissions.can_accept && (
              <button
                type="button"
                onClick={() => openSheet("accepted")}
                className="w-full inline-flex items-center justify-center gap-2 bg-slate-900 hover:bg-slate-800 text-white font-medium rounded-xl py-3 px-4 text-sm transition-colors"
              >
                <Check className="h-4 w-4" aria-hidden="true" />
                <span>Accept Quote</span>
              </button>
            )}

            {(portalPermissions.can_request_changes || portalPermissions.can_decline) && (
              <div className="grid grid-cols-2 gap-2.5">
                {portalPermissions.can_request_changes && (
                  <button
                    type="button"
                    onClick={() => openSheet("changes_requested")}
                    className="inline-flex items-center justify-center gap-1.5 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 font-medium rounded-xl py-2.5 px-3 text-sm transition-colors"
                  >
                    <MessageSquare className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                    <span>Request Changes</span>
                  </button>
                )}
                {portalPermissions.can_decline && (
                  <button
                    type="button"
                    onClick={() => openSheet("rejected")}
                    className="inline-flex items-center justify-center gap-1.5 bg-white border border-slate-200 hover:bg-red-50 hover:border-red-200 hover:text-red-600 text-slate-600 font-medium rounded-xl py-2.5 px-3 text-sm transition-colors"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Decline quote</span>
                  </button>
                )}
              </div>
            )}

            <p className="text-center text-[11px] text-slate-400">
              Reference: {reference}
              {expiresAt && (
                <>
                  {" • Link expires "}
                  <DateText value={expiresAt} />
                </>
              )}
            </p>
          </div>
        </div>
      )}

      {/* Confirmation Bottom Sheet / Desktop Modal */}
      {activeSheet && (
        <div
          className="portal-no-print fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/40 backdrop-blur-[2px] p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="portal-sheet-title"
          onClick={(e) => {
            if (e.target === e.currentTarget && !submitting) setActiveSheet(null);
          }}
        >
          <div
            ref={sheetRef}
            className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-2xl shadow-2xl border border-slate-200/80 px-5 pt-3 pb-[max(1.5rem,env(safe-area-inset-bottom))] space-y-4"
          >
            {/* Drag handle (mobile) */}
            <div className="flex justify-center sm:hidden" aria-hidden="true">
              <div className="h-1 w-10 rounded-full bg-slate-200" />
            </div>

            <div className="space-y-1">
              <h3 id="portal-sheet-title" className="text-lg font-semibold text-slate-900">
                {activeSheet === "accepted"
                  ? "Confirm acceptance"
                  : activeSheet === "changes_requested"
                    ? "Request changes"
                    : "Decline quote"}
              </h3>
              <p className="text-sm text-slate-500 portal-tabular">
                Quotation {reference} • <MoneyText minor={totalMinor} currency={currency} />
              </p>
            </div>

            {/* Identity pill */}
            {(effectiveEmail || overrideEmail) && (
              <div className="space-y-2">
                {!overrideEmail ? (
                  <div className="flex items-center justify-between gap-2 rounded-xl bg-slate-50 border border-slate-200/80 px-3 py-2 text-xs">
                    <span className="text-slate-600 truncate">
                      Accepting as <strong className="font-medium text-slate-900">{effectiveEmail}</strong>
                    </span>
                    <button
                      type="button"
                      onClick={() => setOverrideEmail(true)}
                      className="text-slate-900 font-medium underline underline-offset-2 shrink-0"
                    >
                      Not you?
                    </button>
                  </div>
                ) : (
                  <div className="space-y-1">
                    <label
                      htmlFor="portal-sheet-email"
                      className="block text-xs font-medium text-slate-700"
                    >
                      Email address
                    </label>
                    <input
                      id="portal-sheet-email"
                      type="email"
                      value={responderEmail}
                      onChange={(e) => setResponderEmail(e.target.value)}
                      placeholder="you@company.com"
                      disabled={submitting}
                      className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-900/10 focus:border-slate-500"
                    />
                  </div>
                )}
              </div>
            )}

            {/* Name input */}
            <div className="space-y-1">
              <label
                htmlFor="portal-sheet-name"
                className="block text-xs font-medium text-slate-700"
              >
                Your name
              </label>
              <input
                ref={firstInputRef}
                id="portal-sheet-name"
                type="text"
                value={responderName}
                onChange={(e) => {
                  setResponderName(e.target.value);
                  if (nameError) setNameError(null);
                }}
                placeholder="Full name"
                disabled={submitting}
                aria-invalid={Boolean(nameError)}
                className={`w-full rounded-xl border px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 ${
                  nameError
                    ? "border-red-400 focus:ring-red-200 focus:border-red-400"
                    : "border-slate-300 focus:ring-slate-900/10 focus:border-slate-500"
                }`}
              />
              {nameError && (
                <p className="text-xs text-red-600 pt-0.5">{nameError}</p>
              )}
            </div>

            {/* PO # / Note or Reason textarea */}
            {activeSheet === "accepted" ? (
              <div className="space-y-1">
                <label
                  htmlFor="portal-sheet-po"
                  className="block text-xs font-medium text-slate-700"
                >
                  PO # or short note <span className="text-slate-400 font-normal">(optional)</span>
                </label>
                <input
                  id="portal-sheet-po"
                  type="text"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="e.g., LPO-2026-0412"
                  disabled={submitting}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-900/10 focus:border-slate-500"
                />
              </div>
            ) : (
              <div className="space-y-1">
                <label
                  htmlFor="portal-sheet-reason"
                  className="block text-xs font-medium text-slate-700"
                >
                  {activeSheet === "changes_requested"
                    ? "Requested changes"
                    : "Reason for declining"}
                </label>
                <textarea
                  ref={textareaRef}
                  id="portal-sheet-reason"
                  rows={3}
                  value={reason}
                  onChange={(e) => {
                    setReason(e.target.value);
                    if (reasonError) setReasonError(null);
                  }}
                  placeholder={
                    activeSheet === "changes_requested"
                      ? "Describe the revisions you need..."
                      : "Optional feedback for the sender..."
                  }
                  disabled={submitting}
                  aria-invalid={Boolean(reasonError)}
                  className={`w-full rounded-xl border px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 ${
                    reasonError
                      ? "border-red-400 focus:ring-red-200 focus:border-red-400"
                      : "border-slate-300 focus:ring-slate-900/10 focus:border-slate-500"
                  }`}
                />
                {reasonError && (
                  <p className="text-xs text-red-600 pt-0.5">{reasonError}</p>
                )}
              </div>
            )}

            {actionError && (
              <p className="text-xs text-red-600 bg-red-50 border border-red-200/70 rounded-xl px-3 py-2">
                {actionError}
              </p>
            )}

            <div className="space-y-2 pt-1">
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleSheetSubmit()}
                className={`w-full rounded-xl py-3 px-4 text-sm font-medium text-white transition-colors disabled:opacity-60 ${
                  activeSheet === "rejected"
                    ? "bg-red-600 hover:bg-red-700"
                    : "bg-slate-900 hover:bg-slate-800"
                }`}
              >
                {submitting
                  ? "Submitting..."
                  : activeSheet === "accepted"
                    ? "Confirm & Accept"
                    : activeSheet === "changes_requested"
                      ? "Submit Change Request"
                      : "Confirm Decline"}
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => setActiveSheet(null)}
                className="w-full py-2 text-sm text-slate-500 hover:text-slate-800 transition-colors"
              >
                Cancel
              </button>
            </div>

            {activeSheet === "accepted" && effectiveEmail && (
              <p className="text-center text-[11px] text-slate-400">
                Secured acceptance receipt will be sent to {effectiveEmail}.
              </p>
            )}
          </div>
        </div>
      )}
    </>
  );
}
