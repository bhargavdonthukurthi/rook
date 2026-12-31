import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useCallback,
} from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { queryKey } from "../../auth/session";
import {
  Badge,
  Button,
  IconButton,
  ConfirmDialog,
  DateText,
  Dialog,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  FormErrorSummary,
  InlineAlert,
  StatusBadge,
  statusLabel,
  buttonVariants,
  cn,
} from "../../design-system";
import { FormPage, useBreadcrumbLabel } from "../../layouts";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { canEditNonRetail, canManage } from "../../auth/permissions";
import { ApiError, safeMessage } from "../../api/errors";
import { documentsApi } from "../../api/documents";
import { prepareQuoteForDispatch } from "./quote-dispatch";
import { useClientSearch } from "../../api/record-search";
import {
  browserDraftStorage,
  DraftStore,
  type DraftRecovery,
} from "../../domain/draft-store";
import { readFlutterDraft } from "../../domain/legacy-draft";
import { documentBreakdown, type DocumentDraft } from "../../domain/document";
import { defaultTable, type CustomTable } from "../../domain/custom-table";
import type { TaxRate } from "../../api/resource-schemas";
import {
  documentFormSchema,
  formDefaults,
  formDraft,
  type DocumentForm,
} from "./schemas";
import {
  toDraft,
  documentPayload,
  preIssue,
  duplicateDocument,
  type DocumentRow,
} from "./model";
import { DocumentWorkflow, type SaveResult } from "./workflow";
import { createDocumentPdf } from "./pdf";
import { useInvalidateDocuments, useTransitions } from "./hooks";
import { mapDocumentError } from "./form-errors";
import { EditorFields } from "./editor-fields";
import { DocumentDesignRow } from "./templates/document-design-row";
import { TableImportDialog } from "./table-import-dialog";
import {
  DocumentMetadata,
  DocumentFinancials,
  DocumentTermsAndNotes,
} from "./invoice-summary-panel";
import { formatMoney } from "../../domain/money";
import {
  Lock,
  ArrowLeft,
  CircleDot,
  Eye,
  Copy,
  Check,
  Ellipsis,
} from "lucide-react";

const FIELD_LABELS: Readonly<Record<string, string>> = {
  reference: "Reference",
  clientId: "Saved client",
  projectId: "Linked project",
  project: "Project name",
  clientName: "Client name",
  clientDisplayName: "Display name",
  clientEmail: "Client email",
  clientAddress: "Billing address",
  clientTaxId: "Client tax number",
  salutation: "Attention / salutation",
  subject: "Subject",
  issueDate: "Issue date",
  retentionReleaseDate: "Retention release date",
  retentionPercent: "Retention percent",
  currencyCode: "Currency",
  taxPercent: "Tax rate",
  discountValue: "Discount",
  shippingCharges: "Shipping charges",
  adjustment: "Adjustment",
  roundOff: "Round off",
  paymentTerms: "Payment terms",
  bankDetails: "Bank details",
  notes: "Notes",
  pdfLayout: "PDF layout",
  tableLabel: "Section title",
};
const ITEM_FIELD_LABELS: Readonly<Record<string, string>> = {
  description: "description",
  quantity: "quantity",
  unitPrice: "rate",
  type: "type",
};

/** Human label for a form error path, used by the error summary. */
function errorLabel(path: string, kind: "quote" | "invoice"): string {
  const item = /^items\.(\d+)\.(\w+)$/.exec(path);
  if (item)
    return `Item ${Number(item[1]) + 1} ${ITEM_FIELD_LABELS[item[2]!] ?? item[2]}`;
  if (path === "dueDate")
    return kind === "invoice" ? "Due date" : "Valid until";
  return FIELD_LABELS[path] ?? path;
}

export function DocumentEditor({
  initial,
  current,
  taxes,
  initialClientId,
  clientDefaultDesign,
  onSaved,
  finishAction,
  draftSourceKey,
}: {
  initial: DocumentDraft;
  current?: DocumentRow;
  taxes: TaxRate[];
  initialClientId?: number;
  /** Present for a NEW quote or invoice: its design follows the customer's default template until the person picks a design. */
  clientDefaultDesign?: { startedFromClient: boolean };
  draftSourceKey?: string;
  onSaved?: (row: DocumentRow, ready: boolean) => void;
  finishAction?: { label: string; pending: boolean; onFinish: () => void };
}) {
  const { context, organization, role, modules } = useWorkspace();
  const { store } = useAuth();
  const loadInitialClient = !!initialClientId && !current && modules.includes("clients");
  const initialClient = useClientSearch(loadInitialClient, initialClientId);
  const initialClientPending = loadInitialClient && initialClient.isPending;
  const invalidate = useInvalidateDocuments();
  const [base, setBase] = useState(initial);
  const [version, setVersion] = useState(
    current?.updated_at || current?.created_at || null,
  );
  const [saved, setSaved] = useState(current ?? null);
  const [tables, setTables] = useState<CustomTable[]>([
    initial.customTable ?? defaultTable(),
    ...(initial.additionalTables ?? []),
  ]);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const [failure, setFailure] = useState<SaveResult | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [importing, setImporting] = useState(false);
  const [draftWarning, setDraftWarning] = useState("");
  const [brandingWarning, setBrandingWarning] = useState("");
  const [legacyImport, setLegacyImport] = useState(false);
  const [statusTarget, setStatusTarget] = useState("");
  const [preview, setPreview] = useState<string | null>(null);
  const [barInView, setBarInView] = useState(true);
  const commandBarRef = useRef<HTMLDivElement>(null);
  const urlRef = useRef<string | null>(null);
  const abort = useRef(new AbortController());
  const active = useCallback(
    () => store.isCurrent(context) && !abort.current.signal.aborted,
    [store, context],
  );
  const form = useForm<DocumentForm>({
    resolver: zodResolver(documentFormSchema),
    defaultValues: formDefaults(initial),
  });
  const navigate = useNavigate();
  const approvalPolicy = useQuery({
    queryKey: queryKey(context, "quote-approval-policy"),
    queryFn: ({ signal }) => documentsApi.getApprovalPolicy(store.api, context, signal),
    enabled: initial.kind === "quote" && canManage(role),
  });
  const approvalHistory = useQuery({
    queryKey: queryKey(context, "quote-revisions", saved?.id),
    queryFn: ({ signal }) => documentsApi.listRevisions(store.api, context, saved!.id, signal),
    enabled: initial.kind === "quote" && Boolean(saved?.id) && canManage(role) && approvalPolicy.data?.enabled === true,
  });
  const values = form.watch();
  const transitions = useTransitions(saved?.id ?? null);
  const locked =
    transitions.data?.money_locked ??
    (initial.kind === "invoice" && !preIssue(saved?.status ?? base.status));
  const draftStore = useMemo(
    () =>
      new DraftStore(
        browserDraftStorage(),
        {
          userId: context.userId!,
          orgId: context.orgId!,
          kind: initial.kind,
          documentId: saved?.id ?? null,
          workflowSource: draftSourceKey,
        },
        () => store.isCurrent(context),
      ),
    [context, store, initial.kind, saved?.id, draftSourceKey],
  );
  const [recovery, setRecovery] = useState<DraftRecovery>(() =>
    draftStore.load(version),
  );
  useEffect(() => {
    const owner = new AbortController();
    abort.current = owner;
    return () => {
      owner.abort();
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    };
  }, []);
  const [workflow] = useState(
    () =>
      new DocumentWorkflow({
        save: (d, v) =>
          documentsApi.save(
            store.api,
            context,
            documentPayload(d, v),
            d.id ?? undefined,
          ),
        status: async (row, target) => {
          if (row.kind !== "quote") {
            return documentsApi.status(store.api, context, row.id, target);
          }
          const issued = await prepareQuoteForDispatch(store.api, context, row, organization.currency);
          if (issued.kind !== "quote") throw new Error("Unexpected document kind");
          return { ...issued, kind: "quote" };
        },
        pdf: async (row) => {
          setBrandingWarning("");
          const pdf = await createDocumentPdf(
            organization,
            toDraft(row, organization.currency),
            context,
            (c) => store.isCurrent(c),
            abort.current.signal,
            row,
            undefined,
            (message) => {
              if (active()) setBrandingWarning(message);
            },
          );
          const uploaded = await documentsApi.uploadPdf(store.api, context, row.id, pdf, row.reference);
          if (uploaded.kind === "credit_note") throw new Error("Unexpected document kind");
          return { ...uploaded, kind: uploaded.kind };
        },
        current: active,
      }),
  );
  const composed = useCallback(
    (v: DocumentForm) => {
      return {
        ...formDraft(base, v),
        customTable: tables[0] ?? null,
        additionalTables: tables.slice(1),
      };
    },
    [base, tables],
  );
  const dirty =
    form.formState.isDirty ||
    JSON.stringify(tables) !==
      JSON.stringify([
        base.customTable ?? defaultTable(),
        ...(base.additionalTables ?? []),
      ]);
  useEffect(() => {
    if (!dirty || pending || !active()) return;
    const timer = setTimeout(() => {
      try {
        if (!draftStore.save(composed(form.getValues()), version))
          setDraftWarning(
            "Local draft could not be stored. Server saving is still available.",
          );
      } catch {
        /* Invalid incomplete input remains in the live form. */
      }
    }, 600);
    return () => clearTimeout(timer);
  }, [
    values,
    tables,
    dirty,
    pending,
    draftStore,
    version,
    active,
    composed,
    form,
  ]);
  const adopt = useCallback(
    async (result: SaveResult) => {
      if (!active()) return;
      const row = workflow.saved;
      if (row && result.step !== "save" && result.step !== "inactive") {
        const d = toDraft(row, organization.currency);
        // Saving the active mode must not erase the other live editor mode.
        if (d.isCustomTable)
          d.items = form.getValues("items").map((item) => ({
            ...item,
            quantity: Number(item.quantity),
            unitPrice: Number(item.unitPrice),
            taxRate:
              item.taxRate !== undefined && item.taxRate !== ""
                ? Number(item.taxRate)
                : undefined,
          }));
        else {
          d.customTable = tables[0] ?? null;
          d.additionalTables = tables.slice(1);
        }
        const previousStore = draftStore;
        setSaved(row);
        setBase(d);
        setVersion(row.updated_at || row.created_at || null);
        setTables([
          d.customTable ?? defaultTable(),
          ...(d.additionalTables ?? []),
        ]);
        form.reset(formDefaults(d));
        if (!previousStore.clear())
          setDraftWarning(
            "Saved to the server. Local drafts could not be cleared in this browser.",
          );
        setRecovery((previous) =>
          previous.status === "unavailable" ? previous : { status: "missing" },
        );
        if (active()) onSaved?.(row, result.step === "complete");
        await invalidate(context);
      }
      if (!active()) return;
      if (result.step === "save") mapDocumentError(result.error, form.setError);
      setFailure(result.step === "complete" ? null : result);
      setNotice(
        result.step === "complete"
          ? "Document saved."
          : result.step === "save"
            ? ""
            : `Document saved${row && !preIssue(row.status) ? " and issued" : ""}. ${result.step === "status" ? "Status change" : "PDF creation or upload"} did not finish. Retry only this step.`,
      );
    },
    [
      active,
      workflow,
      organization.currency,
      tables,
      draftStore,
      invalidate,
      context,
      form,
      onSaved,
    ],
  );
  const save = useCallback(
    async (v: DocumentForm, mode: "draft" | "issue" | "changes" | "send" | "share" | "review") => {
      if (pending || !canEditNonRetail(role) || !active()) return;
      setPending(true);
      setNotice("");
      setFailure(null);
      try {
        const draft = composed(v);
        const orgBank =
          typeof organization.bank_details === "string"
            ? organization.bank_details.trim()
            : "";
        const finalizedDraft =
          mode === "issue" &&
          base.kind === "invoice" &&
          !draft.bankDetails.trim() &&
          orgBank
            ? { ...draft, bankDetails: orgBank }
            : draft;
        if (mode !== "draft" && mode !== "changes") {
          const hasLine =
            finalizedDraft.items.some((item) => item.description.trim().length > 0) ||
            tables.some((t) =>
              t.rows.some((r) => r.some((cell) => cell.trim().length > 0)),
            );
          const isRatesOnly =
            base.kind === "quote" && v.quotePricingMode === "rates_only";
          const hasPositiveTotal =
            isRatesOnly || documentBreakdown(finalizedDraft).total > 0;
          if (!hasLine || !hasPositiveTotal) {
            setFailure({
              step: "save",
              error: new Error(
                isRatesOnly
                  ? "Add at least one line item with a description before issuing."
                  : "Add at least one line item with a description and a positive total before issuing.",
              ),
            });
            return;
          }
        }
        const result = await workflow.save(
          mode === "review" ? { ...finalizedDraft, status: "pending_approval" } : finalizedDraft,
          version,
          mode === "send" || mode === "share" || mode === "review" ? "draft" : mode,
          canManage(role),
        );
        await adopt(result);
        if ((mode === "send" || mode === "share") && result.step === "complete" && workflow.saved && active()) {
          void navigate(`/org/${context.orgId}/quotes/${workflow.saved.id}${mode === "send" ? "/compose-email" : ""}`, mode === "share" ? { state: { openShare: true } } : undefined);
        }
      } finally {
        if (active()) setPending(false);
      }
    },
    [pending, adopt, workflow, composed, version, role, active, organization.bank_details, base.kind, navigate, context.orgId],
  );
  async function previewPdf() {
    if (pending) return;
    setPending(true);
    const owner = abort.current;
    setBrandingWarning("");
    try {
      const d = composed(form.getValues());
      const pdf = await createDocumentPdf(
        organization,
        d,
        context,
        (c) => store.isCurrent(c),
        owner.signal,
        undefined,
        undefined,
        (message) => {
          if (active()) setBrandingWarning(message);
        },
      );
      if (!active() || owner.signal.aborted) return;
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      const url = URL.createObjectURL(pdf);
      urlRef.current = url;
      setPreview(url);
    } catch (e) {
      if (active())
        setFailure((previous) =>
          previous && (previous.step === "status" || previous.step === "pdf")
            ? { ...previous, error: e }
            : { step: "save", error: e },
        );
    } finally {
      if (active()) setPending(false);
    }
  }

  let breakdown;
  try {
    breakdown = documentBreakdown(composed(values));
  } catch {
    /* Honest incomplete input state. */
  }
  const pre = preIssue(saved?.status ?? base.status) || (initial.kind === "quote" && !(saved?.issued_at ?? current?.issued_at) && (saved?.status ?? base.status) === "changes_requested");
  const internallyApproved = approvalHistory.data?.internal_approvals.some((entry) => entry.document_id === saved?.id && entry.revision_number === saved?.revision_number && entry.decision === "approved");
  const quoteApprovalRequired = initial.kind === "quote" && (!canManage(role) || (!internallyApproved && (
    approvalPolicy.data?.enabled && (
      (values.currencyCode || base.currencyCode || organization.currency).toUpperCase() !== organization.currency.toUpperCase() ||
      (breakdown?.total ?? 0) >= approvalPolicy.data.threshold_minor
    )
  )));
  const unfinished = failure?.step === "status" || failure?.step === "pdf";

  // The command bar stays static (documented decision); a compact save strip takes over once it scrolls
  // out of view. Without IntersectionObserver (jsdom, very old browsers) the strip simply stays hidden.
  useEffect(() => {
    const bar = commandBarRef.current;
    if (!bar || typeof IntersectionObserver === "undefined") return;
    const header = Number.parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue(
        "--header-height",
      ),
    );
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry) setBarInView(entry.isIntersecting);
      },
      { rootMargin: `-${Number.isFinite(header) ? header : 0}px 0px 0px 0px` },
    );
    observer.observe(bar);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const shortcut = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "s") {
        e.preventDefault();
        if (canEditNonRetail(role) && !pending && !unfinished && !initialClientPending)
          void form.handleSubmit((v) => save(v, pre ? "draft" : "changes"))();
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [form, pending, unfinished, pre, save, role, initialClientPending]);

  const activeCurrency = values.currencyCode || organization.currency || "USD";
  const ratesOnly =
    base.kind === "quote" && values.quotePricingMode === "rates_only";
  // Incomplete input has no breakdown yet: show a zero amount in the document currency and its exponent.
  let formattedTotal = "Rates only";
  if (!ratesOnly) {
    try {
      formattedTotal = formatMoney(breakdown?.total ?? 0, activeCurrency);
    } catch {
      formattedTotal = "Amount unavailable";
    }
  }

  const docTitle = saved
    ? saved.reference ||
      `${base.kind === "invoice" ? "Invoice" : "Quote"} #${saved.id}`
    : `New ${base.kind === "invoice" ? "Invoice" : "Quote"}`;
  useBreadcrumbLabel(saved?.reference || values.reference || null);

  const viewer = !canEditNonRetail(role);
  const controlsDisabled = pending || viewer || unfinished;
  const fieldsLocked = locked || controlsDisabled;
  const statusHint = dirty
    ? "Save your changes before changing the status."
    : unfinished
      ? "Finish the failed step before changing the status."
      : "";

  const statusTargets = saved ? (transitions.data?.allowed ?? []).filter((target) =>
    target !== saved.status && (base.kind !== "quote" || target !== "pending_approval" ||
      (!saved.issued_at && ["draft", "changes_requested"].includes(saved.status) && Boolean(quoteApprovalRequired))),
  ) : [];

  /** Save actions live in the static command bar and its compact scroll companion. */
  const saveActions = (
    <>
      {!viewer && (
        <Button
          type="submit"
          variant={!pre && !finishAction ? "primary" : "secondary"}
          size="sm"
          pending={pending}
          disabled={unfinished || initialClientPending}
        >
          {pre ? "Save draft" : "Save changes"}
        </Button>
      )}
      {initialClientPending && <span role="status" className="text-secondary text-sm">Loading selected client…</span>}
      {finishAction && (
        <Button
          type="button"
          variant="primary"
          size="sm"
          disabled={!saved || dirty || unfinished || pending}
          pending={finishAction.pending}
          onClick={finishAction.onFinish}
        >
          {finishAction.label}
        </Button>
      )}
      {!viewer && pre && (
        <Button
          type="button"
          variant="primary"
          size="sm"
          pending={pending}
          disabled={unfinished || initialClientPending || (initial.kind === "quote" && canManage(role) && (!approvalPolicy.data || (Boolean(saved) && approvalPolicy.data.enabled && (approvalHistory.isPending || approvalHistory.isError))))}
          onClick={initial.kind === "quote"
            ? form.handleSubmit((v) => { void save(v, quoteApprovalRequired ? "review" : "send"); })
            : form.handleSubmit(() => setConfirm(true))}
        >
          <Check aria-hidden="true" />
          <span>
            {initial.kind === "quote" ? quoteApprovalRequired ? "Submit for approval" : saved?.issued_at ? "Save and send" : "Issue and send"
              : canManage(role) ? "Save and issue" : "Submit for approval"}
          </span>
        </Button>
      )}
    </>
  );

  return (
    <FormPage
      title=""
      wide={true}
      saveActions={null}
      unsaved={dirty}
      onSubmit={form.handleSubmit((v) => { if (!initialClientPending) void save(v, pre ? "draft" : "changes"); })}
      actions={null}
    >
      {initial.kind === "quote" && approvalHistory.isError && <InlineAlert tone="warning" action={<Button type="button" variant="secondary" size="sm" onClick={() => void approvalHistory.refetch()}>Try again</Button>}>Could not load internal approval history. Save a draft or retry before continuing.</InlineAlert>}
      {initial.kind === "quote" && approvalPolicy.isError && <InlineAlert tone="error" action={<Button type="button" variant="secondary" size="sm" onClick={() => void approvalPolicy.refetch()}>Try again</Button>}>Could not load quotation approval requirements. You can still save a draft.</InlineAlert>}
      <div className="document-editor-page">
        {/* Static command bar and compact save strip follow the shared editor convention. */}
        <div ref={commandBarRef} className="document-editor-commandbar">
          {/* Left: Back Link & Document Title */}
          <div className="document-editor-command-title">
            <Link
              to={`/org/${context.orgId}/${base.kind === "quote" ? "quotes" : "invoices"}`}
              className={cn(
                buttonVariants({ variant: "ghost", size: "icon-sm" }),
                "icon-button",
              )}
              title="Back to list"
              aria-label={`Back to ${base.kind === "quote" ? "quotes" : "invoices"}`}
            >
              <ArrowLeft aria-hidden="true" />
            </Link>
            <h1>
              {values.reference
                ? `${base.kind === "invoice" ? "Invoice" : "Quote"} ${values.reference}`
                : docTitle}
            </h1>
            {/* Status badge in the heading; lifecycle transitions live under More document actions. */}
            <StatusBadge
              domain={base.kind}
              value={saved?.status ?? base.status}
            />
          </div>

          {/* Live total, secondary tools and save actions. */}
          <div className="document-editor-command-actions">
            <div
              role="group"
              aria-label="Document total"
              className="document-editor-command-total"
            >
              <span className="document-editor-total-label">
                {ratesOnly ? "Pricing" : "Total"}
              </span>
              <span className="document-editor-total-value">
                {formattedTotal}
              </span>
            </div>

            {!viewer && (
              <span
                className="text-xs text-muted-foreground whitespace-nowrap hidden sm:inline"
                role="status"
                aria-live="polite"
              >
                {pending ? "Saving…" : dirty ? "Unsaved changes" : saved ? "Saved" : "Draft"}
              </span>
            )}

            <Button
              type="button"
              variant="ghost"
              size="sm"
              pending={pending}
              onClick={() => void previewPdf()}
            >
              <Eye aria-hidden="true" />
              <span>Preview PDF</span>
            </Button>

            {((!viewer && pre && initial.kind === "quote" && canManage(role) && approvalPolicy.data && !quoteApprovalRequired) ||
              (!draftSourceKey && !locked && !viewer) ||
              (saved &&
                canManage(role) &&
                statusTargets.length > 0)) && (
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <IconButton
                    type="button"
                    variant="ghost"
                    size="sm"
                    label="More document actions"
                  >
                    <Ellipsis aria-hidden="true" />
                  </IconButton>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {!viewer && pre && initial.kind === "quote" && canManage(role) && approvalPolicy.data && !quoteApprovalRequired && (
                    <DropdownMenuItem disabled={pending || unfinished || initialClientPending} onSelect={() => { void form.handleSubmit((v) => save(v, "share"))(); }}>
                      Issue and share link
                    </DropdownMenuItem>
                  )}
                  {saved &&
                    canManage(role) &&
                    (statusTargets
                      .map((s) => (
                        <DropdownMenuItem
                          key={s}
                          disabled={pending || dirty || unfinished}
                          description={statusHint || undefined}
                          onSelect={() => setStatusTarget(s)}
                        >
                          Change status to {statusLabel(base.kind, s)}
                        </DropdownMenuItem>
                      )))}
                  {!draftSourceKey && !locked && !viewer && (
                    <DropdownMenuItem
                      disabled={pending || dirty}
                      description={
                        dirty
                          ? "Save or discard your current changes first."
                          : "Recover a draft left on this device by the Flutter app."
                      }
                      onSelect={() => setLegacyImport(true)}
                    >
                      Import Flutter draft
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}

            {saved && !viewer && !finishAction && (
              <IconButton
                label="Duplicate as new draft"
                type="button"
                variant="secondary"
                size="sm"
                disabled={pending}
                onClick={() => {
                  try {
                    const fresh = duplicateDocument(
                      toDraft(saved, organization.currency),
                    );
                    setBase(fresh);
                    setSaved(null);
                    setVersion(null);
                    setTables([
                      fresh.customTable ?? defaultTable(),
                      ...(fresh.additionalTables ?? []),
                    ]);
                    const currentNotes = form.getValues("notes");
                    const currentTerms = form.getValues("paymentTerms");
                    form.reset({
                      ...formDefaults(fresh),
                      notes: currentNotes,
                      paymentTerms: currentTerms,
                    });
                    setRecovery({ status: "missing" });
                  } catch (error) {
                    setFailure({ step: "save", error });
                  }
                }}
              >
                <Copy aria-hidden="true" />
              </IconButton>
            )}

            {saveActions}
          </div>
        </div>

        {/* Zero-height sticky anchor: the save strip appears here once the command bar is out of view. */}
        <div className="document-editor-savestrip-anchor">
          {!barInView && (
            <div
              className="document-editor-savestrip"
              role="region"
              aria-label="Save strip"
            >
              <div className="document-editor-savestrip-summary">
                <span className="document-editor-total-label">
                  {ratesOnly ? "Pricing" : "Total"}
                </span>
                <span className="document-editor-total-value">
                  {formattedTotal}
                </span>
                {dirty && (
                  <Badge tone="warning">
                    <CircleDot aria-hidden="true" />
                    Unsaved changes
                  </Badge>
                )}
              </div>
              <div className="document-editor-savestrip-actions">
                {saveActions}
              </div>
            </div>
          )}
        </div>

        {/* Locked Status Banner */}
        {locked && (
          <InlineAlert tone="warning">
            <Lock className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              Issued invoice financial amounts are locked. Notes, payment terms
              and PDF options remain editable.
            </span>
          </InlineAlert>
        )}

        {/* After a failed save: every problem with a jump link, plus the field-level messages below. */}
        <FormErrorSummary
          errors={form.formState.errors}
          getLabel={(path) => errorLabel(path, base.kind)}
        />

        {/* Save outcome and recovery banners sit under the command bar, not at the end of a long page. */}
        {notice && <InlineAlert tone="info">{notice}</InlineAlert>}
        {draftWarning && (
          <InlineAlert tone="warning">{draftWarning}</InlineAlert>
        )}
        {brandingWarning && (
          <InlineAlert tone="warning" title="Company logo skipped">
            {brandingWarning}
          </InlineAlert>
        )}
        {failure && (
          <InlineAlert tone="error">
            {failure.error instanceof ApiError && failure.error.status === 409
              ? "This document was changed by someone else. Reload it and compare before saving."
              : safeMessage(failure.error)}
            {unfinished && (
              <Button
                type="button"
                pending={pending}
                onClick={async () => {
                  setPending(true);
                  try {
                    await adopt(await workflow.retry());
                  } finally {
                    if (active()) setPending(false);
                  }
                }}
              >
                {failure.step === "pdf"
                  ? "Retry PDF creation and upload"
                  : "Retry status change"}
              </Button>
            )}
            {failure.error instanceof ApiError &&
              failure.error.status === 409 && (
                <Button
                  type="button"
                  variant="secondary"
                  onClick={async () => {
                    if (!saved) return;
                    setPending(true);
                    try {
                      const row = await documentsApi.get(
                        store.api,
                        context,
                        saved.id,
                      );
                      if (!active()) return;
                      const d = toDraft(row, organization.currency);
                      setSaved(row);
                      setBase(d);
                      setVersion(row.updated_at || row.created_at || null);
                      form.reset(formDefaults(d));
                      setTables([
                        d.customTable ?? defaultTable(),
                        ...(d.additionalTables ?? []),
                      ]);
                      setFailure(null);
                    } catch (e) {
                      if (active()) setFailure({ step: "save", error: e });
                    } finally {
                      if (active()) setPending(false);
                    }
                  }}
                >
                  Reload latest document
                </Button>
              )}
          </InlineAlert>
        )}

        {/* Local Draft Recovery Notification */}
        {recovery &&
          (recovery.status === "ready" || recovery.status === "stale") && (
            <InlineAlert
              tone="warning"
              action={
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      const d = recovery.entry.draft;
                      setBase(d);
                      setVersion(recovery.entry.baseUpdatedAt);
                      setTables([
                        d.customTable ?? defaultTable(),
                        ...(d.additionalTables ?? []),
                      ]);
                      form.reset(formDefaults(initial));
                      for (const [key, value] of Object.entries(
                        formDefaults(d),
                      ))
                        form.setValue(key as keyof DocumentForm, value, {
                          shouldDirty: true,
                        });
                      setRecovery({ status: "missing" });
                    }}
                  >
                    Restore local draft
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      if (!draftStore.clear())
                        setDraftWarning(
                          "The local draft could not be removed.",
                        );
                      else setRecovery({ status: "missing" });
                    }}
                  >
                    Discard
                  </Button>
                </div>
              }
            >
              Local draft saved{" "}
              <DateText value={recovery.entry.savedAt} kind="timestamp" />.{" "}
              {recovery.status === "stale" &&
                "Restoring replaces newer changes; the original version is retained to prevent silent overwrites."}
            </InlineAlert>
          )}

        {recovery?.status === "unavailable" && (
          <InlineAlert tone="warning">
            Local recovery and autosave are unavailable in this browser. Server
            saving is still available.
          </InlineAlert>
        )}
        {recovery?.status === "corrupt" && (
          <InlineAlert tone="warning">
            The local draft could not be read. Server data remains available.
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                draftStore.clear();
                setRecovery({ status: "missing" });
              }}
            >
              Discard unreadable draft
            </Button>
          </InlineAlert>
        )}

        {/* One full-width document flow; Customer & dates lead above Appearance. */}
        <div className="document-editor-workspace document-editor-linear">
          <fieldset
            disabled={controlsDisabled}
            className="document-editor-linear-fields"
          >
            <EditorFields
              form={form}
              locked={fieldsLocked}
              taxes={taxes}
              kind={initial.kind}
              initialClientId={initialClientId}
              tables={tables}
              onTablesChange={setTables}
              currencyCode={activeCurrency}
              includeNotes={false}
              documentDetails={
                <DocumentMetadata
                  form={form}
                  locked={fieldsLocked}
                  kind={initial.kind}
                />
              }
            />
          </fieldset>
          <fieldset
            disabled={controlsDisabled}
            className="document-editor-linear-fields"
          >
            <DocumentFinancials
              form={form}
              locked={fieldsLocked}
              taxes={taxes}
              currencyCode={activeCurrency}
              kind={initial.kind}
              breakdown={breakdown}
            />
            <DocumentTermsAndNotes
              form={form}
              locked={fieldsLocked}
              kind={initial.kind}
              sharedBankDetails={
                typeof organization.bank_details === "string"
                  ? organization.bank_details
                  : ""
              }
            />
          </fieldset>
          <details className="document-editor-appearance">
            <summary className="cursor-pointer text-sm font-medium text-foreground">
              Appearance
              <span className="ml-2 text-xs font-normal text-muted-foreground">
                Template &amp; printed layout
              </span>
            </summary>
            <div className="pt-3">
              <DocumentDesignRow
                form={form}
                kind={base.kind}
                disabled={controlsDisabled}
                readOnly={viewer}
                followClient={saved ? undefined : clientDefaultDesign}
              />
            </div>
          </details>
          {saved?.storage_key && (
            <p className="document-editor-save-receipt">
              <Check aria-hidden="true" />
              Saved PDF available
            </p>
          )}
        </div>
      </div>

      {/* Confirmation Dialog for Issuing Document */}
      <ConfirmDialog
        open={confirm}
        title={canManage(role) ? "Issue document" : "Submit for approval"}
        description={
          canManage(role)
            ? "Save, issue and upload the PDF. Financial fields on issued invoices will be locked."
            : "Save this document as pending approval."
        }
        confirmLabel={canManage(role) ? "Confirm issue" : "Confirm submission"}
        destructive={false}
        onOpenChange={setConfirm}
        onConfirm={async () => {
          await form.handleSubmit((v) => save(v, "issue"))();
          setConfirm(false);
        }}
      />

      {/* Confirmation Dialog for Status Change */}
      <ConfirmDialog
        open={!!statusTarget}
        title={
          statusTarget === "void" ? "Void invoice" : "Change document status"
        }
        description={`Move document to ${statusTarget.replace(/_/g, " ")}? The server verifies this transition.`}
        destructive={statusTarget === "void"}
        confirmLabel="Confirm change"
        onOpenChange={(v) => {
          if (!v) setStatusTarget("");
        }}
        onConfirm={async () => {
          if (!saved) return;
          setPending(true);
          setFailure(null);
          try {
            const updated = await documentsApi.status(
              store.api,
              context,
              saved.id,
              statusTarget,
            );
            if (!store.isCurrent(context)) return;
            setSaved(updated);
            setVersion(updated.updated_at || updated.created_at || null);
            setBase((d) => ({
              ...d,
              status: toDraft(updated, organization.currency).status,
            }));
            setStatusTarget("");
            await invalidate(context);
          } catch (error) {
            if (active()) {
              setFailure({ step: "status", error });
            }
            throw error;
          } finally {
            if (active()) setPending(false);
          }
        }}
      />

      {/* Legacy Import Confirmation Modal */}
      {legacyImport && (
        <ConfirmDialog
          open
          destructive={false}
          title="Import Flutter draft from this device"
          description="Flutter drafts have no account identity. Continue only if this organization and document draft belongs to you. Import replaces any React local draft for this document with a copy under your current account; it does not save to the server. The Flutter original is retained."
          confirmLabel="This draft belongs to me — import"
          onOpenChange={setLegacyImport}
          onConfirm={() => {
            if (!active()) return;
            const result = readFlutterDraft(
              browserDraftStorage(),
              {
                userId: context.userId!,
                orgId: context.orgId!,
                kind: initial.kind,
                documentId: saved?.id ?? null,
              },
              true,
              active,
            );
            if (result.status === "ready") {
              if (
                draftStore.save(
                  result.entry.draft,
                  result.entry.baseUpdatedAt,
                  new Date(result.entry.savedAt),
                )
              ) {
                setRecovery({
                  status:
                    result.entry.baseUpdatedAt === version ? "ready" : "stale",
                  entry: result.entry,
                });
                setDraftWarning("");
              } else
                setDraftWarning(
                  "The Flutter draft could not be copied to local storage. Its original is unchanged.",
                );
            } else if (result.status !== "inactive")
              setDraftWarning(
                result.status === "missing"
                  ? "No matching Flutter draft was found on this device."
                  : "The Flutter draft could not be imported. Its identity, format or storage is unavailable; the original is unchanged.",
              );
            setLegacyImport(false);
          }}
        />
      )}

      {/* Table Import Dialog */}
      {importing && (
        <TableImportDialog
          onImport={(t) => setTables((v) => [...v, t])}
          close={() => setImporting(false)}
        />
      )}

      {/* PDF Preview Modal */}
      <Dialog
        open={!!preview}
        title="Document PDF preview"
        description="Preview of the current document."
        onOpenChange={(open) => {
          if (!open) {
            setPreview(null);
            if (urlRef.current) URL.revokeObjectURL(urlRef.current);
            urlRef.current = null;
          }
        }}
      >
        {preview && (
          <div className="space-y-3">
            <div className="flex justify-end">
              <a
                href={preview}
                download={`${saved?.reference || base.kind}.pdf`}
                className={buttonVariants({ variant: "primary", size: "sm" })}
              >
                <Check aria-hidden="true" />
                <span>Download PDF</span>
              </a>
            </div>
            <iframe
              className="document-editor-preview-frame"
              src={preview}
              title="Document PDF"
            />
          </div>
        )}
      </Dialog>
    </FormPage>
  );
}
