import { useState, useCallback } from "react";
import { useParams, Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Button,
  Badge,
  ConfirmDialog,
  DateText,
  LoadingState,
  ErrorState,
  InlineAlert,
  buttonVariants,
  StatusBadge,
  useOptionalToast,
} from "../../design-system";
import { DetailPage } from "../../layouts";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { useWorkspace } from "../../app/workspace-context";
import { canEditNonRetail } from "../../auth/permissions";
import { paymentApplicationsApi } from "../../api/payment-applications";
import type { PaymentApplicationRecord } from "../../domain/payment-application";
import { paymentApplicationSpec } from "./payment-application-spec";
import { PaymentApplicationPreviewDialog } from "./payment-application-preview";
import { PaymentApplicationTable } from "./payment-application-table";
import { PaymentApplicationSummaryCard } from "./payment-application-summary-card";
import { ConvertInvoiceDialog } from "./convert-invoice-dialog";
import { renderDocumentPdf } from "../../api/render-document-pdf";
import { useStyledSpec } from "../documents/document-style";
import { safeMessage } from "../../api/errors";
import type { PdfDocumentSpec } from "../../document-engine";
import {
  Eye,
  Download,
  Edit3,
  CheckCircle2,
  FileText,
  Building2,
  Ban,
} from "lucide-react";
import "./payment-applications.css";

export interface PaymentApplicationWithInvoice extends PaymentApplicationRecord {
  invoice_id?: number | null;
  invoice_reference?: string | null;
}

export function PaymentApplicationDetailPage() {
  const { id, appId } = useParams<{ id?: string; appId?: string }>();
  const currentId = id || appId;

  const { store } = useAuth();
  const { context, organization, role } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useOptionalToast();
  const styledSpec = useStyledSpec();

  const [convertOpen, setConvertOpen] = useState(false);
  const [voidOpen, setVoidOpen] = useState(false);
  const [certifying, setCertifying] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [previewSpec, setPreviewSpec] = useState<PdfDocumentSpec | null>(null);

  const query = useQuery({
    queryKey: queryKey(context, "payment-application", Number(currentId)),
    queryFn: ({ signal }) =>
      paymentApplicationsApi.get(store.api, context, Number(currentId), signal),
    enabled: Boolean(currentId && Number.isSafeInteger(Number(currentId))),
  });

  const app = query.data as PaymentApplicationWithInvoice | undefined;

  const handleMarkCertified = async () => {
    if (!app) return;
    setCertifying(true);
    try {
      await paymentApplicationsApi.updateStatus(
        store.api,
        context,
        app.id,
        "certified",
      );
      toast?.notify({
        tone: "success",
        title: "Payment application marked as certified.",
      });
      await queryClient.invalidateQueries({
        queryKey: queryKey(context, "payment-application", Number(currentId)),
      });
      await queryClient.invalidateQueries({
        queryKey: queryKey(context, "payment-applications"),
      });
    } catch (err: unknown) {
      toast?.notify({
        tone: "error",
        title: safeMessage(err),
      });
    } finally {
      setCertifying(false);
    }
  };

  const handlePreview = () => {
    if (!app) return;
    const spec = paymentApplicationSpec(organization, app);
    setPreviewSpec(spec);
  };

  const handleDownload = useCallback(async () => {
    if (!app) return;
    try {
      setDownloading(true);
      // The organization's header look, footer line and letterhead (A4, only when its default invoice template sets them).
      const spec = await styledSpec(paymentApplicationSpec(organization, app));
      const blob = await renderDocumentPdf(spec, () => true);
      const { saveLocalPdf } = await import("../../api/render-branded");
      const filename = `${app.reference.replace(/[/\\?%*:|"<>]/g, "-") || "payment-application"}.pdf`;
      await saveLocalPdf(blob, filename);
    } catch (err: unknown) {
      toast?.notify({
        tone: "error",
        title: safeMessage(err),
      });
    } finally {
      setDownloading(false);
    }
  }, [app, organization, toast, styledSpec]);

  const listPath = `/org/${context.orgId}/payment-applications`;

  if (query.isPending) {
    return (
      <DetailPage
        title="Loading..."
        breadcrumbs={
          <Link
            to={listPath}
            className="text-secondary back-link"
            aria-label="Payment Applications"
          >
            ← Applications
          </Link>
        }
      >
        <LoadingState />
      </DetailPage>
    );
  }

  if (query.isError || !app) {
    return (
      <DetailPage
        title="Payment Application Not Found"
        breadcrumbs={
          <Link
            to={listPath}
            className="text-secondary back-link"
            aria-label="Payment Applications"
          >
            ← Applications
          </Link>
        }
      >
        <ErrorState
          description={
            query.error
              ? safeMessage(query.error)
              : "The requested payment application could not be found."
          }
          onRetry={() => void query.refetch()}
        />
      </DetailPage>
    );
  }

  const invoiceId =
    app.invoice_id ??
    (app.meta_json?.invoice_id as number | undefined);
  const invoiceRef =
    app.invoice_reference ??
    (app.meta_json?.invoice_reference as string | undefined) ??
    "INV-...";

  const mayEdit = canEditNonRetail(role);
  const isTerminal = app.status === "invoiced" || app.status === "void";
  const actionButtons = (
    <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
      {mayEdit && (
        <>
          {!isTerminal && (
            <Link
              to={`/org/${context.orgId}/payment-applications/${app.id}/edit`}
              className={buttonVariants({ variant: "secondary" })}
            >
              <Edit3 size={14} style={{ marginRight: 6 }} /> Edit Claim
            </Link>
          )}
          <Button
            variant="secondary"
            onClick={() => void handleMarkCertified()}
            disabled={certifying || app.status === "certified" || isTerminal}
            pending={certifying}
          >
            <CheckCircle2 size={14} style={{ marginRight: 6 }} /> Mark Certified
          </Button>
          <Button
            variant="primary"
            onClick={() => setConvertOpen(true)}
            disabled={isTerminal}
          >
            <FileText size={14} style={{ marginRight: 6 }} /> Generate Tax Invoice
          </Button>
          {!isTerminal && (
            <Button variant="ghost" onClick={() => setVoidOpen(true)}>
              <Ban size={14} style={{ marginRight: 6 }} /> Void Claim
            </Button>
          )}
        </>
      )}
      <Button variant="ghost" onClick={handlePreview}>
        <Eye size={14} style={{ marginRight: 6 }} /> Preview PDF
      </Button>
      <Button
        variant="ghost"
        onClick={() => void handleDownload()}
        pending={downloading}
      >
        <Download size={14} style={{ marginRight: 6 }} /> Download PDF
      </Button>
    </div>
  );

  return (
    <DetailPage
      title={`PAYMENT APPLICATION #${app.application_number}`}
      breadcrumbs={
        <Link
          to={listPath}
          className="text-secondary back-link"
          aria-label="Payment Applications"
        >
          ← Applications
        </Link>
      }
      actions={actionButtons}
    >
      <div className="payment-apps-container">
        {/* Badges bar */}
        <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "8px" }}>
          <Badge tone="neutral">{app.reference}</Badge>
          <StatusBadge domain="payment_application" value={app.status} />
        </div>

        {/* Linked Tax Invoice Banner */}
        {app.status === "invoiced" && (
          <InlineAlert
            tone="success"
            action={
              <Link
                to={`/org/${context.orgId}/invoices/${invoiceId}`}
                className={buttonVariants({ variant: "secondary", size: "sm" })}
              >
                View Invoice →
              </Link>
            }
          >
            Linked Tax Invoice: <strong>{invoiceRef}</strong>
          </InlineAlert>
        )}

        {/* Counterparty & Project Info Grid */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
            gap: "16px",
            margin: "8px 0 16px 0",
          }}
        >
          {/* Client Details */}
          <div className="highlights-panel">
            <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "8px" }}>
              <Building2 size={16} className="text-secondary" />
              <span style={{ fontWeight: 600, fontSize: "0.875rem", letterSpacing: "0.025em" }}>
                CLIENT DETAILS
              </span>
            </div>
            <div style={{ fontWeight: 600, fontSize: "1rem" }}>
              {app.client_name}
            </div>
            {app.attention && (
              <div className="text-muted" style={{ fontSize: "0.875rem", marginTop: "4px" }}>
                Attn: {app.attention}
              </div>
            )}
            {app.client_address && (
              <div
                className="text-muted"
                style={{
                  fontSize: "0.875rem",
                  marginTop: "4px",
                  whiteSpace: "pre-line",
                }}
              >
                {app.client_address}
              </div>
            )}
          </div>

          {/* Project & Contract Details */}
          <div className="highlights-panel">
            <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "8px" }}>
              <FileText size={16} className="text-secondary" />
              <span style={{ fontWeight: 600, fontSize: "0.875rem", letterSpacing: "0.025em" }}>
                PROJECT & CONTRACT
              </span>
            </div>
            <div style={{ fontWeight: 600, fontSize: "1rem" }}>
              {app.project_name}
            </div>
            {app.subject && (
              <div className="text-secondary" style={{ fontSize: "0.875rem", marginTop: "4px" }}>
                {app.subject}
              </div>
            )}
            <div
              className="text-muted"
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: "12px",
                marginTop: "8px",
                fontSize: "0.8125rem",
              }}
            >
              <span>
                Issue Date: <DateText value={app.issue_date} />
              </span>
              {app.contract_id ? (
                <span>
                  Contract:{" "}
                  {app.project_id ? (
                    <Link
                      to={`/org/${context.orgId}/projects/${app.project_id}`}
                      className="payment-apps-text-brand"
                      style={{ textDecoration: "underline" }}
                    >
                      Contract #{app.contract_id}
                    </Link>
                  ) : (
                    <Badge tone="neutral">Contract #{app.contract_id}</Badge>
                  )}
                </span>
              ) : null}
              <span>Currency: {app.currency}</span>
            </div>
          </div>
        </div>

        {/* Embedded 11-column SOV Table */}
        <div style={{ margin: "12px 0" }}>
          <h3 style={{ fontSize: "0.95rem", fontWeight: 600, marginBottom: "8px" }}>
            Schedule of Values & Cumulative Progress
          </h3>
          <PaymentApplicationTable
            lines={app.lines || []}
            currency={app.currency}
            readOnly={true}
          />
        </div>

        {/* Bottom Section: Terms & Summary Card */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))",
            gap: "20px",
            marginTop: "16px",
            alignItems: "start",
          }}
        >
          {/* Payment Terms & Bank Wire Details */}
          <div className="highlights-panel">
            <div>
              <span
                style={{
                  fontWeight: 600,
                  fontSize: "0.875rem",
                  display: "block",
                  marginBottom: "4px",
                }}
              >
                Payment Terms
              </span>
              <div className="text-secondary" style={{ fontSize: "0.875rem" }}>
                {app.payment_terms || "Standard commercial terms apply."}
              </div>
            </div>
            <div>
              <span
                style={{
                  fontWeight: 600,
                  fontSize: "0.875rem",
                  display: "block",
                  marginBottom: "4px",
                }}
              >
                Bank Account & Wire Details
              </span>
              <div
                className="text-secondary"
                style={{
                  fontSize: "0.875rem",
                  whiteSpace: "pre-line",
                }}
              >
                {app.bank_details || "No bank wire details specified."}
              </div>
            </div>
          </div>

          {/* Embedded Summary Card */}
          <PaymentApplicationSummaryCard
            summary={app}
            currency={app.currency}
            retentionPercent={app.retention_percent}
            taxPercent={app.tax_percent}
          />
        </div>
      </div>

      {/* Convert to Invoice Modal Dialog */}
      <ConvertInvoiceDialog
        open={convertOpen}
        onOpenChange={setConvertOpen}
        application={app}
      />

      {/* PDF Preview Dialog */}
      <PaymentApplicationPreviewDialog
        open={Boolean(previewSpec)}
        spec={previewSpec}
        onClose={() => setPreviewSpec(null)}
      />

      {voidOpen && (
        <ConfirmDialog
          open
          title={`Void PAYMENT APPLICATION #${app.application_number}?`}
          description="Voiding marks this claim as cancelled and prevents editing or generating an invoice from it. Previously issued invoices are unaffected."
          confirmLabel="Void payment application"
          onOpenChange={setVoidOpen}
          onConfirm={async () => {
            try {
              await paymentApplicationsApi.updateStatus(
                store.api,
                context,
                app.id,
                "void",
              );
              toast?.notify({
                tone: "success",
                title: "Payment application voided.",
              });
              await queryClient.invalidateQueries({
                queryKey: queryKey(context, "payment-application", Number(currentId)),
              });
              await queryClient.invalidateQueries({
                queryKey: queryKey(context, "payment-applications"),
              });
            } catch (err: unknown) {
              throw new Error(safeMessage(err), { cause: err });
            }
          }}
        />
      )}
    </DetailPage>
  );
}

export default PaymentApplicationDetailPage;
