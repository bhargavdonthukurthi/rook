import { isRatesOnly } from "../../domain/quote-pricing";
import { DocumentBillingActions } from "../billing/public";
import { QuoteRevisionsPanel } from "./quote-revisions-panel";
import {
  ManualDecisionDialog,
  QuoteCommercialPanel,
  WithdrawQuoteDialog,
} from "./quote-commercial-controls";
import { DocumentTableView } from "./table-view";
import { documentPdfSpec } from "./pdf";
import { extraFields } from "./model";
import { parseBankDetails } from "./bank-details";
import { maskSecret } from "../employees/public";
import { useState, useEffect, useRef, type ReactNode } from "react";
import { Link, useParams, useLocation, useNavigate } from "react-router-dom";
import {
  Breadcrumbs,
  Button,
  ConfirmDialog,
  buttonVariants,
  MoneyText,
  DateText,
  DetailGrid,
  StatusBadge,
  Badge,
  LoadingState,
  ErrorState,
  DetailPanel,
  InlineAlert,
  Dialog,
  HighlightsPanel,
  Path,
  RelatedList,
  RowActions,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  statusLabel,
  useTabParam,
  type DetailGridItem,
  type HighlightField,
  type RowActionItem,
} from "../../design-system";
import { DetailPage, RecordPage } from "../../layouts";
import { useAnyDocument, useTransitions } from "./hooks";
import { useWorkspaceCapabilities } from "../../app/capabilities";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { canManage } from "../../auth/permissions";
import { useResourceAction } from "../../api/resource-hooks";
import { documentsApi } from "../../api/documents";
import { ApiError, safeMessage } from "../../api/errors";
import {
  effectiveCurrency,
  currencyConflict,
  savedMinor,
  toDraft,
} from "./model";
import { PaymentDialog } from "./payment-dialog";
import { PaymentsTable } from "./payments-table";
import { createDocumentPdf } from "./pdf";
import {
  documentPath,
  transitionActions,
  StatusTransitionDialog,
} from "./document-status";
import {
  DocumentActivityTimelinePanel,
  IssueCreditNoteDialog,
  SharePortalDialog,
} from "./document-communications";
import {
  Copy,
  FileText,
  GitBranch,
  Link2,
  Mail,
  Pencil,
  Plus,
  Receipt,
  ReceiptText,
  RotateCcw,
  Send,
} from "lucide-react";

type DocKind = "invoice" | "quote" | "credit_note";
const kindSegment = (k: DocKind) =>
  k === "quote" ? "quotes" : k === "credit_note" ? "credit-notes" : "invoices";
const kindPlural = (k: DocKind) =>
  k === "quote" ? "Quotes" : k === "credit_note" ? "Credit notes" : "Invoices";
const kindNoun = (k: DocKind) =>
  k === "quote" ? "Quote" : k === "credit_note" ? "Credit note" : "Invoice";

const DOCUMENT_TABS = ["details", "revisions", "related", "follow_ups"] as const;
type DocumentTab = (typeof DOCUMENT_TABS)[number];

export default function DocumentPage() {
  const { documentId } = useParams();
  const location = useLocation();
  const kind: DocKind = location.pathname.includes("/credit-notes")
    ? "credit_note"
    : location.pathname.includes("/quotes")
      ? "quote"
      : "invoice";
  const { context } = useWorkspace();
  return (
    <DocumentDetail
      key={JSON.stringify([
        context.sessionKey,
        context.userId,
        context.generation,
        context.orgId,
        kind,
        documentId,
      ])}
      id={Number(documentId)}
      kind={kind}
    />
  );
}

/** Loading, not-found and error states keep the breadcrumb back to the list. */
function DocumentStateShell({
  kind,
  title,
  children,
}: {
  kind: DocKind;
  title: string;
  children: ReactNode;
}) {
  const { context } = useWorkspace();
  const base = `/org/${context.orgId}/${kindSegment(kind)}`;
  return (
    <DetailPage
      title={title}
      breadcrumbs={
        <Breadcrumbs
          bare
          items={[
            { label: kindPlural(kind), href: base },
            { label: kindNoun(kind) },
          ]}
        />
      }
    >
      {children}
    </DetailPage>
  );
}

/** Owns dialogs, preview URLs and cancellation for one immutable record identity. */
function DocumentDetail({
  id,
  kind,
}: {
  id: number;
  kind: DocKind;
}) {
  const navigate = useNavigate();
  const valid = Number.isSafeInteger(id) && id > 0;
  const query = useAnyDocument(valid ? id : null);
  const transitions = useTransitions(valid ? id : null);
  const { context, organization, role, modules } = useWorkspace();
  const capabilities = useWorkspaceCapabilities();
  const { store } = useAuth();
  const action = useResourceAction();
  const lifecycleError = useRef("");
  const lifecycleAction = useResourceAction((error) => { lifecycleError.current = safeMessage(error); });
  const [lifecycle, setLifecycle] = useState<"archive" | "restore" | "delete" | null>(null);
  const [tab, setTab] = useTabParam(DOCUMENT_TABS, "details");
  const [payment, setPayment] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [manualDecisionOpen, setManualDecisionOpen] = useState(false);
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const [creditOpen, setCreditOpen] = useState(false);
  const [target, setTarget] = useState("");
  const [preview, setPreview] = useState<string | null>(null);
  const [brandingWarning, setBrandingWarning] = useState("");
  const [bankRevealed, setBankRevealed] = useState(false);
  const urlRef = useRef<string | null>(null);
  const abort = useRef(new AbortController());
  useEffect(() => {
    const owner = new AbortController();
    abort.current = owner;
    return () => {
      owner.abort();
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    };
  }, []);
  const base = `/org/${context.orgId}/${kindSegment(kind)}`;
  const listLink = (
    <Link to={base} className={buttonVariants({ variant: "secondary" })}>
      Back to {kindPlural(kind)}
    </Link>
  );
  const noun = kindNoun(kind);
  if (!valid)
    return (
      <DocumentStateShell kind={kind} title={noun}>
        <ErrorState
          title={`${noun} not found`}
          description="Invalid document identifier."
          action={listLink}
        />
      </DocumentStateShell>
    );
  if (query.isPending)
    return (
      <DocumentStateShell kind={kind} title="Opening document">
        <LoadingState label={`Loading ${noun.toLowerCase()}`} />
      </DocumentStateShell>
    );
  if (query.isError)
    return (
      <DocumentStateShell kind={kind} title={`${noun} unavailable`}>
        <ErrorState
          title={
            query.error instanceof ApiError && query.error.status === 404
              ? `${noun} not found`
              : `Could not load ${noun.toLowerCase()}`
          }
          description={safeMessage(query.error)}
          onRetry={() => void query.refetch()}
          action={listLink}
        />
      </DocumentStateShell>
    );
  const row = query.data;
  if (row.kind !== kind)
    return (
      <DocumentStateShell kind={kind} title={`${noun} not found`}>
        <ErrorState
          title={`${noun} not found`}
          description="Document kind does not match this route."
          action={listLink}
        />
      </DocumentStateShell>
    );
  const currency = effectiveCurrency(row, organization.currency);
  const ratesOnly = isRatesOnly(row.kind, row.meta_json);
  const customFields = extraFields(row.meta_json);
  const canEdit = role !== "viewer" && !row.archived_at;
  const quoteIssuedOrDecided =
    kind === "quote" &&
    (Boolean(row.issued_at) ||
      [
        "approved",
        "rejected",
        "changes_requested",
        "superseded",
        "expired",
      ].includes(row.status));
  const canCreateRevision =
    canEdit &&
    quoteIssuedOrDecided &&
    row.status !== "approved" &&
    row.is_latest_revision;
  const canReopenQuote =
    canManage(role) &&
    !row.archived_at &&
    kind === "quote" &&
    ["rejected", "changes_requested", "expired"].includes(row.status);
  const canIssueQuote =
    canManage(role) &&
    !row.archived_at &&
    kind === "quote" &&
    ["draft", "pending_approval"].includes(row.status);
  const canRecordPayment =
    canEdit &&
    kind === "invoice" &&
    capabilities.invoicePayments &&
    !!transitions.data?.can_record_payment;
  // Allowed moves come from the server; managers only, as before.
  const moves =
    canManage(role) && !row.archived_at && transitions.data
      ? transitionActions(kind, row.status, transitions.data.allowed)
      : undefined;
  const path = documentPath(kind, row.status, transitions.data?.allowed);

  const pdfRow: import("./model").DocumentRow =
    row.kind === "credit_note"
      ? { ...row, kind: "invoice" }
      : { ...row, kind: row.kind };

  async function viewPdf() {
    const owner = abort.current;
    setBrandingWarning("");
    const blob =
      row.storage_key &&
      (row.pdf_reference === undefined || row.pdf_reference === row.reference) &&
      !ratesOnly
        ? await documentsApi.downloadPdf(store.api, context, id, owner.signal)
        : await createDocumentPdf(
            organization,
            toDraft(row, organization.currency),
            context,
            (c) => store.isCurrent(c),
            owner.signal,
            pdfRow,
            undefined,
            (message) => {
              if (store.isCurrent(context)) setBrandingWarning(message);
            },
          );
    if (!store.isCurrent(context) || owner.signal.aborted) return;
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    const url = URL.createObjectURL(blob);
    urlRef.current = url;
    setPreview(url);
  }

  const money = (minor: number | null | undefined, major: number) => (
    <MoneyText currency={currency} minor={savedMinor(minor, major, currency)} />
  );
  const showProject =
    capabilities.projects || Boolean(row.project && row.project.trim());
  const hasRetention =
    kind === "invoice" &&
    ((row.retention_amount_minor ?? 0) > 0 ||
      row.retention_amount > 0 ||
      row.retention_status === "released");
  const showRetention = hasRetention;
  const fields: HighlightField[] = [
    {
      label: "Client",
      value:
        row.client_id && capabilities.clients && row.recipient ? (
          <Link to={`/org/${context.orgId}/clients/${row.client_id}`}>
            {row.recipient}
          </Link>
        ) : (
          row.recipient
        ),
    },
    ...(showProject
      ? [
          {
            label: "Project",
            value:
              row.project_id && capabilities.projects && row.project ? (
                <Link to={`/org/${context.orgId}/projects/${row.project_id}`}>
                  {row.project}
                </Link>
              ) : (
                row.project
              ),
          },
        ]
      : []),
    { label: "Issue date", value: <DateText value={row.issue_date} /> },
    {
      label: kind === "quote" ? "Valid until" : "Due date",
      value: row.due_date ? <DateText value={row.due_date} /> : undefined,
    },
    {
      label: "Total",
      value: ratesOnly ? "Rates only" : money(row.total_minor, row.total),
    },
    ...(kind === "invoice"
      ? [
          {
            label: "Balance due",
            value: money(row.balance_due_minor, row.balance_due),
          },
          ...(showRetention
            ? [
                {
                  label: "Retention",
                  value: money(row.retention_amount_minor, row.retention_amount),
                },
              ]
            : []),
        ]
      : [{ label: "Currency", value: currency }]),
  ];

  const overflow: RowActionItem[] = [];
  if (canManage(role)) {
    overflow.push({ label: row.archived_at ? "Restore" : "Archive", onSelect: () => setLifecycle(row.archived_at ? "restore" : "archive") });
    if (row.archived_at && row.status === "draft") overflow.push({ label: "Delete permanently", destructive: true, onSelect: () => setLifecycle("delete") });
  }
  if (canEdit && kind !== "credit_note")
    overflow.push({
      label: "Duplicate as draft",
      icon: <Copy />,
      href: `${base}/${id}/edit?duplicate=1`,
    });
  for (const move of moves?.others ?? [])
    overflow.push({
      label: move.label,
      destructive: move.destructive,
      // Open the confirmation after the menu has closed; a dialog opened in the same tick leaves
      // `pointer-events: none` on the body (Radix).
      onSelect: () => window.setTimeout(() => setTarget(move.target), 0),
    });

  const detailItems: DetailGridItem[] = [
    ...(row.client_email ? [{ label: "Email", value: row.client_email }] : []),
    ...(row.client_address
      ? [
          {
            label: "Address",
            value: (
              <span className="whitespace-pre-line">{row.client_address}</span>
            ),
          },
        ]
      : []),
    // Quotes show the currency in the highlights panel; invoices carry it in the money values.
    ...(kind === "invoice" ? [{ label: "Currency", value: currency }] : []),
  ];
  const effectiveBankDetails =
    row.bank_details?.trim() ||
    (kind === "invoice" && typeof organization.bank_details === "string"
      ? organization.bank_details
      : "");
  const bankFields = parseBankDetails(effectiveBankDetails);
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
      revealedValue: bankRevealed
        ? field.mono
          ? <span className="detail-field-mono">{field.value}</span>
          : field.value
        : undefined,
    };
  });

  const additionalItems: DetailGridItem[] = [
    ...customFields.map((v) => ({ label: v.label, value: v.value })),
    ...(row.retention_release_date
      ? [
          {
            label: "Retention release",
            value: <DateText value={row.retention_release_date} />,
          },
        ]
      : []),
    ...(hasRetention && row.retention_status
      ? [
          {
            label: "Retention status",
            value: statusLabel("retention", row.retention_status),
          },
        ]
      : []),
  ];
  const tables = documentPdfSpec(
    organization,
    toDraft(row, organization.currency),
    pdfRow,
  ).blocks.filter((b) => b.type === "table");
  // The only stored cross-document link: a rates-only source quote on an invoice.
  const sourceQuote = row.meta_json.source_rates_quote_id;
  const payAppId =
    typeof row.meta_json?.payment_application_id === "number" ||
    typeof row.meta_json?.payment_application_id === "string"
      ? String(row.meta_json.payment_application_id)
      : undefined;
  const payAppRef =
    typeof row.meta_json?.payment_application_ref === "string"
      ? row.meta_json.payment_application_ref
      : undefined;
  const linked: { label: string; to: string }[] = [
    ...(row.client_id && modules.includes("clients") && row.recipient
      ? [
          {
            label: `Client: ${row.recipient}`,
            to: `/org/${context.orgId}/clients/${row.client_id}`,
          },
        ]
      : []),
    ...(row.project_id && modules.includes("projects") && row.project
      ? [
          {
            label: `Project: ${row.project}`,
            to: `/org/${context.orgId}/projects/${row.project_id}`,
          },
        ]
      : []),
    ...(kind === "invoice" &&
    typeof sourceQuote === "number" &&
    Number.isSafeInteger(sourceQuote) &&
    modules.includes("quotes")
      ? [
          {
            label: `Source quote #${sourceQuote}`,
            to: `/org/${context.orgId}/quotes/${sourceQuote}`,
          },
        ]
      : []),
    ...(kind === "invoice" &&
    Boolean(payAppId) &&
    capabilities.paymentApplications
      ? [
          {
            label: `Payment Application #${payAppId}${payAppRef ? ` (${payAppRef})` : ""}`,
            to: `/org/${context.orgId}/payment-applications/${payAppId}`,
          },
        ]
      : []),
    ...(kind === "credit_note" && row.credited_document_id
      ? [
          {
            label: `Original invoice #${row.credited_document_id}`,
            to: `/org/${context.orgId}/invoices/${row.credited_document_id}`,
          },
        ]
      : []),
    ...((row.credit_notes ?? [])
      .filter((cn) => typeof cn.id === "number")
      .map((cn) => ({
        label: `Credit note ${typeof cn.reference === "string" ? cn.reference : `#${cn.id}`}`,
        to: `/org/${context.orgId}/credit-notes/${cn.id}`,
      }))),
  ];

  return (
    // Radix Tabs needs one root around the tab list (page header slot) and the panels (body).
    <Tabs
      value={tab}
      onValueChange={(next) => setTab(next as DocumentTab)}
      style={{ display: "contents" }}
    >
      <RecordPage
        breadcrumbs={
          <Breadcrumbs
            bare
            items={[
              { label: kindPlural(kind), href: base },
              { label: row.reference || "Draft" },
            ]}
          />
        }
        highlights={
          <HighlightsPanel
            icon={<Receipt />}
            objectLabel={kind === "quote" ? `${noun} · Rev ${row.revision_number}` : noun}
            title={row.reference || "Draft"}
            status={<StatusBadge domain={kind === "credit_note" ? "invoice" : kind} value={row.status} />}
            fields={fields}
            actions={
              <>
                {canIssueQuote && (
                  <Button
                    pending={action.pending}
                    onClick={() =>
                      void action.run(
                        () => documentsApi.issueQuote(store.api, context, id),
                        ["documents", "document", "quote-revisions"],
                        "Quotation issued.",
                      )
                    }
                  >
                    <Send aria-hidden="true" />
                    Issue quotation
                  </Button>
                )}
                {canCreateRevision && (
                  <Button
                    variant="secondary"
                    pending={action.pending}
                    onClick={() =>
                      void action.run(
                        async () => {
                          const rev = await documentsApi.createRevision(
                            store.api,
                            context,
                            id,
                          );
                          navigate(`${base}/${rev.id}/edit`);
                        },
                        ["documents", "document", "quote-revisions"],
                        "Revision created.",
                      )
                    }
                  >
                    <GitBranch aria-hidden="true" />
                    Create revision
                  </Button>
                )}
                {canReopenQuote && (
                  <Button
                    variant="secondary"
                    pending={action.pending}
                    onClick={() =>
                      void action.run(
                        () => documentsApi.reopenQuote(store.api, context, id),
                        ["documents", "document", "quote-revisions"],
                        "Quotation reopened for approval.",
                      )
                    }
                  >
                    <RotateCcw aria-hidden="true" />
                    Reopen
                  </Button>
                )}
                {canManage(role) &&
                  !row.archived_at &&
                  kind === "quote" &&
                  ["open", "pending_approval", "changes_requested"].includes(row.status) && (
                    <Button
                      variant="secondary"
                      onClick={() => setManualDecisionOpen(true)}
                    >
                      Record decision
                    </Button>
                  )}
                {canManage(role) &&
                  !row.archived_at &&
                  kind === "quote" &&
                  row.status === "pending_approval" && (
                    <Button
                      variant="secondary"
                      pending={action.pending}
                      onClick={() =>
                        void action.run(
                          () => documentsApi.internalApprove(store.api, context, id),
                          ["documents", "document", "quote-revisions"],
                          "Internal approval recorded.",
                        )
                      }
                    >
                      Internal approve
                    </Button>
                  )}
                {canManage(role) &&
                  !row.archived_at &&
                  kind === "quote" &&
                  !["approved", "superseded", "withdrawn"].includes(row.status) && (
                    <Button
                      variant="ghost"
                      onClick={() => setWithdrawOpen(true)}
                    >
                      Withdraw
                    </Button>
                  )}
                {moves?.primary && !canIssueQuote && (
                  <Button
                    variant={canRecordPayment ? "secondary" : "primary"}
                    onClick={() => setTarget(moves.primary!.target)}
                  >
                    {moves.primary.label}
                  </Button>
                )}
                {canRecordPayment && (
                  <Button onClick={() => setPayment(true)}>
                    <Plus aria-hidden="true" />
                    Record payment
                  </Button>
                )}
                {canEdit && (
                  <>
                    <Button
                      variant="secondary"
                      onClick={() => {
                        const section = kind === "quote"
                          ? "quotes"
                          : kind === "credit_note"
                            ? "credit-notes"
                            : "invoices";
                        void navigate(`/org/${context.orgId}/${section}/${id}/compose-email`);
                      }}
                    >
                      <Mail aria-hidden="true" />
                      Send email
                    </Button>
                    <Button variant="secondary" onClick={() => setShareOpen(true)}>
                      <Link2 aria-hidden="true" />
                      Portal link
                    </Button>
                    {kind === "invoice" &&
                      !["draft", "open", "pending_approval", "void"].includes(row.status) && (
                        <Button variant="secondary" onClick={() => setCreditOpen(true)}>
                          <ReceiptText aria-hidden="true" />
                          Issue credit note
                        </Button>
                      )}
                  </>
                )}
                {canEdit && kind !== "credit_note" && !quoteIssuedOrDecided && (
                  <Link
                    className={buttonVariants({ variant: "secondary" })}
                    to={`${base}/${id}/edit`}
                  >
                    <Pencil aria-hidden="true" />
                    Edit {kind}
                  </Link>
                )}
                <Button
                  variant="secondary"
                  pending={action.pending}
                  // An empty message keeps a successful open silent: the dialog is the feedback.
                  onClick={() => void action.run(viewPdf, [], "")}
                >
                  <FileText aria-hidden="true" />
                  View PDF
                </Button>
                <RowActions subject={row.reference || "Draft"} items={overflow} />
              </>
            }
          />
        }
        path={
          path && (
            <Path
              steps={path.steps}
              currentId={path.currentId}
              label={`${noun} progress`}
            />
          )
        }
        tabs={
          <TabsList label={`${noun} sections`}>
            <TabsTrigger value="details">Details</TabsTrigger>
            {kind === "quote" && (
              <TabsTrigger value="revisions">Revisions</TabsTrigger>
            )}
            <TabsTrigger value="related">Related</TabsTrigger>
            <TabsTrigger value="follow_ups">Follow-ups</TabsTrigger>
          </TabsList>
        }
      >
        {currencyConflict(row) && (
          <InlineAlert tone="warning">
            Stored document currency is used. Metadata contains a different
            currency; no conversion has been made.
          </InlineAlert>
        )}
        {brandingWarning && (
          <InlineAlert
            tone="warning"
            title="Company logo skipped"
            action={
              canManage(role) ? (
                <Link
                  to={`/org/${context.orgId}/settings/branding`}
                  className={buttonVariants({ variant: "secondary", size: "sm" })}
                >
                  Branding settings
                </Link>
              ) : undefined
            }
          >
            {brandingWarning}
          </InlineAlert>
        )}
        {ratesOnly && (
          <InlineAlert
            tone={
              ["draft", "open", "pending_approval"].includes(row.status)
                ? "warning"
                : "info"
            }
          >
            Schedule of rates (rates-only): final value depends on measured
            quantities in {currency}. Automatic project creation requires a
            fixed-budget priced quote — once approved, invoice measured items or
            create a project manually with an agreed budget.
          </InlineAlert>
        )}
        {Boolean(payAppId) && (
          <InlineAlert
            tone="info"
            action={
              capabilities.paymentApplications ? (
                <Link
                  to={`/org/${context.orgId}/payment-applications/${payAppId}`}
                  className={buttonVariants({ variant: "secondary", size: "sm" })}
                >
                  View Payment Application →
                </Link>
              ) : undefined
            }
          >
            {capabilities.paymentApplications ? (
              <Link
                to={`/org/${context.orgId}/payment-applications/${payAppId}`}
                style={{ textDecoration: "none" }}
              >
                <Badge tone="info">
                  Generated from Payment Application #{payAppId}
                </Badge>
              </Link>
            ) : (
              <Badge tone="info">
                Generated from Payment Application #{payAppId}
                {payAppRef ? ` (${payAppRef})` : ""}
              </Badge>
            )}
          </InlineAlert>
        )}
        {transitions.isError && (
          <InlineAlert tone="error">
            Allowed statuses could not be loaded.{" "}
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void transitions.refetch()}
            >
              Try again
            </Button>
          </InlineAlert>
        )}
        {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
        {row.kind !== "credit_note" && (
          <div className="document-workflow-actions">
            <DocumentBillingActions row={pdfRow} presentation="detail" />
          </div>
        )}
        <TabsContent value="details" className="page-content document-record">
          <DetailPanel title="Document details">
            {detailItems.length > 0 && <DetailGrid items={detailItems} />}
            {(row.notes || row.payment_terms) && (
              <div className="document-narrative">
                {row.notes && (
                  <div>
                    <h3>Notes</h3>
                    <p>{row.notes}</p>
                  </div>
                )}
                {row.payment_terms && (
                  <div>
                    <h3>Payment terms</h3>
                    <p>{row.payment_terms}</p>
                  </div>
                )}
              </div>
            )}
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
              {hasSensitiveBank && !mayRevealBank && (
                <p className="text-secondary">
                  Bank account details are masked. Only owners and admins can
                  reveal them.
                </p>
              )}
            </DetailPanel>
          )}
          {additionalItems.length > 0 && (
            <DetailPanel title="Additional document fields">
              <DetailGrid items={additionalItems} />
            </DetailPanel>
          )}
          {kind === "quote" && (
            <QuoteCommercialPanel quote={row} canEdit={canEdit} />
          )}
        </TabsContent>
        <TabsContent value="follow_ups" className="page-content document-record">
          <DocumentActivityTimelinePanel documentId={id} canEdit={canEdit} />
        </TabsContent>
        <TabsContent value="related" className="page-content">
          <RelatedList
            title="Line items"
            state={tables.length === 0 ? "empty" : "ready"}
            emptyText="This document has no line items."
          >
            {/* Scopes the saved-grid styles (document-detail.css) to the read-only table view. */}
            <div className="document-record">
              {tables.map((block, i) => (
                <DocumentTableView
                  key={i}
                  table={block.table}
                  currency={currency}
                />
              ))}
            </div>
          </RelatedList>
          {kind === "invoice" &&
            (modules.includes("payments") ? (
              <RelatedList title="Payment history" flush>
                <PaymentsTable invoiceId={id} currency={currency} />
              </RelatedList>
            ) : (
              <RelatedList title="Payment history">
                <InlineAlert tone="info">
                  Payments module is disabled.
                </InlineAlert>
              </RelatedList>
            ))}
          {linked.length > 0 && (
            <RelatedList title="Linked records" count={linked.length}>
              <ul>
                {linked.map((item) => (
                  <li key={item.to}>
                    <Link to={item.to}>{item.label}</Link>
                  </li>
                ))}
              </ul>
            </RelatedList>
          )}
        </TabsContent>
        {kind === "quote" && (
          <TabsContent value="revisions">
            <QuoteRevisionsPanel quoteId={id} currency={currency} />
          </TabsContent>
        )}
      </RecordPage>
      {payment && row.kind === "invoice" && (
        <PaymentDialog
          invoice={row as import("./model").DocumentRow}
          close={() => setPayment(false)}
        />
      )}
      <StatusTransitionDialog
        row={row}
        target={target}
        onClose={() => setTarget("")}
      />
      <SharePortalDialog
        open={shareOpen}
        onOpenChange={setShareOpen}
        entityType="document"
        entityId={id}
        title={row.reference || "Draft"}
        allowPaymentOption={kind === "invoice"}
      />
      {kind === "quote" && (
        <>
          <ManualDecisionDialog
            open={manualDecisionOpen}
            onOpenChange={setManualDecisionOpen}
            quoteId={id}
            reference={row.reference || `Quote #${id}`}
          />
          <WithdrawQuoteDialog
            open={withdrawOpen}
            onOpenChange={setWithdrawOpen}
            quoteId={id}
            reference={row.reference || `Quote #${id}`}
          />
        </>
      )}
      {lifecycle && <ConfirmDialog open title={`${lifecycle === "delete" ? "Delete" : lifecycle === "archive" ? "Archive" : "Restore"} ${noun.toLowerCase()}?`} description={lifecycle === "delete" ? "Permanently delete this draft? Linked records or a saved PDF prevent deletion." : `${lifecycle === "archive" ? "Archive" : "Restore"} ${row.reference || "this draft"}? Existing history remains available.`} confirmLabel={lifecycle === "delete" ? "Confirm deletion" : lifecycle === "archive" ? "Confirm archive" : "Confirm restore"} onOpenChange={(open) => { if (!open) setLifecycle(null); }} onConfirm={async () => { lifecycleError.current = ""; const ok = await lifecycleAction.run(() => lifecycle === "delete" ? documentsApi.remove(store.api, context, id) : documentsApi[lifecycle](store.api, context, id), ["documents", "document"], "Document updated."); if (!ok) throw new Error(lifecycleError.current || "The document could not be updated."); if (lifecycle === "delete") navigate(base); setLifecycle(null); }} />}
      {kind === "invoice" && (
        <IssueCreditNoteDialog
          open={creditOpen}
          onOpenChange={setCreditOpen}
          invoice={row}
          currency={currency}
          onCreated={(cnId) => navigate(`/org/${context.orgId}/credit-notes/${cnId}`)}
        />
      )}
      <Dialog
        open={!!preview}
        title="Saved PDF"
        description="Document PDF from the current workspace."
        onOpenChange={(v) => {
          if (!v) {
            setPreview(null);
            if (urlRef.current) URL.revokeObjectURL(urlRef.current);
            urlRef.current = null;
          }
        }}
      >
        {preview && (
          <>
            <a href={preview} download={`${row.reference || "draft"}.pdf`}>
              Download document PDF
            </a>
            <object
              data={preview}
              type="application/pdf"
              className="document-preview"
            >
              <iframe
                title="Document PDF"
                className="document-preview"
                src={preview}
              />
            </object>
          </>
        )}
      </Dialog>
    </Tabs>
  );
}
