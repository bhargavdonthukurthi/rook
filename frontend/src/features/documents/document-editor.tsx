import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Link } from "react-router-dom";
import {
  Button,
  ConfirmDialog,
  InlineAlert,
  DateText,
  Dialog,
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
import { TableImportDialog } from "./table-import-dialog";
import { DocumentMetadata, InvoiceSummaryPanel } from "./invoice-summary-panel";
import { formatMoney } from "../../domain/money";
import { Lock, Cloud, ArrowLeft, Eye, Copy, Check, ChevronDown } from "lucide-react";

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
  const formattedTotal = breakdown
    ? formatMoney(breakdown.total, activeCurrency)
    : `${activeCurrency} 0.00`;

  const docTitle = saved
    ? saved.reference ||
      `${base.kind === "invoice" ? "Invoice" : "Quote"} INV-${saved.id}`
    : `New ${base.kind === "invoice" ? "Invoice" : "Quote"}`;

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
        {/* Document commands stay within reach while editing long tables. */}
        <div className="document-editor-commandbar">
          {/* Left: Back Link & Document Title */}
          <div className="document-editor-command-title">
            <Link
              to={`/org/${context.orgId}/${base.kind === "quote" ? "quotes" : "invoices"}`}
              className="text-muted-foreground hover:text-foreground p-1 rounded-lg hover:bg-surface-subtle transition-colors cursor-pointer"
              title="Back to list"
              aria-label="Back to list"
            >
              <ArrowLeft className="h-5 w-5" />
            </Link>
            <h1 className="text-lg font-bold text-foreground tracking-tight">
              {values.reference
                ? `${base.kind === "invoice" ? "Invoice" : "Quote"} ${values.reference}`
                : docTitle}
            </h1>
            {/* Status Dropdown Pill (Image 2 style) */}
            {saved && canManage(role) ? (
              <div className="relative">
                <select
                  value={saved.status}
                  aria-label="Document status"
                  disabled={pending || dirty || unfinished || !transitions.data}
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
                </select>
                <ChevronDown className="h-3.5 w-3.5 text-muted-foreground absolute right-2 top-2.5 pointer-events-none" />
              </div>
            ) : (
              <span className="document-editor-status">
                {saved?.status ?? base.status}
              </span>
            )}
          </div>

          {/* Right: Live Total, Status Dropdown, Preview, Save Draft, Save & Issue */}
          <div className="document-editor-command-actions">
            <div className="document-editor-command-total">
              <span className="document-editor-total-label">Total</span>
              <span className="document-editor-total-value">
                {formattedTotal}
              </span>
            </div>

            {/* Preview Button */}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              pending={pending}
              onClick={() => void previewPdf()}
              className="gap-1.5 h-8 text-xs font-medium"
            >
              <Eye className="h-3.5 w-3.5" />
              <span>Preview PDF</span>
            </Button>

            {!draftSourceKey && !locked && role !== "viewer" && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={pending || dirty}
                onClick={() => setLegacyImport(true)}
                className="gap-1.5 h-8 text-xs font-medium"
              >
                Import Flutter draft
              </Button>
            )}

            {saved && role !== "viewer" && !finishAction && (
              <Button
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
                className="gap-1.5 h-8 text-xs font-medium"
              >
                <Copy className="h-3.5 w-3.5" />
                <span>Duplicate as new draft</span>
              </Button>
            )}

            {/* Save Draft Button */}
            {role !== "viewer" && (
              <Button
                type="submit"
                variant="secondary"
                size="sm"
                pending={pending}
                disabled={unfinished}
                className="h-8 text-xs font-medium"
              >
                {pre ? "Save draft" : "Save changes"}
              </Button>
            )}

            {/* Finish Action (if provided) */}
            {finishAction && (
              <Button
                type="button"
                variant="primary"
                size="sm"
                disabled={!saved || dirty || unfinished || pending}
                pending={finishAction.pending}
                onClick={finishAction.onFinish}
                className="gap-1.5 h-8 text-xs font-semibold"
              >
                {finishAction.label}
              </Button>
            )}

            {/* Save & Issue Primary Button (Solid Blue) */}
            {role !== "viewer" && pre && (
              <Button
                type="button"
                variant="primary"
                size="sm"
                pending={pending}
                disabled={unfinished}
                onClick={form.handleSubmit(() => setConfirm(true))}
                className="gap-1.5 h-8 text-xs font-semibold"
              >
                <Check className="h-3.5 w-3.5" />
                <span>
                  {canManage(role)
                    ? base.kind === "invoice"
                      ? "Save & issue"
                      : "Approve quote"
                    : "Submit for approval"}
                </span>
              </Button>
            )}
          </div>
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

        {/* Full-width editor: recipient/details, line items, then financial settings. */}
        <div className="document-editor-workspace">
          {/* Document body */}
          <div className="flex-1 min-w-0 max-w-full space-y-6 w-full">
            <fieldset
              disabled={pending || role === "viewer" || unfinished}
              className="space-y-6 w-full min-w-0 max-w-full [min-inline-size:0]"
            >
              <EditorFields
                documentDetails={
                  <DocumentMetadata
                    form={form}
                    locked={
                      locked || pending || role === "viewer" || unfinished
                    }
                    kind={initial.kind}
                  />
                }
                form={form}
                locked={locked || pending || role === "viewer" || unfinished}
                taxes={taxes}
                kind={initial.kind}
                initialClientId={initialClientId}
                tables={tables}
                onTablesChange={setTables}
                currencyCode={
                  values.currencyCode || organization.currency || "USD"
                }
              />
            </fieldset>

            {/* Oracle Storage Badge */}
            {saved?.storage_key && (
              <div className="bg-surface rounded-xl border border-border p-3 flex items-center gap-2.5 shadow-xs">
                <Cloud className="h-4 w-4 text-brand shrink-0" />
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-secondary">
                    Archived in Oracle Cloud Object Storage
                  </p>
                  <p className="text-xs text-muted-foreground font-mono truncate">
                    {saved.storage_key}
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Financial controls follow the table and never reduce its available width. */}
          <fieldset
            disabled={pending || role === "viewer" || unfinished}
            className="document-editor-financials"
          >
            <InvoiceSummaryPanel
              form={form}
              locked={locked || pending || role === "viewer" || unfinished}
              taxes={taxes}
              organization={organization}
              kind={initial.kind}
              breakdown={breakdown}
            />
          </fieldset>
        </div>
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
