import { savedPostTaxAdjustments } from "./pdf-parts";
import { isRatesOnly } from "../../domain/quote-pricing";
import { formatQuoteRevisionBadge } from "../../domain/quote-revision";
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
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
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
  RecordActions,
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
import { DetailPage, RecordPage, useBreadcrumbLabel } from "../../layouts";
import { UnsavedChangesGuard } from "../../layouts/unsaved-changes";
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
import { currencyScaleMismatch } from "../../domain/money";
import {
  effectiveCurrency,
  currencyConflict,
  savedMinor,
  toDraft,
  preIssue,
} from "./model";
import { PaymentDialog } from "./payment-dialog";
import { ProformaDraftsDialog } from "./proforma-drafts-dialog";
import { DebitNotesDialog } from "./debit-notes-dialog";
import { CustomerCreditsDialog } from "./customer-credits-dialog";
import { PaymentsTable } from "./payments-table";
import { createDocumentPdf, createProformaPreviewPdf } from "./pdf";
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

function InvoiceCreditNotes({ invoiceId }: { invoiceId: number }) {
  const { context } = useWorkspace();
  const { store } = useAuth();
  const query = useInfiniteQuery({
    queryKey: queryKey(context, "documents", "invoice-credit-notes", invoiceId),
    queryFn: ({ pageParam, signal }) => documentsApi.invoiceCreditNotes(store.api, context, invoiceId, pageParam, signal),
    initialPageParam: null as number | null,
    getNextPageParam: (page) => page.next_before ?? undefined,
    retry: false,
  });
  const rows = query.data?.pages.flatMap((page) => page.data) ?? [];
  const state = query.isPending ? "loading" : query.isError && !query.data ? "error" : rows.length ? "ready" : "empty";
  return <RelatedList title="Credit notes" state={state} emptyText="No credit notes linked to this invoice." errorText={safeMessage(query.error)} onRetry={() => void query.refetch()}>
    <ul className="space-y-2">
      {rows.map((note) => <li key={note.id} className="flex flex-wrap items-center gap-2"><Link to={`/org/${context.orgId}/credit-notes/${note.id}`}>{note.reference || `Credit note #${note.id}`}</Link><StatusBadge domain="invoice" value={note.status} />{note.archived_at && <span className="text-xs text-muted-foreground">Archived</span>}</li>)}
    </ul>
    {query.isRefetchError && !query.isFetchNextPageError && <InlineAlert tone="warning" action={<Button type="button" variant="secondary" size="sm" onClick={() => void query.refetch()}>Retry</Button>}>Credit-note history could not be refreshed. The notes already shown may be out of date.</InlineAlert>}
    {query.isFetchNextPageError && <InlineAlert tone="error">Older credit notes could not be loaded. The notes already shown remain available.</InlineAlert>}
    {query.hasNextPage && <Button type="button" variant="secondary" size="sm" pending={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>{query.isFetchNextPageError ? "Retry loading credit notes" : "Load more credit notes"}</Button>}
  </RelatedList>;
}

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
  const EMAIL_SUCCESS_STATUSES = new Set(["sent", "delivered", "opened"]);
  const canCheckEmailHistory =
    valid &&
    canEditNonRetail(role) &&
    ((kind === "quote" &&
      (query.data?.status === "open" || Boolean(query.data?.issued_at))) ||
      (kind === "invoice" &&
        !["draft", "open", "pending_approval", "void"].includes(
          query.data?.status ?? "draft",
        )) ||
      kind === "credit_note");
  const deliveryTimeline = useQuery({
    queryKey: queryKey(context, "doc-timeline", String(id)),
    queryFn: ({ signal }) =>
      communicationsApi.getDocumentTimeline(store.api, context, id, signal),
    enabled: canCheckEmailHistory,
  });
  const approvalPolicy = useQuery({
    queryKey: queryKey(context, "quote-approval-policy"),
    queryFn: ({ signal }) => documentsApi.getApprovalPolicy(store.api, context, signal),
    enabled: valid && kind === "quote" && canManage(role) && ["draft", "pending_approval", "changes_requested"].includes(query.data?.status ?? ""),
  });
  const refreshOnConflict = (error: unknown) => {
    if (error instanceof ApiError && error.status === 409) {
      void transitions.refetch();
      if (kind === "quote") void history.refetch();
    }
  };
  const action = useResourceAction(refreshOnConflict);
  useBreadcrumbLabel(query.data?.kind === kind ? query.data.reference : null);
  const lifecycleError = useRef("");
  const lifecycleAction = useResourceAction((error) => {
    refreshOnConflict(error);
    lifecycleError.current =
      error instanceof ApiError && error.status === 409
        ? `${safeMessage(error)} Refresh the record and review its status before trying again.`
        : safeMessage(error);
  });
  const [lifecycle, setLifecycle] = useState<"archive" | "restore" | "delete" | null>(null);
  const [tab, setTab] = useTabParam(DOCUMENT_TABS, "details");
  const [payment, setPayment] = useState(false);
  const location = useLocation();
  const [shareOpen, setShareOpen] = useState(() => (location.state as { openShare?: unknown } | null)?.openShare === true);
  const [manualDecisionOpen, setManualDecisionOpen] = useState(false);
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const [internalRejectOpen, setInternalRejectOpen] = useState(false);
  const [commercialDirty, setCommercialDirty] = useState(false);
  const [pendingTab, setPendingTab] = useState<DocumentTab | null>(null);
  const [creditOpen, setCreditOpen] = useState(false);
  const [proformasOpen, setProformasOpen] = useState(false);
  const [debitNotesOpen, setDebitNotesOpen] = useState(false);
  const [customerCreditsOpen, setCustomerCreditsOpen] = useState(false);
  const [proformaReference, setProformaReference] = useState("");
  const [target, setTarget] = useState("");
  const [preview, setPreview] = useState<string | null>(null);
  const [previewKind, setPreviewKind] = useState<"document" | "proforma" | "saved-proforma" | "issued-proforma">("document");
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
  if (!query.data)
    return (
      <DocumentStateShell kind={kind} title={noun}>
        <ErrorState
          title={
            query.error instanceof ApiError && query.error.status === 404
              ? `${noun} not found`
              : `Could not load ${noun.toLowerCase()}`
          }
          description={
            query.error instanceof ApiError && query.error.status > 0
              ? `${safeMessage(query.error)} (HTTP ${query.error.status})`
              : safeMessage(query.error)
          }
          onRetry={() => void query.refetch()}
          action={listLink}
        />
      </DocumentStateShell>
    );
  const row = query.data;
  if (row.kind !== kind)
    return (
      <DocumentStateShell kind={kind} title={noun}>
        <ErrorState
          title={`${noun} not found`}
          description="Document kind does not match this route."
          action={listLink}
        />
      </DocumentStateShell>
    );
  const currency = effectiveCurrency(row, organization.currency);
  const scaleMismatch = currencyScaleMismatch(currency);
  const identity = row.reference || (row.status === "draft" ? "Draft" : `${noun} #${id}`);
  const pricingUnknown = row.kind === "quote" && (row.quote_pricing_valid === false || row.quote_pricing_valid === 0);
  const ratesOnly = isRatesOnly(row.kind, row.meta_json);
  const postTaxAdjustments = savedPostTaxAdjustments(row.meta_json);
  const customFields = extraFields(row.meta_json);
  const canEdit = canEditNonRetail(role) && !row.archived_at && !pricingUnknown;
  // Separate action eligibility instead of conflating dispatch, sharing, and PDF viewing.
  const canViewPdf = !pricingUnknown || Boolean(row.issued_at);
  const canManagePortalLink = kind === "credit_note" ? canEdit && row.status === "approved" : canEdit && (kind === "quote"
    ? Boolean(row.issued_at) || Boolean(history.data?.responses.some((entry) => entry.document_id === id))
    : !["draft", "open", "pending_approval", "void"].includes(row.status));
  const canEmailRevision =
    canEdit &&
    (kind !== "quote" ||
      (row.is_latest_revision && !["withdrawn", "superseded"].includes(row.status))) &&
    (kind !== "credit_note" || row.status === "approved");
  const canEmailInvoice = kind === "invoice" && canEmailRevision &&
    !["draft", "open", "pending_approval", "void"].includes(row.status);
  const isEarlierQuoteRevision = kind === "quote" && !row.is_latest_revision;
  const quoteIssuedOrDecided =
    kind === "quote" &&
    (Boolean(row.issued_at) ||
      [
        "approved",
        "rejected",
        "superseded",
        "expired",
      ].includes(row.status));
  const canCreateRevision =
    canEdit &&
    quoteIssuedOrDecided &&
    row.status !== "approved" &&
    row.is_latest_revision;
  const canReopenQuote =
    canManage(role) && !pricingUnknown &&
    !row.archived_at &&
    kind === "quote" && Boolean(row.issued_at) &&
    ["rejected", "changes_requested"].includes(row.status);
  const policy = approvalPolicy.data;
  const missingApprovalTotal = kind === "quote" && policy?.enabled && row.total_minor == null;
  const approvalRequired = policy?.enabled && (ratesOnly || missingApprovalTotal || currency !== organization.currency || (row.total_minor != null && row.total_minor >= policy.threshold_minor));
  const latestApproval = history.data?.internal_approvals.find((entry) => entry.document_id === id && entry.revision_number === row.revision_number && !entry.invalidated_at);
  const alreadyApproved = latestApproval?.decision === "approved";
  const canReview = kind === "quote" && canManage(role) && !pricingUnknown && !missingApprovalTotal && !!policy && !!history.data && (role === "owner" || policy.required_role !== "owner") && !alreadyApproved && !row.archived_at && row.is_latest_revision && row.status === "pending_approval";
  const canIssueQuote =
    canManage(role) &&
    !row.archived_at &&
    kind === "quote" && !pricingUnknown &&
    row.is_latest_revision && !missingApprovalTotal &&
    !!policy && (!approvalRequired || alreadyApproved || role === "owner" || policy.required_role !== "owner") &&
    (["draft", "pending_approval"].includes(row.status) || (!row.issued_at && row.status === "changes_requested"));
  const canRecordPayment =
    canEdit &&
    kind === "invoice" &&
    capabilities.invoicePayments &&
    !!transitions.data?.can_record_payment;
  const canSubmitQuoteForApproval = kind === "quote" && canManage(role) && canEdit &&
    row.is_latest_revision && !row.issued_at && !missingApprovalTotal &&
    ["draft", "changes_requested"].includes(row.status) && Boolean(approvalRequired) && !alreadyApproved;
  const canRecordCustomerDecision = kind === "quote" && canManage(role) && canEdit &&
    Boolean(row.issued_at) && ["open", "changes_requested"].includes(row.status);
  // Allowed moves come from the server; managers only, as before.
  const moves =
    canManage(role) && !row.archived_at && !pricingUnknown && transitions.data
      ? transitionActions(kind, row.status, transitions.data.allowed.filter((target) =>
          kind !== "quote" || target !== "pending_approval" || canSubmitQuoteForApproval,
        ), Boolean(row.debit_note_source_id))
      : undefined;
  const lifecyclePath = documentPath(kind, row.status, transitions.data?.allowed, Boolean(approvalRequired));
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
    const issued = kind === "quote" ? Boolean(row.issued_at) : (kind === "invoice" || kind === "credit_note") && !preIssue(row.status);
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
    setPreviewKind("document");
    setPreview(url);
  }

  async function viewProforma() {
    const owner = abort.current;
    setBrandingWarning("");
    const current = await documentsApi.get(store.api, context, id, owner.signal);
    if (current.kind !== "invoice" || !preIssue(current.status) || current.archived_at) {
      throw new ApiError(409, "Proforma previews are available for active, unissued invoice drafts only.");
    }
    const blob = await createProformaPreviewPdf(
      organization, toDraft(current, organization.currency), context,
      (captured) => store.isCurrent(captured), owner.signal, current, undefined,
      (message) => { if (store.isCurrent(context)) setBrandingWarning(message); },
    );
    if (!store.isCurrent(context) || owner.signal.aborted) return;
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    const url = URL.createObjectURL(blob);
    urlRef.current = url;
    setPreviewKind("proforma");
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
    ((row.retention_amount_minor != null ? row.retention_amount_minor > 0 : row.retention_amount > 0) ||
      row.retention_status === "released");
  const showRetention = hasRetention;
  const fields: HighlightField[] = [
    {label: "Total", value: pricingUnknown ? "Pricing unavailable" : ratesOnly ? "Rates only" : row.total_minor == null ? "Unavailable" : money(row.total_minor, row.total), emphasis: true, kind: "financial"},
    ...(kind === "invoice" ? [{ label: "Balance due", value: row.balance_due_minor == null ? "Unavailable" : money(row.balance_due_minor, row.balance_due), kind: "financial" as const }] : []),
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
      omitWhenEmpty: true,
    },
    ...(showRetention ? [{ label: "Retention", value: money(row.retention_amount_minor, row.retention_amount), kind: "financial" as const }] : []),
  ];

  const overflow: RowActionItem[] = [];
  const workflow: RowActionItem[] = [];
  const quoteKeys = ["documents", "document", "quote-revisions"];
  if (canReview) workflow.push({
    label: "Approve internally", disabled: action.pending,
    onSelect: () => void action.run(() => documentsApi.internalApprove(store.api, context, id), quoteKeys, "Internal approval recorded."),
  });
  if (canReview) overflow.push({
    label: "Reject internally", destructive: true, disabled: action.pending,
    onSelect: () => window.setTimeout(() => setInternalRejectOpen(true), 0),
  });
  const issueQuoteAction: RowActionItem | undefined = canIssueQuote && (!approvalRequired || alreadyApproved) ? {
    label: "Issue quote", disabled: action.pending, icon: <Send />,
    onSelect: () => void action.run(() => issueQuoteWithPdf(store.api, context, organization, (captured) => store.isCurrent(captured), id), quoteKeys, "Quotation issued."),
  } : undefined;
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
  const hasSuccessfulEmail =
    deliveryTimeline.isSuccess &&
    (typeof deliveryTimeline.data.has_sent_email === "boolean"
      ? deliveryTimeline.data.has_sent_email
      : deliveryTimeline.data.deliveries.some((delivery) =>
          EMAIL_SUCCESS_STATUSES.has(delivery.status.toLowerCase()),
        ));
  const emailActionLabel = hasSuccessfulEmail ? "Send again" : "Send email";
  const conversionPrimary = kind === "quote" && row.status === "approved" && canEdit && (capabilities.invoices || (capabilities.projects && !row.project_id));
  let primary: RowActionItem | undefined;
  if (!conversionPrimary) {
    if (kind === "quote") {
      if (canReview) primary = workflow.find((item) => item.label === "Approve internally");
      else if (canSubmitQuoteForApproval && transitions.data?.allowed.includes("pending_approval")) {
        primary = { label: "Submit for approval", disabled: action.pending, onSelect: () => setTarget("pending_approval") };
      } else if (canIssueQuote && (!approvalRequired || alreadyApproved)) {
        primary = { label: "Issue and send", icon: <Mail />, href: `${base}/${id}/compose-email` };
      } else if (row.status === "open" && canRecordCustomerDecision) {
        primary = { label: "Record decision", disabled: action.pending, onSelect: () => setManualDecisionOpen(true) };
      } else if (row.status === "open" && canEmailRevision) {
        primary = { label: emailActionLabel, icon: <Mail />, href: `${base}/${id}/compose-email` };
      } else if (["changes_requested", "rejected", "expired"].includes(row.status) && canCreateRevision) {
        primary = workflow.find((item) => item.label === "Revise");
      }
      if (primary?.onSelect || primary?.href) {
        const index = workflow.indexOf(primary);
        if (index >= 0) workflow.splice(index, 1);
      }
    } else {
      const invoiceNeedsSending = canEmailInvoice && ["approved", "overdue"].includes(row.status) &&
        deliveryTimeline.isSuccess &&
        !hasSuccessfulEmail &&
        !deliveryTimeline.data.follow_ups.some((followUp) => ["call", "whatsapp", "email"].includes(followUp.channel.toLowerCase()));
      primary = invoiceNeedsSending
        ? { label: emailActionLabel, icon: <Mail />, href: `${base}/${id}/compose-email` }
        : workflow.shift();
    }
  }
  if (kind === "invoice" && canRecordPayment && primary?.label !== "Record payment") {
    const paymentAction = workflow.findIndex((item) => item.label === "Record payment");
    if (paymentAction >= 0) workflow.splice(paymentAction, 1);
  }
  overflow.push(...workflow);
  if (canReopenQuote) overflow.push({
    label: "Reopen", disabled: action.pending,
    onSelect: () => void action.run(() => documentsApi.reopenQuote(store.api, context, id), quoteKeys, "Quotation reopened for approval."),
  });
  if (canManage(role) && canEdit && kind === "quote") {
    if (canRecordCustomerDecision && primary?.label !== "Record decision") overflow.push({label: "Record decision", disabled: action.pending, onSelect: () => setManualDecisionOpen(true)});
    if (!["approved", "superseded", "withdrawn"].includes(row.status)) overflow.push({label: "Withdraw", destructive: true, onSelect: () => setWithdrawOpen(true)});
  }
  if (canEdit && kind === "invoice" && !["draft", "open", "pending_approval", "void"].includes(row.status)) overflow.push({
    label: "Issue credit note", icon: <ReceiptText />, onSelect: () => setCreditOpen(true),
  });
  const editVisible = canEdit && kind !== "credit_note" && !quoteIssuedOrDecided && (kind !== "invoice" || preIssue(row.status));
  if (kind === "invoice" && preIssue(row.status) && !row.archived_at) {
    overflow.push({ label: "Preview proforma", icon: <FileText />, disabled: action.pending, onSelect: () => void action.run(viewProforma, [], "") });
  }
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

  const canSendFromToolbar = canEmailInvoice || (kind === "quote" && canEmailRevision && Boolean(row.issued_at));
  // Keep the next step primary and common document actions together in the toolbar.
  const headerOverflow: RowActionItem[] = [
    ...overflow,
    ...(kind === "credit_note" && canEmailRevision && primary?.href !== `${base}/${id}/compose-email`
      ? [{ label: emailActionLabel, icon: <Mail />, href: `${base}/${id}/compose-email` }]
      : []),
  ];
  const breakdown: DetailGridItem[] = ratesOnly || pricingUnknown ? [] : [
    ...(typeof row.subtotal_minor === "number" ? [{ label: "Subtotal", value: <MoneyText currency={currency} minor={row.subtotal_minor} /> }] : []),
    ...(row.discount_amount_minor ? [{ label: "Discount", value: <MoneyText currency={currency} minor={-row.discount_amount_minor} /> }] : []),
    ...(typeof row.tax_amount_minor === "number" ? [{ label: "Tax", value: <MoneyText currency={currency} minor={row.tax_amount_minor} /> }] : []),
    ...postTaxAdjustments.rows.map((entry) => ({ label: entry.label, value: <MoneyText currency={currency} minor={entry.amountMinor} /> })),
    ...((row.shipping_charges_minor != null ? row.shipping_charges_minor !== 0 : row.shipping_charges !== 0)
      ? [{ label: "Shipping", value: money(row.shipping_charges_minor, row.shipping_charges) }] : []),
    ...((row.adjustment_minor != null ? row.adjustment_minor !== 0 : row.adjustment !== 0)
      ? [{ label: "Adjustment", value: money(row.adjustment_minor, row.adjustment) }] : []),
    ...((row.round_off_minor != null ? row.round_off_minor !== 0 : row.round_off !== 0)
      ? [{ label: "Round-off", value: money(row.round_off_minor, row.round_off) }] : []),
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
  const tables = pricingUnknown ? [] : documentPdfSpec(
    organization,
    toDraft(row, organization.currency),
    pdfRow,
  ).blocks.filter((b) => b.type === "table");
  const sourceQuote = row.meta_json.source_quote_id ?? row.meta_json.source_rates_quote_id;
  const sourceQuoteReference = typeof row.meta_json.source_quote_reference === "string"
    ? row.meta_json.source_quote_reference.trim() : "";
  const retentionSource = row.meta_json.retention_release_for_invoice_id;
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
    ...(row.debit_note_source_id ? [{ label: `Original invoice #${row.debit_note_source_id}`, to: `/org/${context.orgId}/invoices/${row.debit_note_source_id}` }] : []),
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
    ...(kind === "invoice" && typeof retentionSource === "number" && Number.isSafeInteger(retentionSource) && retentionSource > 0
      ? [{ label: `Retention source invoice #${retentionSource}`, to: `/org/${context.orgId}/invoices/${retentionSource}` }]
      : []),
    ...(kind === "invoice" && row.retention_release_invoice_id
      ? [{ label: `Retention invoice #${row.retention_release_invoice_id}`, to: `/org/${context.orgId}/invoices/${row.retention_release_invoice_id}` }]
      : []),
    ...(kind === "credit_note" && row.credited_document_id
      ? [
          {
            label: `Original invoice #${row.credited_document_id}`,
            to: `/org/${context.orgId}/invoices/${row.credited_document_id}`,
          },
        ]
      : []),
  ];

  const recordActions = (
    <RecordActions
      primary={primary ? (primary.href ? (
        <Link className={buttonVariants({ size: "sm" })} to={primary.href}>
          {primary.icon && <span aria-hidden="true">{primary.icon}</span>}{primary.label}
        </Link>
      ) : (
        <Button size="sm" disabled={primary.disabled} onClick={primary.onSelect}>
          {primary.icon && <span aria-hidden="true">{primary.icon}</span>}{primary.label}
        </Button>
      )) : conversionPrimary ? <DocumentBillingActions row={pdfRow} presentation="detail" /> : undefined}
      secondary={<>
        {editVisible && <Link className={buttonVariants({ variant: "secondary", size: "sm" })} to={`${base}/${id}/edit`}><Pencil aria-hidden="true" /> Edit</Link>}
        {issueQuoteAction && (
          <Button variant="secondary" size="sm" disabled={issueQuoteAction.disabled} onClick={issueQuoteAction.onSelect}>
            <Send aria-hidden="true" /> Issue quote
          </Button>
        )}
        {canSendFromToolbar && primary?.href !== `${base}/${id}/compose-email` && (
          <Link className={buttonVariants({ variant: "secondary", size: "sm" })} to={`${base}/${id}/compose-email`}>
            <Mail aria-hidden="true" /> {emailActionLabel}
          </Link>
        )}
        {canManagePortalLink && (
          <Button variant="secondary" size="sm" onClick={() => setShareOpen(true)}>
            <Link2 aria-hidden="true" /> Portal link
          </Button>
        )}
        {kind === "invoice" && <Button variant="secondary" size="sm" disabled={action.pending} onClick={() => setProformasOpen(true)}><FileText aria-hidden="true" /> Proformas</Button>}
        {kind === "invoice" && !row.debit_note_source_id && <Button variant="secondary" size="sm" disabled={action.pending} onClick={() => setDebitNotesOpen(true)}><FileText aria-hidden="true" /> Debit notes</Button>}
        {kind === "invoice" && row.client_id && capabilities.invoicePayments && <Button variant="secondary" size="sm" disabled={action.pending} onClick={() => setCustomerCreditsOpen(true)}>Customer advances</Button>}
        {canViewPdf && (
          <Button
            variant="secondary"
            size="sm"
            disabled={action.pending}
            onClick={() => { void action.run(viewPdf, [], ""); }}
          >
            <FileText aria-hidden="true" /> View PDF
          </Button>
        )}
        {kind === "invoice" && canRecordPayment && primary?.label !== "Record payment" && (
          <Button variant="secondary" size="sm" disabled={action.pending} onClick={() => setPayment(true)}>
            <Plus aria-hidden="true" /> Record payment
          </Button>
        )}
        {!pricingUnknown && !conversionPrimary && kind !== "credit_note" && <DocumentBillingActions row={pdfRow} presentation="detail" />}
      </>}
      overflow={<RowActions subject={identity} items={headerOverflow} />}
    />
  );

  return (
    // Radix Tabs needs one root around the tab list (page header slot) and the panels (body).
    <Tabs
      value={tab === "revisions" && kind !== "quote" ? "details" : tab}
      onValueChange={(next) => { if (commercialDirty) setPendingTab(next as DocumentTab); else setTab(next as DocumentTab); }}
      style={{ display: "contents" }}
    >
      <UnsavedChangesGuard unsaved={commercialDirty} ignoreSearchChanges />
      <ConfirmDialog open={pendingTab !== null} title="Discard commercial edits?" description="Your unsaved commercial details will be lost when you change sections." confirmLabel="Discard edits" onOpenChange={(open) => { if (!open) setPendingTab(null); }} onConfirm={() => { if (pendingTab) { setCommercialDirty(false); setTab(pendingTab); setPendingTab(null); } }} />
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
            objectLabel={
              row.debit_note_source_id ? "Debit note" : kind === "quote"
                ? (() => {
                    const revBadge = formatQuoteRevisionBadge(row.revision_number);
                    return revBadge ? `${noun} · ${revBadge}` : noun;
                  })()
                : noun
            }
            title={identity}
            status={
              <StatusBadge
                domain={kind === "credit_note" ? "invoice" : kind}
                value={row.status}
                variant="record"
              />
            }
            fields={fields}
            actions={recordActions}
          />
        }
        path={path && <Path steps={path.steps} currentId={path.currentId} label={`${noun} progress`} />}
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
        {pricingUnknown && <InlineAlert tone="warning">This quotation’s saved pricing mode cannot be read. Financial values and editing are unavailable until an administrator reviews the original data.{row.issued_at ? " You can try opening the saved issued PDF." : ""}</InlineAlert>}
        {!ratesOnly && !pricingUnknown && postTaxAdjustments.invalid && <InlineAlert tone="warning">The saved post-tax adjustment details are unavailable. Review the original document before relying on its financial breakdown.</InlineAlert>}
        {!pricingUnknown && ((!ratesOnly && row.total_minor == null) || (kind === "invoice" && row.balance_due_minor == null)) && <InlineAlert tone="warning">A saved financial amount is unavailable. Review this document's financial data before relying on its totals or outstanding balance.</InlineAlert>}
        {query.isRefetchError && (
          <InlineAlert tone="warning" action={<Button type="button" variant="secondary" size="sm" onClick={() => void query.refetch()}>Retry</Button>}>
            The latest document could not be loaded. The details shown may be out of date; refresh before making changes.
          </InlineAlert>
        )}
        {isEarlierQuoteRevision && (
          <InlineAlert tone="info">
            You’re viewing an earlier version. The customer portal shows the latest issued version.
          </InlineAlert>
        )}
        {scaleMismatch && (
          <InlineAlert tone="warning">
            This document uses {currency} with {scaleMismatch.ledger} decimal places in Rook; the currency standard uses {scaleMismatch.standard}. Review its amounts before sharing or accounting. No conversion has been made.
          </InlineAlert>
        )}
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
        {kind === "quote" && ratesOnly && policy?.enabled && !row.issued_at && <InlineAlert tone="info">This rates-only quotation needs internal approval because it has no fixed total to compare with the approval threshold.</InlineAlert>}
        {missingApprovalTotal && <InlineAlert tone="warning">The saved quotation total is unavailable. Review its amounts before approval or issue; if it is a draft, open and save it again.</InlineAlert>}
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
            <details className="record-disclosure">
              <summary>Commercial details & follow-up{row.next_follow_up_at ? ` · ${row.next_follow_up_at.slice(0, 10)}` : ""}</summary>
              <QuoteCommercialPanel key={row.id} quote={row} canEdit={canEdit} onDirtyChange={setCommercialDirty} />
            </details>
          )}
        </TabsContent>
        <TabsContent value="follow_ups" className="page-content document-record">
          <DocumentActivityTimelinePanel documentId={id} documentKind={kind} canEdit={canEdit} nextFollowUpAt={row.next_follow_up_at ?? ""} followUpRevision={row.follow_up_revision} />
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
            {kind === "invoice" && <InvoiceCreditNotes invoiceId={id} />}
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
      {proformasOpen && row.kind === "invoice" && <ProformaDraftsDialog invoice={row} canEdit={canEdit} canManage={canManage(role)} close={() => setProformasOpen(false)} onPreview={(blob, reference, issued) => {
        if (urlRef.current) URL.revokeObjectURL(urlRef.current);
        const url = URL.createObjectURL(blob);
        urlRef.current = url;
        setProformaReference(reference);
        setProformasOpen(false);
        window.setTimeout(() => { if (store.isCurrent(context) && !abort.current.signal.aborted) { setPreviewKind(issued ? "issued-proforma" : "saved-proforma"); setPreview(url); } }, 0);
      }} />}
      {debitNotesOpen && row.kind === "invoice" && <DebitNotesDialog invoice={row} canEdit={canEdit} close={() => setDebitNotesOpen(false)} />}
      {customerCreditsOpen && row.client_id && <CustomerCreditsDialog defaultClientId={row.client_id} close={() => setCustomerCreditsOpen(false)} />}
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
        allowPaymentOption={false}
        prepareMessage={kind === "quote" && !row.issued_at ? "The quotation is issued only when you create a link. Internal approval requirements still apply." : undefined}
        beforeCreate={kind === "quote" ? async () => {
          if (!store.isCurrent(context)) throw new ApiError(409, "Workspace changed. Open the record again.");
          const fresh = await documentsApi.getAny(store.api, context, id);
          if (fresh.kind !== "quote" || fresh.archived_at || ["withdrawn", "superseded"].includes(fresh.status)) {
            throw new ApiError(409, "This quotation revision is not available to share.");
          }
          // Issued revisions share a family link; the server resolves its published content.
          // An earlier unissued draft must never be issued as a side effect of sharing.
          if (!fresh.is_latest_revision && !fresh.issued_at) {
            throw new ApiError(409, "Open the latest quotation revision to issue it and create a portal link.");
          }
          if (!fresh.issued_at && ["draft", "pending_approval", "changes_requested"].includes(fresh.status)) {
            await issueQuoteWithPdf(store.api, context, organization, (captured) => store.isCurrent(captured), fresh.id);
          }
          if (!store.isCurrent(context)) throw new ApiError(409, "Workspace changed. Open the record again.");
        } : undefined}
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
      {internalRejectOpen && canReview && <ConfirmDialog
        open title="Reject internal approval?"
        description="Return this quotation for correction using the existing approval workflow. This records an internal review, not a customer decision."
        confirmLabel="Reject internally" destructive
        onOpenChange={setInternalRejectOpen}
        onConfirm={async () => {
          lifecycleError.current = "";
          const ok = await lifecycleAction.run(() => documentsApi.internalReject(store.api, context, id), quoteKeys, "Internal rejection recorded.");
          if (!ok) throw new Error(lifecycleError.current || "Could not record the internal rejection.");
          setInternalRejectOpen(false);
        }}
      />}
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
        title={previewKind === "document" ? "Saved PDF" : previewKind === "issued-proforma" ? "Issued proforma" : "Proforma preview"}
        description={previewKind === "issued-proforma" ? "The saved issued proforma PDF. This is not an issued invoice." : previewKind === "saved-proforma" ? "Saved draft snapshot rendered with current organization branding. This is not an issued invoice." : previewKind === "proforma" ? "Preview from the saved invoice draft, using the standard layout. This does not create a separate proforma or issue an invoice." : "Document PDF from the current workspace."}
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
            <a href={preview} download={`${(previewKind === "saved-proforma" || previewKind === "issued-proforma") ? proformaReference : previewKind === "proforma" ? "proforma-preview" : (row.reference || "draft")}.pdf`}>
              {previewKind === "document" ? "Download document PDF" : "Download proforma preview"}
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
