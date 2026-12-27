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
import { useQuery } from "@tanstack/react-query";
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
import { canEditNonRetail, canManage } from "../../auth/permissions";
import { queryKey } from "../../auth/session";
import { useResourceAction } from "../../api/resource-hooks";
import { documentsApi } from "../../api/documents";
import { communicationsApi } from "../../api/communications";
import { ApiError, safeMessage } from "../../api/errors";
import {
  effectiveCurrency,
  currencyConflict,
  savedMinor,
  toDraft,
  preIssue,
} from "./model";
import { PaymentDialog } from "./payment-dialog";
import { PaymentsTable } from "./payments-table";
import { createDocumentPdf } from "./pdf";
import { issueQuoteWithPdf } from "./issue-quote";
import { InternalRejectionDialog } from "./internal-rejection-dialog";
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
  const history = useQuery({
    queryKey: queryKey(context, "quote-revisions", id),
    queryFn: ({ signal }) => documentsApi.listRevisions(store.api, context, id, signal),
    enabled: valid && kind === "quote" && query.data?.kind === "quote",
  });
  const deliveryTimeline = useQuery({
    queryKey: queryKey(context, "doc-timeline", String(id)),
    queryFn: ({ signal }) =>
      communicationsApi.getDocumentTimeline(store.api, context, id, signal),
    enabled: valid && kind === "quote" && query.data?.status === "open",
  });
  const approvalPolicy = useQuery({
    queryKey: queryKey(context, "quote-approval-policy"),
    queryFn: ({ signal }) => documentsApi.getApprovalPolicy(store.api, context, signal),
    enabled: valid && kind === "quote" && canManage(role) && ["draft", "pending_approval"].includes(query.data?.status ?? ""),
  });
  const action = useResourceAction();
  const lifecycleError = useRef("");
  const lifecycleAction = useResourceAction((error) => { lifecycleError.current = safeMessage(error); });
  const [lifecycle, setLifecycle] = useState<"archive" | "restore" | "delete" | null>(null);
  const [tab, setTab] = useTabParam(DOCUMENT_TABS, "details");
  const [payment, setPayment] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [manualDecisionOpen, setManualDecisionOpen] = useState(false);
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const [internalRejectOpen, setInternalRejectOpen] = useState(false);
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
  const identity = row.reference || (row.status === "draft" ? "Draft" : `${noun} #${id}`);
  const ratesOnly = isRatesOnly(row.kind, row.meta_json);
  const customFields = extraFields(row.meta_json);
  const canEdit = canEditNonRetail(role) && !row.archived_at;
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
    Boolean(row.issued_at) &&
    ["rejected", "changes_requested", "expired"].includes(row.status);
  const canRecordDecision = canManage(role) && canEdit && kind === "quote" && Boolean(row.issued_at) && ["open", "pending_approval", "changes_requested"].includes(row.status);
  const policy = approvalPolicy.data;
  const approvalRequired = policy?.enabled && (currency !== organization.currency || (row.total_minor ?? 0) >= policy.threshold_minor);
  const latestApproval = history.data?.internal_approvals.find((entry) => entry.document_id === id && entry.revision_number === row.revision_number && !entry.invalidated_at);
  const alreadyApproved = latestApproval?.decision === "approved";
  const canReview = kind === "quote" && canManage(role) && !!policy && !!history.data && (role === "owner" || policy.required_role !== "owner") && !alreadyApproved && !row.archived_at && row.is_latest_revision && row.status === "pending_approval";
  const canIssueQuote =
    canManage(role) &&
    !row.archived_at &&
    kind === "quote" &&
    row.is_latest_revision &&
    !!policy && (!approvalRequired || alreadyApproved || role === "owner" || policy.required_role !== "owner") &&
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
  const lifecyclePath = documentPath(kind, row.status, transitions.data?.allowed);
  const visited = new Set((history.data?.transitions ?? []).filter((entry) => entry.document_id === id).flatMap((entry) => [entry.from_status, entry.to_status]));
  const path = lifecyclePath && {
    ...lifecyclePath,
    steps: lifecyclePath.steps.filter((step, index, steps) => index >= steps.findIndex((s) => s.id === row.status) || visited.has(step.id)),
  };
  const changeFeedback = row.status === "changes_requested" && (
    history.data?.responses.find((entry) => entry.document_id === id && entry.revision_number === row.revision_number && entry.decision === "changes_requested" && entry.reason)?.reason ||
    history.data?.transitions.find((entry) => entry.document_id === id && entry.to_status === "changes_requested" && entry.reason)?.reason
  );

  const pdfRow: import("./model").DocumentRow =
    row.kind === "credit_note"
      ? { ...row, kind: "invoice" }
      : { ...row, kind: row.kind };

  async function viewPdf() {
    const owner = abort.current;
    setBrandingWarning("");
    const issued = kind === "quote" ? Boolean(row.issued_at) : kind === "invoice" && !preIssue(row.status);
    const blob =
      issued || (row.storage_key &&
      (row.pdf_reference === undefined || row.pdf_reference === row.reference))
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
  const projectLabel = row.project?.trim() || (row.project_id ? `Project #${row.project_id}` : "");
  const showProject = Boolean(projectLabel);
  const dueDate = kind === "quote" ? (row.quote_expires_at || row.due_date) : row.due_date;
  const hasRetention =
    kind === "invoice" &&
    ((row.retention_amount_minor ?? 0) > 0 ||
      row.retention_amount > 0 ||
      row.retention_status === "released");
  const showRetention = hasRetention;
  const fields: HighlightField[] = [
    {label: "Total", value: ratesOnly ? "Rates only" : money(row.total_minor, row.total), emphasis: true},
    ...(kind === "invoice" ? [{ label: "Balance due", value: money(row.balance_due_minor, row.balance_due) }] : []),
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
              row.project_id && capabilities.projects ? (
                <Link to={`/org/${context.orgId}/projects/${row.project_id}`}>
                  {projectLabel}
                </Link>
              ) : (
                projectLabel
              ),
          },
        ]
      : []),
    { label: "Issue date", value: <DateText value={row.issue_date} /> },
    {
      label: kind === "quote" ? "Valid until" : "Due date",
      value: dueDate ? <DateText value={dueDate} /> : undefined,
    },
    ...(showRetention ? [{ label: "Retention", value: money(row.retention_amount_minor, row.retention_amount) }] : []),
  ];

  const overflow: RowActionItem[] = [];
  const workflow: RowActionItem[] = [];
  const quoteKeys = ["documents", "document", "quote-revisions"];
  if (canReview) workflow.push({
    label: "Approve internally", disabled: action.pending,
    onSelect: () => void action.run(() => documentsApi.internalApprove(store.api, context, id), quoteKeys, "Internal approval recorded."),
  });
  if (canIssueQuote) workflow.push({
    label: "Issue quote", disabled: action.pending, icon: <Send />,
    onSelect: () => void action.run(() => issueQuoteWithPdf(store.api, context, organization, (captured) => store.isCurrent(captured), id), quoteKeys, "Quotation issued."),
  });
  if (canCreateRevision) workflow.push({
    label: "Revise", disabled: action.pending, icon: <GitBranch />,
    onSelect: () => void action.run(async () => {
      const rev = await documentsApi.createRevision(store.api, context, id);
      navigate(`${base}/${rev.id}/edit`);
    }, quoteKeys, "Revision created."),
  });
  if (canRecordPayment) workflow.push({ label: "Record payment", icon: <Plus />, onSelect: () => setPayment(true) });
  if (moves?.primary && !canIssueQuote) workflow.push({
    label: moves.primary.label, onSelect: () => setTarget(moves.primary!.target),
  });
  if (canIssueQuote && moves?.primary && moves.primary.target !== "open") overflow.push({
    label: moves.primary.label, onSelect: () => setTarget(moves.primary!.target),
  });
  const conversionPrimary = kind === "quote" && row.status === "approved" && canEdit && (capabilities.invoices || (capabilities.projects && !row.project_id));
  const successfulDelivery = deliveryTimeline.data?.deliveries.some((delivery) =>
    ["sent", "delivered", "opened"].includes(delivery.status.toLowerCase()),
  );
  const contextualSend = kind === "quote" && canEdit && row.is_latest_revision &&
    row.status === "open" && successfulDelivery !== undefined;
  let primary: RowActionItem | undefined;
  if (!conversionPrimary) {
    if (kind === "quote") {
      if (canReview) primary = workflow.find((item) => item.label === "Approve internally");
      else if (canIssueQuote) primary = workflow.find((item) => item.label === "Issue quote");
      else if (contextualSend) {
        primary = {
          label: successfulDelivery ? "Send follow-up" : "Send quotation",
          icon: <Mail />,
          href: `${base}/${id}/compose-email`,
        };
      } else if (["changes_requested", "rejected", "expired"].includes(row.status) && canCreateRevision) {
        primary = workflow.find((item) => item.label === "Revise");
      }
      if (primary?.onSelect || primary?.href) {
        const index = workflow.indexOf(primary);
        if (index >= 0) workflow.splice(index, 1);
      }
    } else {
      primary = workflow.shift();
    }
  }
  overflow.push(...workflow);
  if (canReopenQuote) overflow.push({
    label: "Reopen", disabled: action.pending,
    onSelect: () => void action.run(() => documentsApi.reopenQuote(store.api, context, id), quoteKeys, "Quotation reopened for approval."),
  });
  if (canManage(role) && canEdit && kind === "quote") {
    if (!["approved", "superseded", "withdrawn"].includes(row.status)) overflow.push({label: "Withdraw", destructive: true, onSelect: () => setWithdrawOpen(true)});
  }
  if (canEdit && kind === "invoice" && !["draft", "open", "pending_approval", "void"].includes(row.status)) overflow.push({
    label: "Issue credit note", icon: <ReceiptText />, onSelect: () => setCreditOpen(true),
  });
  const editVisible = canEdit && kind !== "credit_note" && !quoteIssuedOrDecided && (kind !== "invoice" || preIssue(row.status));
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

  const breakdown: DetailGridItem[] = ratesOnly ? [] : [
    ...(typeof row.subtotal_minor === "number" ? [{ label: "Subtotal", value: <MoneyText currency={currency} minor={row.subtotal_minor} /> }] : []),
    ...(row.discount_amount_minor ? [{ label: "Discount", value: <MoneyText currency={currency} minor={row.discount_amount_minor} /> }] : []),
    ...(typeof row.tax_amount_minor === "number" ? [{ label: "Tax", value: <MoneyText currency={currency} minor={row.tax_amount_minor} /> }] : []),
    ...(row.shipping_charges ? [{ label: "Shipping", value: money(null, row.shipping_charges) }] : []),
    ...(row.adjustment ? [{ label: "Adjustment", value: money(null, row.adjustment) }] : []),
    ...(row.round_off ? [{ label: "Round-off", value: money(null, row.round_off) }] : []),
  ];
  const effectiveBankDetails =
    row.bank_details?.trim() ||
    (kind === "invoice" && preIssue(row.status) && typeof organization.bank_details === "string"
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
  const sourceQuote = row.meta_json.source_quote_id ?? row.meta_json.source_rates_quote_id;
  const sourceQuoteReference = typeof row.meta_json.source_quote_reference === "string"
    ? row.meta_json.source_quote_reference.trim() : "";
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
    ...(row.project_id && modules.includes("projects")
      ? [
          {
            label: `Project: ${projectLabel}`,
            to: `/org/${context.orgId}/projects/${row.project_id}`,
          },
        ]
      : []),
    ...(kind === "invoice" &&
    typeof sourceQuote === "number" &&
    Number.isSafeInteger(sourceQuote) &&
    sourceQuote > 0 &&
    modules.includes("quotes")
      ? [
          {
            label: `Source quote ${sourceQuoteReference || `#${sourceQuote}`}`,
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
      value={tab === "revisions" && kind !== "quote" ? "details" : tab}
      onValueChange={(next) => setTab(next as DocumentTab)}
      style={{ display: "contents" }}
    >
      <RecordPage
        breadcrumbs={
          <Breadcrumbs
            bare
            items={[
              { label: kindPlural(kind), href: base },
              { label: identity },
            ]}
          />
        }
        highlights={
          <HighlightsPanel
            icon={kind === "quote" ? <FileText /> : kind === "credit_note" ? <ReceiptText /> : <Receipt />}
            objectLabel={kind === "quote" ? `${noun} · Rev ${row.revision_number}` : noun}
            title={identity}
            status={
              path?.steps.some((step) => step.id === row.status)
                ? undefined
                : <StatusBadge domain={kind === "credit_note" ? "invoice" : kind} value={row.status} />
            }
            fields={fields}
            actions={
              <>
                {primary && (primary.href ? (
                  <Link
                    className={buttonVariants({ size: "sm" })}
                    to={primary.href}
                  >
                    {primary.icon && <span aria-hidden="true">{primary.icon}</span>}{primary.label}
                  </Link>
                ) : (
                  <Button size="sm" disabled={primary.disabled} onClick={primary.onSelect}>
                    {primary.icon && <span aria-hidden="true">{primary.icon}</span>}{primary.label}
                  </Button>
                ))}
                {kind !== "credit_note" && <DocumentBillingActions row={pdfRow} presentation="detail" />}
                {canReview && <Button variant="secondary" size="sm" onClick={() => setInternalRejectOpen(true)}>Return for changes</Button>}
                {canRecordDecision && <Button variant="secondary" size="sm" onClick={() => setManualDecisionOpen(true)}>Record customer decision</Button>}
                {editVisible && (
                  <Link className={buttonVariants({ variant: primary ? "secondary" : "primary", size: "sm" })} to={`${base}/${id}/edit`}>
                    <Pencil aria-hidden="true" /> Edit
                  </Link>
                )}
                {canEdit && (kind !== "quote" || Boolean(row.issued_at)) && (kind !== "invoice" || !preIssue(row.status)) && !(contextualSend && primary?.href === `${base}/${id}/compose-email`) && (
                  <>
                    <Link className={buttonVariants({variant: primary || conversionPrimary || editVisible ? "secondary" : "primary", size: "sm"})} to={`${base}/${id}/compose-email`}>
                      <Mail aria-hidden="true" /> Send
                    </Link>
                    <Button variant="secondary" size="sm" onClick={() => setShareOpen(true)}>
                      <Link2 aria-hidden="true" />
                      Share
                    </Button>
                  </>
                )}
                <Button
                  variant={canEdit || primary ? "secondary" : "primary"}
                  size="sm"
                  pending={action.pending}
                  // An empty message keeps a successful open silent: the dialog is the feedback.
                  onClick={() => void action.run(viewPdf, [], "")}
                >
                  <FileText aria-hidden="true" />
                  PDF
                </Button>
                <RowActions subject={identity} items={overflow} />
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
            <TabsTrigger value="follow_ups">Activity</TabsTrigger>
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
        {kind === "quote" && tab === "details" && deliveryTimeline.isError && (
          <InlineAlert
            tone="warning"
            action={
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void deliveryTimeline.refetch()}
              >
                Retry
              </Button>
            }
          >
            Delivery history could not be loaded. The existing Send action remains available.
          </InlineAlert>
        )}
        {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
        {approvalPolicy.isError && <InlineAlert tone="warning" action={<Button size="sm" variant="secondary" onClick={() => void approvalPolicy.refetch()}>Retry</Button>}>Could not load quotation approval requirements.</InlineAlert>}
        <TabsContent value="details" className="page-content document-record">
          {changeFeedback && <InlineAlert tone="warning" title="Requested changes">{changeFeedback}</InlineAlert>}
          {ratesOnly && <p className="text-sm text-secondary">Schedule of rates in {currency}. The final amount depends on measured quantities.</p>}
          <RelatedList title="Line items" state={tables.length ? "ready" : "empty"} emptyText="This document has no line items.">
            {tables.map((block, i) => <DocumentTableView key={i} table={block.table} currency={currency} />)}
          </RelatedList>
          {breakdown.length > 0 && <DetailPanel title="Financial breakdown"><DetailGrid items={breakdown} /></DetailPanel>}
          {(row.notes || row.payment_terms) && (
            <DetailPanel title="Terms & notes">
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
            </DetailPanel>
          )}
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
            <RelatedList title="Linked records" count={linked.length} state={linked.length ? "ready" : "empty"} emptyText="No linked records available.">
              <ul>
                {linked.map((item) => (
                  <li key={item.to}>
                    <Link to={item.to}>{item.label}</Link>
                  </li>
                ))}
              </ul>
            </RelatedList>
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
        title={identity}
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
      {internalRejectOpen && <InternalRejectionDialog quoteId={id} close={() => setInternalRejectOpen(false)} />}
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
