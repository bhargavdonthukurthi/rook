import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useCallback,
} from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Link } from "react-router-dom";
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
  FormField,
  InlineAlert,
  Select,
  StatusBadge,
  buttonVariants,
  cn,
} from "../../design-system";
import { FormPage } from "../../layouts";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { canManage } from "../../auth/permissions";
import { ApiError, safeMessage } from "../../api/errors";
import { documentsApi } from "../../api/documents";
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
import { PDF_LAYOUT_OPTIONS } from "./letterhead-template-card";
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
  ChevronDown,
  LayoutTemplate,
  Ellipsis,
} from "lucide-react";
import { TemplateBuilderDialog } from "./template-builder-dialog";
import { TEMPLATE_PRESETS, getTemplateConfig } from "./template-customization";

const FIELD_LABELS: Readonly<Record<string, string>> = {
  reference: "Reference",
  clientId: "Saved client",
  projectId: "Linked project",
  project: "Project name",
  clientName: "Client name",
  clientDisplayName: "Display name",
  clientEmail: "Client email",
  clientAddress: "Billing address",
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
  onSaved,
  finishAction,
  draftSourceKey,
}: {
  initial: DocumentDraft;
  current?: DocumentRow;
  taxes: TaxRate[];
  initialClientId?: number;
  draftSourceKey?: string;
  onSaved?: (row: DocumentRow, ready: boolean) => void;
  finishAction?: { label: string; pending: boolean; onFinish: () => void };
}) {
  const { context, organization, role } = useWorkspace();
  const { store } = useAuth();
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
  const [legacyImport, setLegacyImport] = useState(false);
  const [statusTarget, setStatusTarget] = useState("");
  const [preview, setPreview] = useState<string | null>(null);
  const [showTemplateBuilder, setShowTemplateBuilder] = useState(false);
  const statusHintId = useId();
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
        status: (row, target) =>
          documentsApi.status(store.api, context, row.id, target),
        pdf: async (row) => {
          const pdf = await createDocumentPdf(
            organization,
            toDraft(row, organization.currency),
            context,
            (c) => store.isCurrent(c),
            abort.current.signal,
            row,
          );
          return documentsApi.uploadPdf(store.api, context, row.id, pdf);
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
    async (v: DocumentForm, mode: "draft" | "issue" | "changes") => {
      if (pending || role === "viewer" || !active()) return;
      setPending(true);
      setNotice("");
      setFailure(null);
      try {
        await adopt(
          await workflow.save(composed(v), version, mode, canManage(role)),
        );
      } finally {
        if (active()) setPending(false);
      }
    },
    [pending, adopt, workflow, composed, version, role, active],
  );
  async function previewPdf() {
    if (pending) return;
    setPending(true);
    const owner = abort.current;
    try {
      const d = composed(form.getValues());
      const pdf = await createDocumentPdf(
        organization,
        d,
        context,
        (c) => store.isCurrent(c),
        owner.signal,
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
  const pre = preIssue(saved?.status ?? base.status);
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
        if (role !== "viewer" && !pending && !unfinished)
          void form.handleSubmit((v) => save(v, pre ? "draft" : "changes"))();
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [form, pending, unfinished, pre, save, role]);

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
      `${base.kind === "invoice" ? "Invoice" : "Quote"} INV-${saved.id}`
    : `New ${base.kind === "invoice" ? "Invoice" : "Quote"}`;

  const currentCustomization = values.templateCustomization as
    Record<string, unknown> | undefined;

  const activeConfig = useMemo(
    () =>
      getTemplateConfig(
        currentCustomization
          ? { template_customization: currentCustomization }
          : null,
        organization,
        base.kind,
      ),
    [currentCustomization, organization, base.kind],
  );

  const activePreset = useMemo(() => {
    const fallbackPreset = TEMPLATE_PRESETS[0]!;
    if (!currentCustomization) {
      return (
        TEMPLATE_PRESETS.find((p) =>
          base.kind === "quote"
            ? p.id === "construction_subcontractor"
            : p.id === "classic_corporate",
        ) || fallbackPreset
      );
    }
    const matched = TEMPLATE_PRESETS.find(
      (p) =>
        p.config.tableHeaderStyle === activeConfig.tableHeaderStyle &&
        p.config.tableGridStyle === activeConfig.tableGridStyle &&
        p.config.totalsStyle === activeConfig.totalsStyle,
    );
    return matched || fallbackPreset;
  }, [currentCustomization, activeConfig, base.kind]);

  function applyPresetToForm(presetId: string) {
    const preset = TEMPLATE_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    const merged = {
      ...activeConfig,
      ...preset.config,
    };
    form.setValue(
      "templateCustomization",
      merged as unknown as Record<string, unknown>,
      { shouldDirty: true },
    );
    if (preset.config.hideTableHeaders !== undefined) {
      form.setValue("hideTableHeaders", preset.config.hideTableHeaders, {
        shouldDirty: true,
      });
    }
    if (preset.config.showSubtotal !== undefined) {
      form.setValue("showSubtotal", preset.config.showSubtotal, {
        shouldDirty: true,
      });
    }
  }

  const viewer = role === "viewer";
  const controlsDisabled = pending || viewer || unfinished;
  const fieldsLocked = locked || controlsDisabled;
  const statusHint = dirty
    ? "Save your changes before changing the status."
    : unfinished
      ? "Finish the failed step before changing the status."
      : "";
  const currentPdfLayout = values.pdfLayout || "letterhead";

  /** Save, finish and issue actions; rendered in the command bar and again in the save strip. */
  const saveActions = (
    <>
      {!viewer && (
        <Button
          type="submit"
          variant="secondary"
          size="sm"
          pending={pending}
          disabled={unfinished}
        >
          {pre ? "Save draft" : "Save changes"}
        </Button>
      )}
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
          disabled={unfinished}
          onClick={form.handleSubmit(() => setConfirm(true))}
        >
          <Check aria-hidden="true" />
          <span>
            {canManage(role)
              ? base.kind === "invoice"
                ? "Save & issue"
                : "Approve quote"
              : "Submit for approval"}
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
      onSubmit={form.handleSubmit((v) => save(v, pre ? "draft" : "changes"))}
      actions={null}
    >
      <div className="document-editor-page">
        {/* The command bar stays static (design-standard section 9, decision 2). */}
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
              aria-label="Back to list"
            >
              <ArrowLeft aria-hidden="true" />
            </Link>
            <h1>
              {values.reference
                ? `${base.kind === "invoice" ? "Invoice" : "Quote"} ${values.reference}`
                : docTitle}
            </h1>
            {/* Status: server-validated transitions for managers, a badge for everyone else */}
            {saved && canManage(role) ? (
              <div className="document-editor-status-field">
                <div className="document-editor-status-wrap">
                  <Select
                    value={saved.status}
                    data-status={saved.status.toLowerCase()}
                    aria-label="Document status"
                    aria-describedby={statusHint ? statusHintId : undefined}
                    disabled={
                      pending || dirty || unfinished || !transitions.data
                    }
                    onChange={(e) => {
                      if (e.target.value !== saved.status)
                        setStatusTarget(e.target.value);
                    }}
                    className="document-editor-status-select"
                  >
                    {[
                      saved.status,
                      ...(transitions.data?.allowed.filter(
                        (v) => v !== saved.status,
                      ) ?? []),
                    ].map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </Select>
                  <ChevronDown
                    className="document-editor-status-chevron"
                    aria-hidden="true"
                  />
                </div>
                {statusHint && (
                  <span
                    id={statusHintId}
                    className="document-editor-status-hint"
                  >
                    {statusHint}
                  </span>
                )}
              </div>
            ) : (
              <StatusBadge
                domain={base.kind}
                value={saved?.status ?? base.status}
              />
            )}
          </div>

          {/* Right: Live total, Preview, More, Duplicate, Save and the primary action */}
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

            {!draftSourceKey && !locked && !viewer && (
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

        {/* One full-width document flow; no inspector can reduce table space. */}
        <div className="document-editor-workspace document-editor-linear">
          <section
            className="document-editor-template-controls"
            aria-label="Document template"
          >
            <div className="document-editor-template-inline">
              <FormField label="Template preset">
                <Select
                  value={activePreset.id}
                  disabled={controlsDisabled}
                  onChange={(e) => applyPresetToForm(e.target.value)}
                >
                  {TEMPLATE_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              </FormField>
              <FormField
                label="PDF layout"
                error={form.formState.errors.pdfLayout?.message}
              >
                <Select
                  name="pdfLayout"
                  value={currentPdfLayout}
                  disabled={controlsDisabled}
                  onChange={(e) =>
                    form.setValue("pdfLayout", e.target.value, {
                      shouldDirty: true,
                    })
                  }
                >
                  {PDF_LAYOUT_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                  {!PDF_LAYOUT_OPTIONS.some(
                    (option) => option.value === currentPdfLayout,
                  ) && (
                    <option value={currentPdfLayout}>{currentPdfLayout}</option>
                  )}
                </Select>
              </FormField>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={controlsDisabled}
                onClick={() => setShowTemplateBuilder(true)}
                aria-label="Customize template"
              >
                <LayoutTemplate aria-hidden="true" />
                <span>Customize</span>
              </Button>
            </div>
          </section>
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
              organization={organization}
              kind={initial.kind}
              showTemplateOptions={false}
            />
          </fieldset>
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
          try {
            const updated = await documentsApi.status(
              store.api,
              context,
              saved.id,
              statusTarget,
            );
            if (!store.isCurrent(context)) return;
            setSaved(updated);
            setBase((d) => ({
              ...d,
              status: toDraft(updated, organization.currency).status,
            }));
            await invalidate(context);
          } finally {
            if (active()) setPending(false);
            setStatusTarget("");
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

      {/* Template Customizer Modal */}
      {showTemplateBuilder && (
        <TemplateBuilderDialog
          open={showTemplateBuilder}
          onOpenChange={setShowTemplateBuilder}
          form={form}
          organization={organization}
          kind={initial.kind}
        />
      )}
    </FormPage>
  );
}
