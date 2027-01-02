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
import { orgCalendarDate } from "../../domain/dates";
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
import { useClientSearch } from "../../api/record-search";
import {
  browserDraftStorage,
  DraftStore,
  type DraftRecovery,
  type DraftRawInput,
} from "../../domain/draft-store";
import { readFlutterDraft } from "../../domain/legacy-draft";
import { documentBreakdown, type DocumentDraft } from "../../domain/document";
import { defaultTable, tableAmountIssue, type CustomTable } from "../../domain/custom-table";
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
import { useWriteKey } from "../../api/idempotency";
import { issueInvoiceWithPdf } from "./issue-invoice";
import { createDocumentIssuePdf, createDocumentPdf, createProformaPreviewPdf } from "./pdf";
import { useInvalidateDocuments, useTransitions } from "./hooks";
import { mapDocumentError } from "./form-errors";
import { EditorFields } from "./editor-fields";
import { DocumentDesignRow } from "./templates/document-design-row";
import { TableImportDialog } from "./table-import-dialog";
import { ProformaDraftsDialog } from "./proforma-drafts-dialog";
import {
  DocumentMetadata,
  DocumentFinancials,
  DocumentTermsAndNotes,
} from "./invoice-summary-panel";
import { formatMoney, normalizeCurrency } from "../../domain/money";
import { dateOnlySchema } from "../../domain/dates";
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
  quotePricingMode: "Quote pricing",
  postTaxAdjustments: "Post-tax adjustments",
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
  discountPercent: "discount",
  taxRate: "tax rate",
};

function invalidTableMessage(tables: CustomTable[]): string | null {
  for (const [index, table] of tables.entries()) {
    const issue = tableAmountIssue(table);
    if (issue) return issue.row === 0
      ? `Check the numeric column settings in table ${index + 1}.`
      : `Enter a valid number in table ${index + 1}, row ${issue.row}, column ${issue.column}.`;
  }
  return null;
}

/** Human label for a form error path, used by the error summary. */
function errorLabel(path: string, kind: "quote" | "invoice"): string {
  const postTax = /^postTaxAdjustments\.(\d+)\.(\w+)$/.exec(path);
  if (postTax) return `Post-tax adjustment ${Number(postTax[1]) + 1} ${postTax[2]}`;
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
  initialNotice,
  refreshWarning,
  onRetryRefresh,
}: {
  initial: DocumentDraft;
  current?: DocumentRow;
  taxes: TaxRate[];
  initialClientId?: number;
  /** Present for a NEW quote or invoice: its design follows the customer's default template until the person picks a design. */
  clientDefaultDesign?: { startedFromClient: boolean };
  draftSourceKey?: string;
  initialNotice?: string;
  refreshWarning?: string;
  onRetryRefresh?: () => void;
  onSaved?: (row: DocumentRow, ready: boolean) => void;
  finishAction?: { label: string; pending: boolean; onFinish: () => void };
}) {
  const { context, organization, role, modules } = useWorkspace();
  const { store } = useAuth();
  const loadInitialClient = !!initialClientId && !current && modules.includes("clients");
  const initialClient = useClientSearch(loadInitialClient, initialClientId);
  const initialClientPending = loadInitialClient && initialClient.isPending;
  const invalidate = useInvalidateDocuments();
  const creationKey = useWriteKey(`document:${context.userId}:${context.orgId}:${initial.kind}:${draftSourceKey ?? "new"}`);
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
  const [notice, setNotice] = useState(initialNotice ?? "");
  const [failure, setFailure] = useState<SaveResult | null>(null);
  const [editorIssue, setEditorIssue] = useState("");
  const [previewError, setPreviewError] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [confirmReload, setConfirmReload] = useState(false);
  const [importing, setImporting] = useState(false);
  const [draftWarning, setDraftWarning] = useState("");
  const [suspendLocalRecovery, setSuspendLocalRecovery] = useState(false);
  const [brandingWarning, setBrandingWarning] = useState("");
  const [legacyImport, setLegacyImport] = useState(false);
  const [statusTarget, setStatusTarget] = useState("");
  const [preview, setPreview] = useState<string | null>(null);
  const [previewKind, setPreviewKind] = useState<"document" | "proforma" | "saved-proforma" | "issued-proforma">("document");
  const [proformasOpen, setProformasOpen] = useState(false);
  const [proformaReference, setProformaReference] = useState("");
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
  const recordLocked = Boolean(saved && (
    initial.kind === "quote"
      ? saved.issued_at || ["approved", "rejected", "superseded", "expired"].includes(saved.status)
      : !preIssue(saved.status)
  ));
  const locked =
    recordLocked || (transitions.data?.money_locked ??
    (initial.kind === "invoice" && !preIssue(saved?.status ?? base.status)));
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
  // Preserve an existing device draft until the owner explicitly restores or discards it.
  const recoveryPending = recovery.status === "ready" || recovery.status === "stale" || recovery.status === "corrupt";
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
        save: async (d, v) => {
          const result = await documentsApi.save(
            store.api,
            context,
            documentPayload(d, v),
            d.id ?? undefined,
            d.id === null ? creationKey.key() : undefined,
          );
          if (d.id === null) creationKey.renew();
          return result;
        },
        status: async (row, target) => {
          if (row.kind === "quote" && target === "approved") {
            const issued = await documentsApi.issueQuote(store.api, context, row.id);
            if (issued.kind !== "quote") throw new Error("Unexpected document kind");
            return { ...issued, kind: "quote" as const };
          }
          if (row.kind === "invoice" && target === "approved") {
            const current = await documentsApi.get(store.api, context, row.id);
            if (current.kind === "invoice" && ["approved", "overdue", "partially_paid", "paid", "paid_retention"].includes(current.status)) return current;
          }
          return documentsApi.status(store.api, context, row.id, target);
        },
        pdf: async (row) => {
          setBrandingWarning("");
          if (!row.reference.trim() || (row.kind === "invoice" && preIssue(row.status))) {
            const prepared = await documentsApi.prepareReference(store.api, context, row.id);
            if (prepared.kind === "credit_note" || prepared.kind !== row.kind) throw new Error("Unexpected document kind");
            row = { ...prepared, kind: prepared.kind };
          }
          const pdf = await createDocumentIssuePdf(
            row.kind === "invoice" && preIssue(row.status)
              ? { ...organization, bank_details: row.bank_details }
              : organization,
            row.kind === "quote"
              ? { ...toDraft(row, organization.currency), status: "open" }
              : preIssue(row.status)
                ? { ...toDraft(row, organization.currency), status: "approved" }
                : toDraft(row, organization.currency),
            context,
            (c) => store.isCurrent(c),
            abort.current.signal,
            row,
            undefined,
            (message) => {
              if (active()) setBrandingWarning(message);
            },
          );
          const uploaded = await documentsApi.uploadPdf(store.api, context, row.id, pdf, row.reference, row.updated_at ?? row.created_at, row.content_revision);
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
    if (!dirty || pending || recoveryPending || suspendLocalRecovery || !active()) return;
    const timer = setTimeout(() => {
      try {
        const current = form.getValues();
        const raw: DraftRawInput = {
          issueDate: current.issueDate, dueDate: current.dueDate, retentionReleaseDate: current.retentionReleaseDate,
          currencyCode: current.currencyCode, taxPercent: current.taxPercent, retentionPercent: current.retentionPercent,
          discountValue: current.discountValue, shippingCharges: current.shippingCharges, adjustment: current.adjustment,
          roundOff: current.roundOff, postTaxAdjustments: current.postTaxAdjustments, items: current.items.map(({ quantity, unitPrice, taxRate, discountPercent }) => ({ quantity, unitPrice, taxRate, discountPercent })),
        };
        const finite = (value: string, fallback: string) => value.trim() && Number.isFinite(Number(value)) ? value : fallback;
        const bounded = (value: string | undefined, precision = false) => {
          if (value === undefined || value === "") return "";
          const n = Number(value);
          return Number.isFinite(n) && n >= 0 && n <= 100 && (!precision || Math.abs(n * 1000 - Math.round(n * 1000)) < 1e-7) ? value : "";
        };
        const safe = {
          ...current,
          issueDate: dateOnlySchema.safeParse(current.issueDate).success ? current.issueDate : base.issueDate,
          dueDate: !current.dueDate || dateOnlySchema.safeParse(current.dueDate).success ? current.dueDate : "",
          retentionReleaseDate: !current.retentionReleaseDate || dateOnlySchema.safeParse(current.retentionReleaseDate).success ? current.retentionReleaseDate : "",
          currencyCode: normalizeCurrency(current.currencyCode) || base.currencyCode,
          taxPercent: finite(current.taxPercent, "0"), retentionPercent: finite(current.retentionPercent, "0"),
          discountValue: finite(current.discountValue, "0"), shippingCharges: finite(current.shippingCharges, "0"),
          adjustment: finite(current.adjustment, "0"), roundOff: finite(current.roundOff, "0"),
          postTaxAdjustments: current.postTaxAdjustments.map((row) => ({ ...row, value: finite(row.value, "0") })),
          items: current.items.map((item) => ({ ...item, quantity: finite(item.quantity, "1"), unitPrice: finite(item.unitPrice, "0"), taxRate: bounded(item.taxRate), discountPercent: bounded(item.discountPercent, true) })),
        };
        if (!draftStore.save(composed(safe), version, new Date(), raw)) {
          setDraftWarning("Local recovery could not store this draft. Keep this page open and save when ready.");
        } else {
          setDraftWarning("");
        }
      } catch {
        setDraftWarning("Local recovery could not save these entries. Your current entries remain in the editor.");
      }
    }, 600);
    return () => clearTimeout(timer);
  }, [
    values,
    tables,
    dirty,
    pending,
    recoveryPending,
    suspendLocalRecovery,
    draftStore,
    version,
    active,
    composed,
    form,
    base,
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
            discountPercent:
              item.discountPercent !== undefined && item.discountPercent !== ""
                ? Number(item.discountPercent)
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
        if (suspendLocalRecovery) {
          setDraftWarning("Saved to the server. Device recovery remains off and the unreadable device draft was left unchanged.");
        } else if (!previousStore.clear()) {
          setDraftWarning(
            "Saved to the server. Local drafts could not be cleared in this browser.",
          );
        }
        setRecovery((previous) =>
          previous.status === "unavailable" ? previous : { status: "missing" },
        );
        if (active()) onSaved?.(row, result.step === "complete");
        // Refresh is best-effort: the server write already succeeded and must not be
        // reported as a failed save if a subsequent query cannot refresh.
        void invalidate(context).catch(() => undefined);
      }
      if (!active()) return;
      if (result.step === "save") mapDocumentError(result.error, form.setError);
      setFailure(result.step === "complete" ? null : result);
      setNotice(
        result.step === "complete"
          ? "Document saved."
          : result.step === "save"
            ? ""
          : `Document saved${row && (row.kind === "quote" ? Boolean(row.issued_at) : !preIssue(row.status)) ? " and issued" : ""}. ${result.step === "status" ? "Status change" : "PDF creation or upload"} did not finish. Retry only this step.`,
      );
    },
    [
      active,
      workflow,
      organization.currency,
      tables,
      draftStore,
      suspendLocalRecovery,
      invalidate,
      context,
      form,
      onSaved,
    ],
  );
  const save = useCallback(
    async (v: DocumentForm, mode: "draft" | "issue" | "changes" | "send" | "share" | "review") => {
      if (pending || recoveryPending || recordLocked || !canEditNonRetail(role) || !active()) return;
      const invalidTable = v.isCustomTable ? invalidTableMessage(tables) : null;
      if (invalidTable) {
        setEditorIssue(invalidTable);
        return;
      }
      setEditorIssue("");
      // Do not rewrite an unchanged approved draft: saving invalidates its approval.
      if ((mode === "send" || mode === "share") && saved && !dirty) {
        void navigate(`/org/${context.orgId}/quotes/${saved.id}${mode === "send" ? "/compose-email" : ""}`, mode === "share" ? { state: { openShare: true } } : undefined);
        return;
      }
      setPending(true);
      setNotice("");
      setFailure(null);
      try {
        const draft = composed(v);
        if (v.postTaxAdjustments.length > 0) {
          try { documentBreakdown(draft); }
          catch {
            setEditorIssue("Check the post-tax adjustments and document amounts. Values must use the currency precision and remain within supported limits.");
            return;
          }
        }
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
          // Only the active format is issued; retained alternate-format data
          // cannot satisfy the issued document's line-item requirement.
          const hasLine = finalizedDraft.isCustomTable
            ? tables.some((t) => t.rows.some((r) => r.some((cell) => { const value = cell.trim(); return value !== "" && value !== "<<" && value !== "^^"; })))
            : finalizedDraft.items.some((item) => item.description.trim().length > 0);
          const isRatesOnly =
            base.kind === "quote" && v.quotePricingMode === "rates_only";
          let hasPositiveTotal = isRatesOnly;
          if (!isRatesOnly) {
            try { hasPositiveTotal = documentBreakdown(finalizedDraft).total > 0; }
            catch (error) {
              setFailure({ step: "save", error });
              return;
            }
          }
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
    [pending, recoveryPending, recordLocked, adopt, workflow, composed, version, role, active, organization.bank_details, base.kind, tables, navigate, context.orgId, saved, dirty],
  );
  async function previewPdf(kind: "document" | "proforma" = "document") {
    if (pending) return;
    setPreviewError("");
    const issued = saved && (saved.kind === "quote" ? Boolean(saved.issued_at) : !preIssue(saved.status));
    if (!issued) {
      const invalidTable = form.getValues("isCustomTable") ? invalidTableMessage(tables) : null;
      if (invalidTable) {
        setPreviewError(invalidTable);
        return;
      }
      if (!(await form.trigger(undefined, { shouldFocus: true }))) {
        if (!active()) return;
        setPreviewError("Fix the highlighted fields before previewing this document.");
        return;
      }
    }
    if (!active()) return;
    setPending(true);
    const owner = abort.current;
    setBrandingWarning("");
    try {
      let pdf: Blob;
      if (kind === "proforma" && (base.kind !== "invoice" || issued || recordLocked)) {
        throw new Error("A proforma preview is available only for an unissued invoice draft.");
      }
      if (saved && issued) {
        // Issued documents must be previewed from the retained snapshot, never today's organization details.
        pdf = await documentsApi.downloadPdf(store.api, context, saved.id, owner.signal);
      } else {
        const d = composed(form.getValues());
        const render = kind === "proforma" ? createProformaPreviewPdf : createDocumentPdf;
        pdf = await render(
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
      }
      if (!active() || owner.signal.aborted) return;
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      const url = URL.createObjectURL(pdf);
      urlRef.current = url;
      setPreviewKind(kind);
      setPreview(url);
    } catch (e) {
      if (active()) setPreviewError(safeMessage(e));
    } finally {
      if (active()) setPending(false);
    }
  }

  let breakdown;
  try {
    const numericValues = [values.taxPercent, values.retentionPercent, values.discountValue, values.shippingCharges, values.adjustment, values.roundOff, ...values.postTaxAdjustments.map((row) => row.value)];
    if (!values.isCustomTable)
      for (const item of values.items) {
        if (item.type !== "descriptionOnly") numericValues.push(item.unitPrice);
        if (item.type === "standard") numericValues.push(item.quantity);
      }
    if ((!values.isCustomTable || !invalidTableMessage(tables)) && numericValues.every((value) => value.trim() !== "" && Number.isFinite(Number(value))))
      breakdown = documentBreakdown(composed(values));
  } catch {
    /* Honest incomplete input state. */
  }
  const pre = !recordLocked && (preIssue(saved?.status ?? base.status) || (initial.kind === "quote" && !(saved?.issued_at ?? current?.issued_at) && (saved?.status ?? base.status) === "changes_requested"));
  const latestApproval = approvalHistory.data?.internal_approvals.find((entry) => entry.document_id === saved?.id && entry.revision_number === saved?.revision_number && !entry.invalidated_at);
  const internallyApproved = !dirty && latestApproval?.decision === "approved";
  const quoteApprovalRequired = initial.kind === "quote" && (!canManage(role) || (!internallyApproved && (
    approvalPolicy.data?.enabled && (
      values.quotePricingMode === "rates_only" || !breakdown ||
      (values.currencyCode || base.currencyCode || organization.currency).toUpperCase() !== organization.currency.toUpperCase() ||
      breakdown.total >= approvalPolicy.data.threshold_minor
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
        if (canEditNonRetail(role) && !recordLocked && !pending && !unfinished && !initialClientPending)
          void form.handleSubmit((v) => save(v, pre ? "draft" : "changes"))();
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [form, pending, unfinished, pre, save, role, initialClientPending, recordLocked]);

  const activeCurrency = values.currencyCode || organization.currency || "USD";
  const ratesOnly =
    base.kind === "quote" && values.quotePricingMode === "rates_only";
  // Incomplete input has no trustworthy breakdown; never present it as a zero total.
  let formattedTotal = "Rates only";
  if (!ratesOnly) {
    try {
      formattedTotal = breakdown ? formatMoney(breakdown.total, activeCurrency) : "Complete item details";
    } catch {
      formattedTotal = "Amount unavailable";
    }
  }

  const debitNote = Boolean(saved?.debit_note_source_id);
  const docTitle = saved
    ? saved.reference ||
      `${base.kind === "invoice" ? "Invoice" : "Quote"} #${saved.id}`
    : `New ${base.kind === "invoice" ? "Invoice" : "Quote"}`;
  useBreadcrumbLabel(saved?.reference || values.reference || null);

  const viewer = !canEditNonRetail(role);
  const controlsDisabled = pending || viewer || unfinished || recoveryPending;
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
      {!viewer && !recordLocked && (
        <Button
          type="submit"
          variant={!pre && !finishAction ? "primary" : "secondary"}
          size="sm"
          pending={pending}
          disabled={unfinished || initialClientPending || recoveryPending}
        >
          {pre ? "Save draft" : "Save changes"}
        </Button>
      )}
      {saved && recordLocked && <Link className={buttonVariants({ variant: "secondary", size: "sm" })} to={`/org/${context.orgId}/${saved.kind === "quote" ? "quotes" : "invoices"}/${saved.id}`}>View {saved.kind === "quote" ? "quotation" : "invoice"}</Link>}
      {initialClientPending && <span role="status" className="text-secondary text-sm">Loading selected client…</span>}
      {finishAction && (
        <Button
          type="button"
          variant="primary"
          size="sm"
          disabled={!saved || dirty || unfinished || pending || recoveryPending}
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
          disabled={unfinished || initialClientPending || recoveryPending || (initial.kind === "quote" && canManage(role) && (!approvalPolicy.data || (Boolean(saved) && approvalPolicy.data.enabled && (approvalHistory.isPending || approvalHistory.isError))))}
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
      onSubmit={form.handleSubmit((v) => { if (!initialClientPending && !recordLocked) void save(v, pre ? "draft" : "changes"); })}
      actions={null}
    >
      {refreshWarning && <InlineAlert tone="warning" action={onRetryRefresh ? <Button type="button" variant="secondary" size="sm" onClick={onRetryRefresh}>Retry</Button> : undefined}>{refreshWarning}</InlineAlert>}
      {debitNote && <InlineAlert tone="info">This debit note is an additional charge for the original invoice. Its customer, currency, number and document type must stay linked to that invoice. Its PDF uses the standard layout so the debit-note heading is retained.</InlineAlert>}
      {initial.kind === "quote" && approvalHistory.isError && <InlineAlert tone="warning" action={<Button type="button" variant="secondary" size="sm" onClick={() => void approvalHistory.refetch()}>Try again</Button>}>Could not load internal approval history. Save a draft or retry before continuing.</InlineAlert>}
      {initial.kind === "quote" && approvalPolicy.data?.enabled && values.quotePricingMode === "rates_only" && !recordLocked && <InlineAlert tone="info">Rates-only quotations require internal approval when this policy is enabled because they have no fixed total to compare with the threshold.</InlineAlert>}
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
                ? `${debitNote ? "Debit note" : base.kind === "invoice" ? "Invoice" : "Quote"} ${values.reference}`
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

            {((pre && initial.kind === "invoice") || (!viewer && pre && initial.kind === "quote" && canManage(role) && approvalPolicy.data && !quoteApprovalRequired) ||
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
                  {pre && initial.kind === "invoice" && (
                    <DropdownMenuItem disabled={pending || initialClientPending} onSelect={() => { void form.handleSubmit(() => previewPdf("proforma"))(); }}>
                      Preview proforma
                    </DropdownMenuItem>
                  )}
                  {pre && initial.kind === "invoice" && (
                    <DropdownMenuItem disabled={!saved || dirty || pending || recoveryPending} description={!saved ? "Save the invoice draft first." : dirty ? "Save your changes first." : undefined} onSelect={() => window.setTimeout(() => setProformasOpen(true), 0)}>
                      Manage proformas
                    </DropdownMenuItem>
                  )}
                  {!viewer && pre && initial.kind === "quote" && canManage(role) && approvalPolicy.data && !quoteApprovalRequired && (
                    <DropdownMenuItem disabled={pending || unfinished || initialClientPending || recoveryPending} onSelect={() => { void form.handleSubmit((v) => save(v, "share"))(); }}>
                      Issue and share link
                    </DropdownMenuItem>
                  )}
                  {saved &&
                    canManage(role) &&
                    (statusTargets
                      .map((s) => (
                        <DropdownMenuItem
                          key={s}
                          disabled={pending || dirty || unfinished || recoveryPending}
                          description={recoveryPending ? "Restore or discard the device draft first." : statusHint || undefined}
                          onSelect={() => setStatusTarget(s)}
                        >
                          Change status to {statusLabel(base.kind, s)}
                        </DropdownMenuItem>
                      )))}
                  {!draftSourceKey && !locked && !viewer && (
                    <DropdownMenuItem
                      disabled={pending || dirty || recoveryPending || suspendLocalRecovery}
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
                disabled={pending || dirty || unfinished || recoveryPending}
                title={recoveryPending ? "Restore or discard the device draft first" : dirty ? "Save or discard changes before duplicating" : undefined}
                onClick={() => {
                  try {
                    if (!active()) return;
                    if (!suspendLocalRecovery) {
                      const targetStore = new DraftStore(browserDraftStorage(), {
                        userId: context.userId!,
                        orgId: context.orgId!,
                        kind: initial.kind,
                        documentId: null,
                        workflowSource: draftSourceKey,
                      }, () => store.isCurrent(context));
                      const targetRecovery = targetStore.load(null);
                      if (targetRecovery.status === "ready" || targetRecovery.status === "stale" || targetRecovery.status === "corrupt") {
                        setEditorIssue(draftSourceKey
                          ? "An unsaved draft for this workflow already exists on this device. Restore or discard it before duplicating."
                          : `An unsaved new ${initial.kind === "quote" ? "quotation" : "invoice"} draft already exists on this device. Open a new document to restore or discard it before duplicating.`);
                        return;
                      }
                      if (targetRecovery.status === "inactive") return;
                    }
                    setEditorIssue("");
                    if (!workflow.startNewDraft()) return;
                    const fresh = duplicateDocument(
                      toDraft(saved, organization.currency),
                      orgCalendarDate(organization.timezone).date,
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
                    setRecovery({ status: suspendLocalRecovery ? "unavailable" : "missing" });
                    setNotice(saved.kind === "invoice" && saved.meta_json.retention_release_for_invoice_id
                      ? "This is an independent invoice, not a retention claim. The original invoice keeps its reservation; review the items to avoid billing twice."
                      : saved.kind === "invoice" && (saved.meta_json.source_quote_id || saved.meta_json.source_rates_quote_id)
                        ? "This copy is a new draft and is not linked to the original quotation. The original invoice keeps its quotation link."
                        : "A new draft has been created from this document.");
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
              {base.kind === "quote"
                ? "This quotation is issued. Create a revision to make changes."
                : "This invoice is issued. Use a credit note or create a new invoice to make changes."}
            </span>
          </InlineAlert>
        )}

        {/* After a failed save: every problem with a jump link, plus the field-level messages below. */}
        <FormErrorSummary
          errors={form.formState.errors}
          getLabel={(path) => errorLabel(path, base.kind)}
          getFieldId={(path) => {
            const itemOption = /^items\.(\d+)\.(discountPercent|taxRate)$/.exec(path);
            return itemOption ? `item-${itemOption[2] === "taxRate" ? "tax" : "discount"}-trigger-${itemOption[1]}` : path;
          }}
        />

        {/* Save outcome and recovery banners sit under the command bar, not at the end of a long page. */}
        {notice && <InlineAlert tone="info">{notice}</InlineAlert>}
        {editorIssue && <InlineAlert tone="error">{editorIssue}</InlineAlert>}
        {previewError && <InlineAlert tone="error" title="Could not preview document">{previewError}</InlineAlert>}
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
            {failure.step === "save" && saved && failure.error instanceof ApiError && failure.error.status === 409
              ? "This document was changed by someone else. Reload it and compare before saving."
              : safeMessage(failure.error)}
            {failure.step === "save" && !saved && (
              <div>
                <p>Check the document list before starting another draft. If this draft was already saved, open it from the list.</p>
                <Button type="button" variant="secondary" size="sm" disabled={pending} onClick={() => { creationKey.renew(); setFailure(null); setNotice("Ready to save a new draft."); }}>
                  I checked the list; start a new draft
                </Button>
              </div>
            )}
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
            {saved && failure.error instanceof ApiError &&
              failure.error.status === 409 && (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={pending}
                  onClick={() => setConfirmReload(true)}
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
                      const raw = recovery.entry.rawInput;
                      if (raw) {
                        const { items: rawItems, ...rawFields } = raw;
                        for (const [key, value] of Object.entries(rawFields))
                          form.setValue(key as keyof DocumentForm, value, { shouldDirty: true });
                        rawItems.forEach((item, index) => {
                          if (index >= d.items.length) return;
                          form.setValue(`items.${index}.quantity`, item.quantity, { shouldDirty: true });
                          form.setValue(`items.${index}.unitPrice`, item.unitPrice, { shouldDirty: true });
                          if (item.taxRate !== undefined) form.setValue(`items.${index}.taxRate`, item.taxRate, { shouldDirty: true });
                          if (item.discountPercent !== undefined) form.setValue(`items.${index}.discountPercent`, item.discountPercent, { shouldDirty: true });
                        });
                      }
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
              <DateText value={recovery.entry.savedAt} kind="timestamp" />. Restore or discard it before editing or saving.{" "}
              {recovery.status === "stale" &&
                "Restoring replaces newer changes; the original version is retained to prevent silent overwrites."}
            </InlineAlert>
          )}

        {recovery?.status === "unavailable" && (
          <InlineAlert tone="warning">
            {suspendLocalRecovery
              ? "Device recovery is off for this editor; the unreadable local draft was left unchanged. Server saving is still available."
              : "Local recovery and autosave are unavailable in this browser. Server saving is still available."}
          </InlineAlert>
        )}
        {recovery?.status === "corrupt" && (
          <InlineAlert tone="warning">
            The local draft could not be read. Server data remains available. Discard the unreadable device draft to continue editing.
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                if (draftStore.clear()) setRecovery({ status: "missing" });
                else setDraftWarning("The unreadable local draft could not be removed.");
              }}
            >
              Discard unreadable draft
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => {
              setSuspendLocalRecovery(true);
              setRecovery({ status: "unavailable" });
              setDraftWarning("");
            }}>
              Keep it and continue without device recovery
            </Button>
          </InlineAlert>
        )}

        <nav aria-label="Document sections" className="document-editor-section-nav">
          {([ ["document-customer", "Customer"], ["document-details", "Details"], ["document-items", "Items"], ["document-financials", "Totals"], ["document-terms", "Terms"], ["document-appearance", "Appearance"] ] as const).map(([id, label]) => (
            <Button key={id} type="button" variant="ghost" size="sm" onClick={() => {
              const section = document.getElementById(id);
              if (section instanceof HTMLDetailsElement) section.open = true;
              section?.scrollIntoView({ block: "start" });
              section?.focus({ preventScroll: true });
            }}>{label}</Button>
          ))}
        </nav>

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
              initialClientId={loadInitialClient ? initialClientId : undefined}
              tables={tables}
              hasSavedCustomTables={base.isCustomTable || (typeof base.metaJson.rook_editor_alternate_content === "object" && base.metaJson.rook_editor_alternate_content !== null && "kind" in base.metaJson.rook_editor_alternate_content && base.metaJson.rook_editor_alternate_content.kind === "tables")}
              canRestoreOriginalBoq={base.isCustomTable}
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
          <details id="document-appearance" tabIndex={-1} className="document-editor-appearance document-editor-jump-target">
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
                disabled={controlsDisabled || recordLocked}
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

      <ConfirmDialog
        open={confirmReload}
        title="Reload latest document?"
        description="Reloading replaces your current unsaved edits with the latest saved version. Cancel if you want to copy or review your changes first."
        confirmLabel="Replace my edits and reload"
        onOpenChange={setConfirmReload}
        onConfirm={async () => {
          if (!saved) throw new Error("This document is no longer available to reload.");
          setPending(true);
          try {
            const row = await documentsApi.get(store.api, context, saved.id);
            if (!active()) return;
            const d = toDraft(row, organization.currency);
            setSaved(row);
            setBase(d);
            setVersion(row.updated_at || row.created_at || null);
            form.reset(formDefaults(d));
            setTables([d.customTable ?? defaultTable(), ...(d.additionalTables ?? [])]);
            setFailure(null);
            setNotice("Latest saved document loaded.");
          } catch (error) {
            if (active()) setFailure({ step: "save", error });
            throw error;
          } finally {
            if (active()) setPending(false);
          }
        }}
      />

      {/* Confirmation Dialog for Issuing Document */}
      <ConfirmDialog
        open={confirm}
        title={canManage(role) ? "Issue document" : "Submit for approval"}
        description={
          canManage(role)
            ? base.kind === "quote"
              ? "Save and issue the quotation. Customer acceptance is recorded separately."
              : "Save, issue and upload the PDF. Financial fields on issued invoices will be locked."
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
            const updated = saved.kind === "invoice" && statusTarget === "approved" && preIssue(saved.status)
              ? await issueInvoiceWithPdf(store.api, context, organization, (captured) => store.isCurrent(captured), saved.id)
              : await documentsApi.status(store.api, context, saved.id, statusTarget);
            if (!store.isCurrent(context)) return;
            setSaved(updated);
            setVersion(updated.updated_at || updated.created_at || null);
            setBase((d) => ({
              ...d,
              status: toDraft(updated, organization.currency).status,
            }));
            setStatusTarget("");
            // Refresh is independent of the committed status change.
            void invalidate(context).catch(() => undefined);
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

      {proformasOpen && saved && saved.kind === "invoice" && <ProformaDraftsDialog invoice={saved} canEdit={!viewer} canManage={canManage(role)} close={() => setProformasOpen(false)} onPreview={(blob, reference, issued) => {
        if (urlRef.current) URL.revokeObjectURL(urlRef.current);
        const url = URL.createObjectURL(blob);
        urlRef.current = url;
        setProformaReference(reference);
        setProformasOpen(false);
        window.setTimeout(() => { if (active()) { setPreviewKind(issued ? "issued-proforma" : "saved-proforma"); setPreview(url); } }, 0);
      }} />}

      {/* PDF Preview Modal */}
      <Dialog
        open={!!preview}
        title={previewKind === "document" ? "Document PDF preview" : previewKind === "issued-proforma" ? "Issued proforma" : "Proforma preview"}
        description={previewKind === "issued-proforma" ? "The saved issued proforma PDF. This is not an issued invoice." : previewKind === "saved-proforma" ? "Saved draft snapshot rendered with current organization branding. This is not an issued invoice." : previewKind === "proforma" ? "Preview from the current entries, using the standard layout. Save the draft to keep your changes. This does not create a separate proforma or issue an invoice." : "Preview of the current document."}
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
            <div className="flex flex-wrap justify-end gap-2">
              <a href={preview} target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: "secondary", size: "sm" })}>
                Open PDF
              </a>
              <a
                href={preview}
                download={`${(previewKind === "saved-proforma" || previewKind === "issued-proforma") ? proformaReference : previewKind === "proforma" ? "proforma-preview" : (saved?.reference || base.kind)}.pdf`}
                className={buttonVariants({ variant: "primary", size: "sm" })}
              >
                <Check aria-hidden="true" />
                <span>Download PDF</span>
              </a>
            </div>
            <p className="field-hint">If the preview does not appear on your device, open or download the PDF.</p>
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
