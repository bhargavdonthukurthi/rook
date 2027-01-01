import { useState, useCallback, type ReactNode } from "react";
import { useParams, Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Ban,
  Building2,
  CheckCircle2,
  ClipboardList,
  Copy,
  Download,
  Edit3,
  Eye,
  FileText,
  Plus,
} from "lucide-react";
import {
  Breadcrumbs,
  Button,
  ConfirmDialog,
  DateText,
  DetailGrid,
  DetailPanel,
  ErrorState,
  HighlightsPanel,
  InlineAlert,
  LoadingState,
  MoneyText,
  Path,
  RelatedList,
  StatusBadge,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  buttonVariants,
  useOptionalToast,
  useTabParam,
  type DetailGridItem,
  type HighlightField,
  type PathStep,
} from "../../design-system";
import { DetailPage, RecordPage } from "../../layouts";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { useWorkspace } from "../../app/workspace-context";
import { useWorkspaceCapabilities } from "../../app/capabilities";
import { canEditNonRetail, canManage } from "../../auth/permissions";
import { paymentApplicationsApi } from "../../api/payment-applications";
import {
  extractCustomFields,
  extractWorkTables,
  type PaymentApplicationRecord,
} from "../../domain/payment-application";
import { parseBankDetails } from "../../domain/bank-details";
import { maskSecret } from "../employees/public";
import { paymentApplicationSpec } from "./payment-application-spec";
import { PaymentApplicationPreviewDialog } from "./payment-application-preview";
import { PaymentApplicationTable } from "./payment-application-table";
import { PaymentApplicationSummaryCard } from "./payment-application-summary-card";
import { ConvertInvoiceDialog } from "./convert-invoice-dialog";
import { renderDocumentPdf } from "../../api/render-document-pdf";
import { useBrandedStyledSpec } from "../documents/public";
import { safeMessage } from "../../api/errors";
import type { PdfDocumentSpec } from "../../document-engine";
import "./payment-applications.css";

export interface PaymentApplicationWithInvoice extends PaymentApplicationRecord {
  invoice_id?: number | null;
  invoice_reference?: string | null;
}

const PAY_APP_TABS = ["details", "related"] as const;

const LIFECYCLE_STEPS: PathStep[] = [
  { id: "draft", label: "Draft" },
  { id: "submitted", label: "Submitted" },
  { id: "certified", label: "Certified" },
  { id: "invoiced", label: "Invoiced" },
];

function StateShell({
  title,
  listPath,
  children,
}: {
  title: string;
  listPath: string;
  children: ReactNode;
}) {
  return (
    <DetailPage
      title={title}
      breadcrumbs={
        <Breadcrumbs
          bare
          items={[
            { label: "Payment Applications", href: listPath },
            { label: title },
          ]}
        />
      }
    >
      {children}
    </DetailPage>
  );
}

export function PaymentApplicationDetailPage() {
  const { id, appId } = useParams<{ id?: string; appId?: string }>();
  const currentId = id || appId;

  const { store } = useAuth();
  const { context, organization, role } = useWorkspace();
  const capabilities = useWorkspaceCapabilities();
  const queryClient = useQueryClient();
  const toast = useOptionalToast();
  const brandedStyledSpec = useBrandedStyledSpec();

  const [tab, setTab] = useTabParam(PAY_APP_TABS, "details");
  const [convertOpen, setConvertOpen] = useState(false);
  const [voidOpen, setVoidOpen] = useState(false);
  const [certifying, setCertifying] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [bankRevealed, setBankRevealed] = useState(false);
  const [previewSpec, setPreviewSpec] = useState<PdfDocumentSpec | null>(null);

  const query = useQuery({
    queryKey: queryKey(context, "payment-application", Number(currentId)),
    queryFn: ({ signal }) =>
      paymentApplicationsApi.get(store.api, context, Number(currentId), signal),
    enabled: Boolean(currentId),
  });

  const handleStatusChange = async (nextStatus: string, label: string) => {
    if (!query.data) return;
    try {
      setCertifying(true);
      await paymentApplicationsApi.updateStatus(
        store.api,
        context,
        query.data.id,
        nextStatus,
      );
      toast?.notify({
        tone: "success",
        title: `Application ${label}`,
      });
      await queryClient.invalidateQueries({
        queryKey: queryKey(context, "payment-application", query.data.id),
      });
      await queryClient.invalidateQueries({
        queryKey: queryKey(context, "payment-applications"),
      });
    } catch (err) {
      toast?.notify({
        tone: "error",
        title: safeMessage(err),
      });
    } finally {
      setCertifying(false);
    }
  };

  const handlePreview = useCallback(() => {
    if (!query.data) return;
    setPreviewSpec(paymentApplicationSpec(organization, query.data));
  }, [query.data, organization]);

  const handleDownload = useCallback(async () => {
    if (!query.data) return;
    const app = query.data;
    try {
      setDownloading(true);
      const spec = await brandedStyledSpec(
        paymentApplicationSpec(organization, app),
      );
      const blob = await renderDocumentPdf(spec, () => true);
      const { saveLocalPdf } = await import("../../api/render-branded");
      const filename = `${app.reference.replace(/[/\\?%*:|"<>]/g, "-") || "payment-application"}.pdf`;
      await saveLocalPdf(blob, filename);
    } catch (err) {
      toast?.notify({
        tone: "error",
        title: safeMessage(err),
      });
    } finally {
      setDownloading(false);
    }
  }, [query.data, organization, toast, brandedStyledSpec]);

  const listPath = `/org/${context.orgId}/payment-applications`;

  if (query.isPending) {
    return (
      <StateShell title="Loading..." listPath={listPath}>
        <LoadingState label="Loading payment application" />
      </StateShell>
    );
  }

  if (query.isError || !query.data) {
    return (
      <StateShell title="Payment Application Not Found" listPath={listPath}>
        <ErrorState
          title="Could not load payment application"
          description={
            query.error
              ? safeMessage(query.error)
              : "The payment application does not exist or could not be found."
          }
          onRetry={() => void query.refetch()}
        />
      </StateShell>
    );
  }

  const app = query.data as PaymentApplicationWithInvoice;
  const currency = app.currency || organization.currency || "AED";
  const canEdit = canEditNonRetail(role);
  const isLocked = app.status === "invoiced" || app.status === "void";
  const isVoid = app.status === "void";
  const isCertified = app.status === "certified";
  const isInvoiced = app.status === "invoiced";
  const hasBillableAmount =
    app.current_work_minor > 0 && app.total_amount_minor > 0;

  const linkedInvoiceId = app.invoice_id;
  const linkedInvoiceRef = app.invoice_reference;

  const clientValue = app.client_name;

  const projectValue =
    app.project_id && capabilities.projects && app.project_name ? (
      <Link to={`/org/${context.orgId}/projects/${app.project_id}`}>
        {app.project_name}
      </Link>
    ) : (
      app.project_name
    );

  const highlightFields: HighlightField[] = [
    { label: "Client", value: clientValue },
    ...(app.project_name ? [{ label: "Project", value: projectValue }] : []),
    { label: "Application Date", value: <DateText value={app.issue_date} /> },
    {
      label: "Current Work", kind: "financial" as const,
      value: (
        <MoneyText minor={app.current_work_minor} currency={currency} locale="en-US" />
      ),
    },
    {
      label: `Retention (${app.retention_percent}%)`, kind: "financial",
      value: (
        <MoneyText minor={app.retention_amount_minor} currency={currency} locale="en-US" />
      ),
    },
    {
      label: "Total Claim Due", kind: "financial" as const,
      value: (
        <MoneyText minor={app.total_amount_minor} currency={currency} locale="en-US" />
      ),
    },
  ];

  const applicationDetailItems: DetailGridItem[] = [
    { label: "Client Name", value: clientValue },
    ...(app.attention ? [{ label: "Attention", value: app.attention }] : []),
    ...(app.client_address
      ? [
          {
            label: "Client Address",
            value: (
              <span className="whitespace-pre-line">{app.client_address}</span>
            ),
          },
        ]
      : []),
    { label: "Project", value: projectValue },
    { label: "Subject", value: app.subject },
    { label: "Currency", value: currency, mono: true },
    ...(app.payment_terms
      ? [{ label: "Payment Terms", value: app.payment_terms }]
      : []),
    ...extractCustomFields(app.meta_json)
      .filter((f) => f.label.trim() || f.value.trim())
      .map((f) => ({
        label: f.label.trim() || "Field",
        value: f.value.trim() || "-",
      })),
  ];

  const explicitBankText = app.bank_details?.trim() ?? "";
  const orgBankText =
    typeof organization.bank_details === "string"
      ? organization.bank_details.trim()
      : "";
  const inheritedFromOrg = !explicitBankText && Boolean(orgBankText);
  const effectiveBankText = explicitBankText || orgBankText;
  const bankFields = parseBankDetails(effectiveBankText);
  const mayRevealBank = canManage(role);
  const hasSensitiveBank = bankFields.some((f) => f.sensitive);
  const bankItems: DetailGridItem[] = bankFields.map((field) => {
    if (!field.sensitive) {
      return { label: field.label, value: field.value };
    }
    return {
      label: field.label,
      kind: "masked",
      mask: maskSecret(field.value),
      revealedValue: bankRevealed ? (
        field.mono ? (
          <span className="detail-field-mono">{field.value}</span>
        ) : (
          field.value
        )
      ) : undefined,
    };
  });

  const linkedItems: { label: string; to: string }[] = [];
  if (isInvoiced || linkedInvoiceId) {
    linkedItems.push({
      label: linkedInvoiceRef
        ? `Tax Invoice ${linkedInvoiceRef}`
        : linkedInvoiceId
          ? `Tax Invoice #${linkedInvoiceId}`
          : "Tax Invoice INV-...",
      to: linkedInvoiceId
        ? `/org/${context.orgId}/invoices/${linkedInvoiceId}`
        : `/org/${context.orgId}/invoices`,
    });
  }
  if (app.project_id && capabilities.projects && app.project_name) {
    linkedItems.push({
      label: `Project: ${app.project_name}`,
      to: `/org/${context.orgId}/projects/${app.project_id}`,
    });
  }

  return (
    <Tabs
      value={tab}
      onValueChange={(next) => setTab(next as (typeof PAY_APP_TABS)[number])}
      className="payment-apps-contents"
    >
      <RecordPage
        breadcrumbs={
          <Breadcrumbs
            bare
            items={[
              { label: "Payment Applications", href: listPath },
              { label: app.reference },
            ]}
          />
        }
        highlights={
          <HighlightsPanel
            icon={<ClipboardList />}
            objectLabel={`Payment application ${app.application_number}`}
            title={app.reference || `Payment application #${app.application_number}`}
            status={
              <StatusBadge domain="payment_application" value={app.status} />
            }
            fields={highlightFields}
            actions={
              <>
                {canEdit && !isLocked && (
                  <Link
                    to={`${listPath}/${app.id}/edit`}
                    className={buttonVariants({ variant: "secondary" })}
                  >
                    <Edit3 aria-hidden="true" />
                    Edit Claim
                  </Link>
                )}

                {canEdit &&
                  (app.status === "submitted" ||
                    app.status === "certified" ||
                    app.status === "invoiced") && (
                    <Link
                      to={`${listPath}/new?fromApp=${app.id}`}
                      className={buttonVariants({ variant: "secondary" })}
                    >
                      <Plus aria-hidden="true" />
                      Create Next Claim
                    </Link>
                  )}

                {canEdit && (
                  <Link
                    to={`${listPath}/new?duplicateFrom=${app.id}`}
                    className={buttonVariants({ variant: "secondary" })}
                  >
                    <Copy aria-hidden="true" />
                    Duplicate
                  </Link>
                )}

                {canEdit && app.status === "draft" && (
                  <Button
                    variant={hasBillableAmount ? "primary" : "secondary"}
                    disabled={!hasBillableAmount}
                    pending={certifying}
                    onClick={() => void handleStatusChange("submitted", "Submitted")}
                  >
                    <CheckCircle2 aria-hidden="true" />
                    Submit Claim
                  </Button>
                )}

                {canEdit &&
                  app.status === "submitted" &&
                  !isVoid &&
                  !isCertified &&
                  !isInvoiced && (
                    <Button
                      variant={hasBillableAmount ? "primary" : "secondary"}
                      disabled={!hasBillableAmount}
                      pending={certifying}
                      onClick={() => void handleStatusChange("certified", "Certified")}
                    >
                      <CheckCircle2 aria-hidden="true" />
                      Mark Certified
                    </Button>
                  )}

                {canEdit &&
                  isCertified &&
                  !isVoid &&
                  !isInvoiced &&
                  !linkedInvoiceId && (
                    <Button
                      variant={hasBillableAmount ? "primary" : "secondary"}
                      disabled={!hasBillableAmount}
                      onClick={() => setConvertOpen(true)}
                    >
                      <FileText aria-hidden="true" />
                      Generate Tax Invoice
                    </Button>
                  )}

                <Button variant="secondary" onClick={handlePreview}>
                  <Eye aria-hidden="true" />
                  Preview PDF
                </Button>

                <Button
                  variant="secondary"
                  pending={downloading}
                  onClick={() => void handleDownload()}
                >
                  <Download aria-hidden="true" />
                  Download PDF
                </Button>

                {canEdit && !isVoid && !isInvoiced && (
                  <Button
                    variant="destructive"
                    disabled={certifying}
                    onClick={() => setVoidOpen(true)}
                  >
                    <Ban aria-hidden="true" />
                    Void Claim
                  </Button>
                )}
              </>
            }
          />
        }
        path={
          !isVoid ? (
            <Path
              steps={LIFECYCLE_STEPS}
              currentId={app.status}
              label="Payment application progress"
            />
          ) : undefined
        }
        tabs={
          <TabsList label="Payment application sections">
            <TabsTrigger value="details">Details</TabsTrigger>
            <TabsTrigger value="related" count={linkedItems.length}>
              Related
            </TabsTrigger>
          </TabsList>
        }
      >
        {isVoid && (
          <InlineAlert tone="warning">
            This payment application is void and cannot be certified or converted into a tax invoice.
          </InlineAlert>
        )}
        {!isVoid && !isInvoiced && !hasBillableAmount && (
          <InlineAlert tone="warning" title="Zero-value payment application">
            This payment application has zero completed work or zero total due, so it cannot be submitted, certified, or converted to a tax invoice. Edit the completed work values or use the linked invoice retention release flow if releasing held retention.
          </InlineAlert>
        )}

        {(isInvoiced || Boolean(linkedInvoiceId)) && (
          <InlineAlert
            tone="info"
            action={
              <Link
                to={
                  linkedInvoiceId
                    ? `/org/${context.orgId}/invoices/${linkedInvoiceId}`
                    : `/org/${context.orgId}/invoices`
                }
                className={buttonVariants({ variant: "secondary", size: "sm" })}
              >
                <Building2 aria-hidden="true" />
                View Invoice →
              </Link>
            }
          >
            Linked Tax Invoice: {linkedInvoiceRef || "INV-..."}
          </InlineAlert>
        )}

        <TabsContent value="details" className="page-content">
          <DetailPanel title="Application details">
            <DetailGrid
              aria-label="Application details"
              items={applicationDetailItems}
            />
          </DetailPanel>

          <DetailPanel
            title="Progress valuation schedule (11-column)"
            count={app.lines.length}
          >
            {(() => {
              const workTables = extractWorkTables(app.lines, app.meta_json);
              if (workTables.length <= 1) {
                return (
                  <div className="space-y-2">
                    {workTables[0]?.title.trim() && (
                      <p className="text-sm font-semibold text-foreground">
                        {workTables[0].title.trim()}
                      </p>
                    )}
                    <PaymentApplicationTable
                      lines={app.lines}
                      customColumns={workTables[0]?.customColumns}
                      columnLabels={workTables[0]?.columnLabels}
                      autoMergeColumns={workTables[0]?.autoMergeColumns}
                      currency={currency}
                      readOnly
                    />
                  </div>
                );
              }
              return (
                <div className="space-y-6">
                  {workTables.map((wt, idx) => (
                    <div key={idx} className="space-y-2">
                      <p className="text-sm font-semibold text-foreground">
                        {wt.title.trim() || `Table ${idx + 1}`}
                      </p>
                      <PaymentApplicationTable
                        lines={wt.lines}
                        customColumns={wt.customColumns}
                        columnLabels={wt.columnLabels}
                        autoMergeColumns={wt.autoMergeColumns}
                        currency={currency}
                        readOnly
                      />
                    </div>
                  ))}
                </div>
              );
            })()}
          </DetailPanel>

          <DetailPanel title="Calculations & withholding">
            <PaymentApplicationSummaryCard
              summary={app}
              currency={currency}
            />
          </DetailPanel>

          {bankItems.length > 0 && (
            <DetailPanel
              title="Bank details"
              actions={
                hasSensitiveBank && mayRevealBank ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    aria-pressed={bankRevealed}
                    onClick={() => setBankRevealed((prev) => !prev)}
                  >
                    {bankRevealed ? "Hide bank details" : "Reveal bank details"}
                  </Button>
                ) : undefined
              }
            >
              <DetailGrid aria-label="Bank details" items={bankItems} />
              {inheritedFromOrg && (
                <p className="payment-apps-text-muted">
                  Inherited dynamically from Organization Settings → Settlement account.
                </p>
              )}
              {hasSensitiveBank && !mayRevealBank && (
                <p className="payment-apps-text-muted">
                  Bank account details are masked. Only owners and admins can reveal them.
                </p>
              )}
            </DetailPanel>
          )}
        </TabsContent>

        <TabsContent value="related" className="page-content">
          <RelatedList
            title="Linked records"
            state={linkedItems.length === 0 ? "empty" : "ready"}
            emptyText="No linked records for this payment application."
            count={linkedItems.length}
          >
            <ul className="payment-apps-linked-list">
              {linkedItems.map((item) => (
                <li key={item.to}>
                  <Link to={item.to}>{item.label}</Link>
                </li>
              ))}
            </ul>
          </RelatedList>
        </TabsContent>
      </RecordPage>

      <ConvertInvoiceDialog
        open={convertOpen}
        onOpenChange={setConvertOpen}
        application={app}
      />

      <ConfirmDialog
        open={voidOpen}
        onOpenChange={setVoidOpen}
        title={`Void payment application ${app.reference}?`}
        description="Voiding marks this claim as cancelled. You will no longer be able to certify it or generate a tax invoice from it."
        confirmLabel="Void payment application"
        destructive
        onConfirm={async () => {
          try {
            setCertifying(true);
            await paymentApplicationsApi.updateStatus(
              store.api,
              context,
              app.id,
              "void",
            );
            toast?.notify({
              tone: "success",
              title: "Application voided",
            });
            await queryClient.invalidateQueries({
              queryKey: queryKey(context, "payment-application", app.id),
            });
            await queryClient.invalidateQueries({
              queryKey: queryKey(context, "payment-applications"),
            });
            setVoidOpen(false);
          } catch (err) {
            toast?.notify({
              tone: "error",
              title: safeMessage(err),
            });
          } finally {
            setCertifying(false);
          }
        }}
      />

      <PaymentApplicationPreviewDialog
        open={Boolean(previewSpec)}
        spec={previewSpec}
        onClose={() => setPreviewSpec(null)}
      />
    </Tabs>
  );
}

export default PaymentApplicationDetailPage;
