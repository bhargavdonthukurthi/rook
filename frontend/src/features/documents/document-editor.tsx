import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Link } from "react-router-dom";
import {
  Button,
  ConfirmDialog,
  InlineAlert,
  StatusBadge,
  DateText,
  Dialog,
  RHFField,
} from "../../design-system";
import { FormPage, FormSection } from "../../layouts";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { canManage } from "../../auth/permissions";
import { ApiError, safeMessage } from "../../api/errors";
import { documentsApi } from "../../api/documents";
import { readFlutterDraft } from "../../domain/legacy-draft";
import {
  browserDraftStorage,
  DraftStore,
  type DraftRecovery,
} from "../../domain/draft-store";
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
  duplicateDocument,
  preIssue,
  currencyConflict,
  type DocumentRow,
} from "./model";
import { DocumentWorkflow, type SaveResult } from "./workflow";
import { createDocumentPdf } from "./pdf";
import { useInvalidateDocuments, useTransitions } from "./hooks";
import { mapDocumentError } from "./form-errors";
import { EditorFields } from "./editor-fields";
import { DocumentTableEditor } from "./table-editor";
import { DocumentStatusControl } from "./document-status";
import { TableImportDialog } from "./table-import-dialog";
import { InvoiceExtras } from "./invoice-extras";
import { LetterheadTemplateCard } from "./letterhead-template-card";
import { InvoiceTotalsBox } from "./invoice-totals-box";
import { RHFBankDetails, RHFTextarea } from "../../design-system";
import {
  Lock,
  Cloud,
  ArrowLeft,
  Clock,
  Eye,
  Copy,
  Check,
  FileDown,
  Receipt,
  CreditCard,
} from "lucide-react";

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
  const [preview, setPreview] = useState<string | null>(null);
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
        // Publish committed identity before unrelated refresh work can fail.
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

  const docTitle = saved
    ? saved.reference || `${base.kind === "invoice" ? "Invoice #" : "Quote #"}${saved.id}`
    : `New ${base.kind === "invoice" ? "Invoice" : "Quote"}`;

  const saveActions = (
    <div className="flex items-center gap-2 flex-wrap">
      {finishAction && (
        <Button
          disabled={!saved || dirty || unfinished || pending}
          pending={finishAction.pending}
          onClick={finishAction.onFinish}
        >
          {finishAction.label}
        </Button>
      )}
      <Button
        type="button"
        variant="secondary"
        size="sm"
        pending={pending}
        onClick={() => void previewPdf()}
        className="gap-1.5"
      >
        <Eye className="h-4 w-4" />
        <span>Preview PDF</span>
      </Button>
      {saved && role !== "viewer" && !finishAction && (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={pending}
          onClick={() => {
            try {
              const copy = duplicateDocument(composed(form.getValues()));
              if (!workflow.startNewDraft()) return;
              setBase(copy);
              setSaved(null);
              setVersion(null);
              setTables([
                copy.customTable ?? defaultTable(),
                ...(copy.additionalTables ?? []),
              ]);
              form.reset(formDefaults(initial));
              for (const [key, value] of Object.entries(formDefaults(copy)))
                form.setValue(key as keyof DocumentForm, value, {
                  shouldDirty: true,
                });
              setFailure(null);
              setRecovery({ status: "missing" });
              setNotice(
                "New draft copied. Save to create its own document record.",
              );
              if (urlRef.current) URL.revokeObjectURL(urlRef.current);
              urlRef.current = null;
              setPreview(null);
            } catch (error) {
              setFailure({ step: "save", error });
            }
          }}
          className="gap-1.5"
        >
          <Copy className="h-4 w-4" />
          <span>Duplicate</span>
        </Button>
      )}
      {role !== "viewer" && (
        <>
          <Button
            type="submit"
            variant="secondary"
            size="sm"
            pending={pending}
            disabled={unfinished}
          >
            {pre ? "Save draft" : "Save changes"}
          </Button>
          {pre && (
            <Button
              type="button"
              variant="primary"
              size="sm"
              pending={pending}
              disabled={unfinished}
              onClick={form.handleSubmit(() => setConfirm(true))}
            >
              {canManage(role)
                ? base.kind === "invoice"
                  ? "Save & issue"
                  : "Approve quote"
                : "Submit for approval"}
            </Button>
          )}
        </>
      )}
    </div>
  );

  return (
    <FormPage
      title={docTitle}
      wide={true}
      breadcrumbs={
        <>
          <Link
            to={`/org/${context.orgId}/${base.kind === "quote" ? "quotes" : "invoices"}`}
            className="hover:text-foreground transition-colors"
          >
            {base.kind === "quote" ? "Quotes" : "Invoices"}
          </Link>
          <span aria-hidden="true" className="text-muted-foreground"> / </span>
          <span>{docTitle}</span>
        </>
      }
      unsaved={dirty}
      onSubmit={form.handleSubmit((v) => save(v, pre ? "draft" : "changes"))}
      actions={
        <div className="flex items-center gap-3">
          <Link
            className="button button-secondary control-sm inline-flex items-center gap-1.5 text-xs h-8"
            to={`/org/${context.orgId}/${base.kind === "quote" ? "quotes" : "invoices"}`}
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to list</span>
          </Link>
          {saveActions}
        </div>
      }
      summary={
        <div className="space-y-3 pb-2">
          {/* Status & Sync Bar */}
          <div className="flex items-center justify-between flex-wrap gap-3 py-1">
            <div className="flex items-center gap-3 flex-wrap">
              <StatusBadge
                domain={base.kind}
                value={saved?.status ?? base.status}
              />

              {saved && (
                <DocumentStatusControl
                  row={saved}
                  disabled={pending || dirty || unfinished}
                  onSaved={(row) => {
                    setSaved(row);
                    setBase((d) => ({
                      ...d,
                      status: toDraft(row, organization.currency).status,
                    }));
                    setVersion(row.updated_at || row.created_at || null);
                  }}
                />
              )}

              <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground bg-surface-subtle px-2.5 py-1 rounded-full border border-border/60">
                <Clock className="h-3.5 w-3.5 text-muted-foreground" />
                {dirty
                  ? "Unsaved changes · local draft"
                  : version
                    ? "All changes saved"
                    : "Draft"}
              </span>
            </div>

            {!draftSourceKey && !locked && role !== "viewer" && (
              <button
                type="button"
                disabled={pending || dirty}
                onClick={() => setLegacyImport(true)}
                className="text-xs text-muted-foreground hover:text-brand inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
              >
                <FileDown className="h-3.5 w-3.5" />
                <span>Import Flutter draft</span>
              </button>
            )}
          </div>

          {locked && (
            <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-3 flex items-center gap-2.5 text-xs text-amber-800 dark:text-amber-300">
              <Lock className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <span>
                Issued invoice financial amounts are locked. Notes, payment terms and PDF options remain editable.
              </span>
            </div>
          )}

          {saved && currencyConflict(saved) && (
            <InlineAlert tone="warning">
              Stored document currency is used. Metadata contains a different currency; no conversion has been made.
            </InlineAlert>
          )}
        </div>
      }
      saveActions={saveActions}
    >
      <div className="space-y-6 w-full">
        {/* SECTION 1: Document Timing & Branding Header (Full Width Strip) */}
        <section className="bg-surface rounded-2xl border border-border p-6 shadow-xs">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 items-start">
            {/* Organization Info */}
            <div className="flex items-center gap-3">
              <div className="h-11 w-11 rounded-xl bg-brand/10 border border-brand/20 text-brand flex items-center justify-center font-bold text-base shrink-0">
                {organization.name ? organization.name.slice(0, 2).toUpperCase() : "SO"}
              </div>
              <div className="min-w-0">
                <h2 className="text-sm font-bold text-foreground truncate">
                  {organization.name}
                </h2>
                <p className="text-xs text-muted-foreground truncate">
                  {typeof organization.tagline === "string" ? organization.tagline : "Official Document"}
                </p>
                <span className="inline-block mt-1 text-[11px] font-semibold px-2 py-0.5 rounded-md bg-surface-subtle text-secondary border border-border/80">
                  Currency: {values.currencyCode || organization.currency || "USD"}
                </span>
              </div>
            </div>

            {/* Reference Number */}
            <div>
              <RHFField
                control={form.control}
                name="reference"
                label={base.kind === "invoice" ? "Invoice Reference #" : "Quote Reference #"}
                inputProps={{ placeholder: "e.g. INV-0001 (auto if blank)" }}
              />
            </div>

            {/* Issue Date & Due Date */}
            <div>
              <RHFField
                control={form.control}
                name="issueDate"
                label="Issue date"
                inputProps={{ type: "date" }}
              />
            </div>

            <div>
              <RHFField
                control={form.control}
                name="dueDate"
                label={base.kind === "invoice" ? "Due date" : "Valid until"}
                inputProps={{ type: "date" }}
              />
            </div>
          </div>
        </section>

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
                      result.entry.baseUpdatedAt === version
                        ? "ready"
                        : "stale",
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

        {/* Local Draft Recovery Notification */}
        {recovery &&
          (recovery.status === "ready" || recovery.status === "stale") && (
            <InlineAlert tone="warning">
              Local draft saved{" "}
              <DateText value={recovery.entry.savedAt} kind="timestamp" />.{" "}
              {recovery.status === "stale" &&
                "Restoring replaces newer changes; the original version is retained to prevent silent overwrites."}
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
                  for (const [key, value] of Object.entries(formDefaults(d)))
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
                    setDraftWarning("The local draft could not be removed.");
                  else setRecovery({ status: "missing" });
                }}
              >
                Discard
              </Button>
            </InlineAlert>
          )}

        {/* SECTION 2: Main Editor Fields (Customer + Line Items Table + Notes) - FULL WIDTH */}
        <fieldset
          disabled={pending || role === "viewer" || unfinished}
          className="space-y-6 w-full"
        >
          <EditorFields
            form={form}
            locked={locked}
            taxes={taxes}
            kind={initial.kind}
            initialClientId={initialClientId}
          />

          {/* Custom Multi-column Tables (Subcontracting BOQ) - FULL WIDTH */}
          {values.isCustomTable && (
            <FormSection title="Multi-Column BOQ & Custom Tables">
              {tables.map((table, i) => (
                <section
                  key={i}
                  className="detail-panel space-y-3 w-full"
                  aria-label={`Table ${i + 1}`}
                >
                  <DocumentTableEditor
                    table={table}
                    currency={values.currencyCode}
                    disabled={
                      locked || pending || role === "viewer" || unfinished
                    }
                    isLast={i === tables.length - 1}
                    onChange={(t) =>
                      setTables((previous) =>
                        previous.map((old, n) => (n === i ? t : old)),
                      )
                    }
                  />
                  {tables.length > 1 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={
                        locked || pending || role === "viewer" || unfinished
                      }
                      onClick={() =>
                        setTables((t) => t.filter((_, n) => n !== i))
                      }
                    >
                      Remove table {i + 1}
                    </Button>
                  )}
                </section>
              ))}
              <div className="flex items-center gap-2 pt-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={locked}
                  onClick={() => setTables((t) => [...t, defaultTable()])}
                >
                  Add another table
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={locked}
                  onClick={() => setImporting(true)}
                >
                  Import spreadsheet
                </Button>
              </div>
            </FormSection>
          )}

          {/* SECTION 3: Taxes, Presets & Financial Totals Ledger (Full Width 2-Column Split) */}
          <section className="bg-surface rounded-2xl border border-border p-6 shadow-xs">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-8 items-start">
              {/* Left Column: Tax, Retention, Discount, Presets */}
              <div className="space-y-4">
                <div className="flex items-center gap-2 pb-2 border-b border-border/60">
                  <Receipt className="h-4 w-4 text-brand" />
                  <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                    Tax, Discounts & Payment Terms
                  </h3>
                </div>

                <InvoiceExtras
                  form={form}
                  locked={locked}
                  taxes={taxes}
                  currencyCode={values.currencyCode || organization.currency || "USD"}
                  kind={initial.kind}
                />
              </div>

              {/* Right Column: Financial Totals Box */}
              <div className="space-y-4">
                <div className="flex items-center gap-2 pb-2 border-b border-border/60">
                  <Receipt className="h-4 w-4 text-brand" />
                  <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                    Financial Summary
                  </h3>
                </div>

                {breakdown ? (
                  <InvoiceTotalsBox
                    breakdown={breakdown}
                    currency={values.currencyCode || organization.currency || "USD"}
                    discountValue={Number(values.discountValue) || 0}
                    discountIsPercent={values.discountIsPercent}
                    taxPercent={Number(values.taxPercent) || 0}
                    shippingCharges={Number(values.shippingCharges) || 0}
                    adjustment={Number(values.adjustment) || 0}
                    roundOff={Number(values.roundOff) || 0}
                    retentionPercent={Number(values.retentionPercent) || 0}
                  />
                ) : (
                  <div className="text-xs text-muted-foreground p-4 bg-surface-subtle/50 rounded-xl">
                    Add line items to calculate financial breakdown.
                  </div>
                )}
              </div>
            </div>
          </section>

          {/* SECTION 4: PDF Template & Bank Details (Full Width 2-Column Split) */}
          <section className="bg-surface rounded-2xl border border-border p-6 shadow-xs">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-8 items-start">
              {/* Left Column: PDF Template & Letterhead */}
              <div>
                <LetterheadTemplateCard form={form} organization={organization} />
              </div>

              {/* Right Column: Bank & Wire Instructions */}
              <div className="space-y-4">
                <div className="flex items-center gap-2 pb-2 border-b border-border/60">
                  <CreditCard className="h-4 w-4 text-brand" />
                  <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                    Settlement & Wire Details
                  </h3>
                </div>

                <RHFTextarea
                  control={form.control}
                  name="paymentTerms"
                  label="Payment Terms Memo"
                  inputProps={{
                    rows: 2,
                    placeholder:
                      "e.g. 50% advance upon PO, 50% upon final delivery. Retention released after 365 days.",
                  }}
                />

                {initial.kind === "invoice" && (
                  <div className="pt-2 border-t border-border/60">
                    <RHFBankDetails
                      control={form.control}
                      name="bankDetails"
                      disabled={locked}
                    />
                  </div>
                )}
              </div>
            </div>
          </section>
        </fieldset>

        {/* Oracle Cloud Storage Badge */}
        {saved?.storage_key && (
          <div className="bg-surface rounded-xl border border-border p-3.5 flex items-center gap-3 shadow-xs">
            <Cloud className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <div className="min-w-0">
              <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                Archived to Oracle Object Storage
              </p>
              <p className="text-[11px] text-muted-foreground font-mono truncate">
                {saved.storage_key}
              </p>
            </div>
          </div>
        )}
      </div>

      {notice && <InlineAlert tone="info">{notice}</InlineAlert>}
      {draftWarning && <InlineAlert tone="warning">{draftWarning}</InlineAlert>}
      {failure && (
        <InlineAlert tone="error">
          {failure.error instanceof ApiError && failure.error.status === 409
            ? "This document was changed by someone else. Reload it and compare before saving."
            : safeMessage(failure.error)}
          {unfinished && (
            <Button
              type="button"
              variant="secondary"
              disabled={pending}
              onClick={() => {
                if (workflow.continueEditing()) {
                  setFailure(null);
                  setNotice(
                    "Continue editing the saved document. Save again to generate an updated PDF.",
                  );
                }
              }}
            >
              Continue editing saved document
            </Button>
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
        </InlineAlert>
      )}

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
                className="button button-primary control-sm text-xs inline-flex items-center gap-1.5"
              >
                <Check className="h-3.5 w-3.5" />
                <span>Download PDF</span>
              </a>
            </div>
            <iframe
              className="w-full h-[650px] rounded-lg border border-border"
              src={preview}
              title="Document PDF"
            />
          </div>
        )}
      </Dialog>
    </FormPage>
  );
}
