import { isRatesOnly } from "../../domain/quote-pricing";
import { linePricingNotes } from "../../domain/document";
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
import {
  Badge,
  Button,
  DateText,
  Dialog,
  Input,
  MoneyText,
  Textarea,
} from "../../design-system";
import {
  extractDocumentMetadata,
  portalPostTaxAdjustments,
  extractTaxSlabs,
  numVal,
  parsePortalLineTables,
  parseJsonRecord,
  strVal,
} from "./portal-helpers";

type SheetDecision = "accepted" | "changes_requested" | "rejected" | null;

function QuoteStatusPill({ status }: { status: string }) {
  if (status === "approved" || status === "accepted") {
    return <Badge tone="success">Accepted</Badge>;
  }
  if (status === "rejected" || status === "declined") {
    return <Badge tone="danger">Declined</Badge>;
  }
  if (status === "changes_requested") {
    return <Badge tone="warning">Changes Requested</Badge>;
  }
  return <Badge tone="warning">Awaiting Approval</Badge>;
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
  const postTaxAdjustments = portalPostTaxAdjustments(doc);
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
  const ratesOnly = isRatesOnly("quote", parseJsonRecord(doc.meta_json));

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
  const showAmount = !ratesOnly && !meta.hiddenColumns.has("amount");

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
            <p className="portal-kicker">Quotation</p>
            <h2 className="text-2xl font-semibold tracking-tight text-foreground portal-tabular">
              {reference}
            </h2>
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <QuoteStatusPill status={docStatus} />
              {revisionNumber > 1 && (
                <Badge tone="neutral">
                  Revised · {formatQuoteRevision(revisionNumber)}
                </Badge>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-2 border-t border-border text-xs text-muted-foreground">
            {issueDate && (
              <span className="inline-flex items-center gap-1.5">
                <Calendar className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                <span>
                  Issued: <strong className="font-medium text-foreground"><DateText value={issueDate} /></strong>
                </span>
              </span>
            )}
            {validUntilDate && (
              <span className="inline-flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                <span>
                  Valid until: <strong className="font-medium text-foreground"><DateText value={validUntilDate} /></strong>
                </span>
              </span>
            )}
            {meta.project && (
              <span className="inline-flex items-center gap-1.5">
                <FolderKanban className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                <span>
                  Project: <strong className="font-medium text-foreground">{meta.project}</strong>
                </span>
              </span>
            )}
          </div>
        </section>

        {/* 3. Parties Summary */}
        <section className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="portal-fintech-card p-4 space-y-1">
            <p className="portal-kicker">From</p>
            <p className="text-sm font-semibold text-foreground">{orgName}</p>
            {orgTaxId && (
              <p className="text-xs text-muted-foreground portal-tabular">
                TRN: {orgTaxId}
              </p>
            )}
          </div>
          <div className="portal-fintech-card p-4 space-y-1">
            <p className="portal-kicker">Prepared for</p>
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

        {/* 4. Line Items & Single Totals Block */}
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
          {ratesOnly ? <p className="border-t border-border bg-surface-muted px-5 py-4 text-sm text-muted-foreground">Rates only. Quantities are for reference and do not represent a fixed quotation total.</p> : <div className="border-t border-border bg-surface-muted px-5 py-4 flex justify-end">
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
              <div className="flex justify-between gap-4 border-t border-border pt-2.5 text-base font-semibold text-foreground">
                <span>Total</span>
                <MoneyText minor={totalMinor} currency={currency} />
              </div>
              {retentionMinor !== 0 && <>
                <div className="flex justify-between gap-4 text-muted-foreground">
                  <span>Retention withheld ({numVal(doc, "retention_percent")}%)</span>
                  <MoneyText minor={-retentionMinor} currency={currency} />
                </div>
                <div className="flex justify-between gap-4 font-semibold text-foreground">
                  <span>Total after retention</span>
                  <MoneyText minor={totalMinor - retentionMinor} currency={currency} />
                </div>
              </>}
            </div>
          </div>}
        </section>

        {/* 5. Terms & Notes Collapsible Accordion */}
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

        {/* 6. PDF Actions */}
        {portalPermissions.can_download_pdf && (
          <div className="portal-no-print space-y-1.5">
            <div className="flex gap-2.5">
              <Button
                type="button"
                variant="secondary"
                disabled={pdfPending}
                onClick={() => handlePdfAction("view")}
                className="flex-1"
              >
                <ExternalLink className="h-4 w-4" aria-hidden="true" />
                <span>View PDF</span>
              </Button>
              <Button
                type="button"
                variant="secondary"
                disabled={pdfPending}
                onClick={() => handlePdfAction("download")}
                className="flex-1"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                <span>Download PDF</span>
              </Button>
            </div>
            {pdfError && <p className="text-xs text-danger px-1">{pdfError}</p>}
            {!onDownloadServerPdf && !pdfError && (
              <p className="text-xs text-muted-foreground px-1">
                PDF will be available once issued by the sender.
              </p>
            )}
          </div>
        )}

        {/* 7. Accepted State Confirmation Card */}
        {isAccepted && latestAcceptedReceipt && (
          <section className="portal-fintech-card portal-settled-card p-5 space-y-3">
            <div className="flex items-center gap-2 text-success">
              <CheckCircle2 className="h-5 w-5 shrink-0" aria-hidden="true" />
              <h3 className="text-sm font-semibold">Acceptance confirmation</h3>
            </div>
            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2 text-xs">
              {latestAcceptedReceipt.receipt_number && (
                <div>
                  <dt className="text-muted-foreground">Receipt ID</dt>
                  <dd className="font-mono font-medium text-foreground mt-0.5">
                    {latestAcceptedReceipt.receipt_number}
                  </dd>
                </div>
              )}
              <div>
                <dt className="text-muted-foreground">Accepted by</dt>
                <dd className="font-medium text-foreground mt-0.5">
                  {latestAcceptedReceipt.responder_name}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Revision / Round</dt>
                <dd className="font-medium text-foreground mt-0.5">
                  {formatQuoteRevision(latestAcceptedReceipt.revision_number)} · Round{" "}
                  {latestAcceptedReceipt.approval_round}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Date</dt>
                <dd className="font-medium text-foreground mt-0.5">
                  <DateText value={latestAcceptedReceipt.responded_at} />
                </dd>
              </div>
              {latestAcceptedReceipt.reason && (
                <div className="sm:col-span-2">
                  <dt className="text-muted-foreground">PO # / Note</dt>
                  <dd className="font-medium text-foreground mt-0.5">
                    {latestAcceptedReceipt.reason}
                  </dd>
                </div>
              )}
            </dl>
          </section>
        )}

        {/* Footer Reference when not showing sticky bar */}
        {!canRespondQuote && (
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

      {/* 3. Sticky Bottom Action Bar (when awaiting approval) */}
      {canRespondQuote && (
        <div className="portal-no-print portal-sticky-bar">
          <div className="max-w-2xl mx-auto space-y-2.5">
            {effectiveEmail && (
              <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">
                    Accepting as <span className="font-medium text-foreground">{effectiveEmail}</span>
                  </span>
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    openSheet("accepted");
                    setOverrideEmail(true);
                  }}
                  className="shrink-0 underline underline-offset-2"
                >
                  Not you?
                </Button>
              </div>
            )}

            {portalPermissions.can_accept && (
              <Button
                type="button"
                onClick={() => openSheet("accepted")}
                className="w-full"
              >
                <Check className="h-4 w-4" aria-hidden="true" />
                <span>Accept Quote</span>
              </Button>
            )}

            {(portalPermissions.can_request_changes || portalPermissions.can_decline) && (
              <div className="grid grid-cols-2 gap-2.5">
                {portalPermissions.can_request_changes && (
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => openSheet("changes_requested")}
                  >
                    <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Request Changes</span>
                  </Button>
                )}
                {portalPermissions.can_decline && (
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => openSheet("rejected")}
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Decline quote</span>
                  </Button>
                )}
              </div>
            )}

            <p className="text-center text-xs text-muted-foreground">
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

      {/* Confirmation Dialog */}
      <Dialog
        open={Boolean(activeSheet)}
        onOpenChange={(next) => {
          if (!next && !submitting) setActiveSheet(null);
        }}
        title={
          activeSheet === "accepted"
            ? "Confirm acceptance"
            : activeSheet === "changes_requested"
              ? "Request changes"
              : "Decline quote"
        }
        description={`Quotation ${reference}`}
        size="sm"
        initialFocusRef={firstInputRef}
        preventOutsideClose={submitting}
        footer={
          <div className="flex flex-col gap-2 w-full">
            <Button
              type="button"
              variant={activeSheet === "rejected" ? "destructive" : "primary"}
              disabled={submitting}
              pending={submitting}
              onClick={() => void handleSheetSubmit()}
              className="w-full"
            >
              {activeSheet === "accepted"
                ? "Confirm & Accept"
                : activeSheet === "changes_requested"
                  ? "Submit Change Request"
                  : "Confirm Decline"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={submitting}
              onClick={() => setActiveSheet(null)}
              className="w-full"
            >
              Cancel
            </Button>
          </div>
        }
      >
        {activeSheet && (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground portal-tabular">
              {ratesOnly ? "Rates-only quotation; no fixed total." : <>Total: <MoneyText minor={totalMinor} currency={currency} /></>}
            </p>

            {(effectiveEmail || overrideEmail) && (
              <div className="space-y-2">
                {!overrideEmail ? (
                  <div className="flex items-center justify-between gap-2 bg-surface-muted border border-border px-3 py-2 text-xs">
                    <span className="text-muted-foreground truncate">
                      Accepting as <strong className="font-medium text-foreground">{effectiveEmail}</strong>
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setOverrideEmail(true)}
                      className="shrink-0 underline underline-offset-2"
                    >
                      Not you?
                    </Button>
                  </div>
                ) : (
                  <div className="space-y-1">
                    <label
                      htmlFor="portal-sheet-email"
                      className="block text-xs font-medium text-foreground"
                    >
                      Email address
                    </label>
                    <Input
                      id="portal-sheet-email"
                      type="email"
                      value={responderEmail}
                      onChange={(e) => setResponderEmail(e.target.value)}
                      placeholder="you@company.com"
                      disabled={submitting}
                    />
                  </div>
                )}
              </div>
            )}

            <div className="space-y-1">
              <label
                htmlFor="portal-sheet-name"
                className="block text-xs font-medium text-foreground"
              >
                Your name
              </label>
              <Input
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
              />
              {nameError && (
                <p className="text-xs text-danger pt-0.5">{nameError}</p>
              )}
            </div>

            {activeSheet === "accepted" ? (
              <div className="space-y-1">
                <label
                  htmlFor="portal-sheet-po"
                  className="block text-xs font-medium text-foreground"
                >
                  PO # or short note{" "}
                  <span className="text-muted-foreground font-normal">(optional)</span>
                </label>
                <Input
                  id="portal-sheet-po"
                  type="text"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="e.g., LPO-2026-0412"
                  disabled={submitting}
                />
              </div>
            ) : (
              <div className="space-y-1">
                <label
                  htmlFor="portal-sheet-reason"
                  className="block text-xs font-medium text-foreground"
                >
                  {activeSheet === "changes_requested"
                    ? "Requested changes"
                    : "Reason for declining"}
                </label>
                <Textarea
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
                />
                {reasonError && (
                  <p className="text-xs text-danger pt-0.5">{reasonError}</p>
                )}
              </div>
            )}

            {actionError && (
              <p className="text-xs text-danger bg-danger-subtle border border-border px-3 py-2">
                {actionError}
              </p>
            )}

            {activeSheet === "accepted" && effectiveEmail && (
              <p className="text-center text-xs text-muted-foreground">
                Secured acceptance receipt will be sent to {effectiveEmail}.
              </p>
            )}
          </div>
        )}
      </Dialog>
    </>
  );
}
