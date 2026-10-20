import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Link } from "react-router-dom";
import {
  Button,
  ConfirmDialog,
  InlineAlert,
  MoneyText,
  StatusBadge,
  DateText,
  Dialog,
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
import { InvoiceSummaryPanel } from "./invoice-summary-panel";
import { Lock, Cloud, ArrowLeft, Clock } from "lucide-react";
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
  const saveActions = (
    <>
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
        variant="secondary"
        pending={pending}
        onClick={() => void previewPdf()}
      >
        Preview PDF
      </Button>
      {saved && role !== "viewer" && !finishAction && (
        <Button
          variant="secondary"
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
        >
          Duplicate as new draft
        </Button>
      )}
      {role !== "viewer" && (
        <>
          <Button type="submit" pending={pending} disabled={unfinished}>
            {pre ? "Save draft" : "Save changes"}
          </Button>
          {pre && (
            <Button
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
    </>
  );
  return (
    <FormPage
      title={`${saved ? "Edit" : "New"} ${base.kind}`}
      breadcrumbs={
        <>
          <Link
            to={`/org/${context.orgId}/${base.kind === "quote" ? "quotes" : "invoices"}`}
          >
            {base.kind === "quote" ? "Quotes" : "Invoices"}
          </Link>
          <span aria-hidden="true" className="text-muted-foreground"> / </span>
          <span>
            {saved ? "Edit" : "New"} {base.kind}
          </span>
        </>
      }
      unsaved={dirty}
      onSubmit={form.handleSubmit((v) => save(v, pre ? "draft" : "changes"))}
      actions={
        <Link
          className="button button-secondary control-sm inline-flex items-center gap-1.5"
          to={`/org/${context.orgId}/${base.kind === "quote" ? "quotes" : "invoices"}`}
        >
          <ArrowLeft className="h-4 w-4" />
          Back to list
        </Link>
      }
      summary={
        <div className="space-y-3 pb-1">
          <div className="flex items-center justify-between flex-wrap gap-3">
            <div className="flex items-center gap-2.5 flex-wrap">
              <StatusBadge
                domain={base.kind}
                value={saved?.status ?? base.status}
              />
              <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground bg-muted/60 px-2 py-0.5 rounded-md border border-border/50">
                <Clock className="h-3.5 w-3.5" />
                {dirty
                  ? "Unsaved changes · kept on this device"
                  : version
                    ? "Saved"
                    : "Draft"}
              </span>
            </div>
            {breakdown && (
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-semibold px-2.5 py-1 rounded-md bg-muted text-foreground border border-border">
                  Total:{" "}
                  <MoneyText
                    currency={values.currencyCode}
                    minor={breakdown.total}
                  />
                </span>
                {breakdown.retention > 0 && (
                  <span className="text-xs font-semibold px-2.5 py-1 rounded-md bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                    Net due:{" "}
                    <MoneyText
                      currency={values.currencyCode}
                      minor={breakdown.balance}
                    />
                  </span>
                )}
              </div>
            )}
          </div>
          {locked && (
            <InlineAlert tone="info">
              Issued invoice financial fields are locked. Notes, dates, terms
              and PDF preferences remain editable.
            </InlineAlert>
          )}
          {saved && currencyConflict(saved) && (
            <InlineAlert tone="warning">
              Stored document currency is used. Metadata contains a different
              currency; no conversion has been made.
            </InlineAlert>
          )}
        </div>
      }
      saveActions={
        finishAction ? (
          <div className="page-actions">{saveActions}</div>
        ) : (
          saveActions
        )
      }
    >
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Column (Document Content) */}
        <div className="lg:col-span-7 xl:col-span-8 space-y-6">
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
          {!draftSourceKey && !locked && role !== "viewer" && (
            <>
              <Button
                variant="secondary"
                disabled={pending || dirty}
                onClick={() => setLegacyImport(true)}
              >
                Import Flutter draft
              </Button>
              {dirty && (
                <p>
                  Save or discard current edits before importing a Flutter draft.
                </p>
              )}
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
            </>
          )}
          {recovery &&
            (recovery.status === "ready" || recovery.status === "stale") && (
              <InlineAlert tone="warning">
                Local draft saved{" "}
                <DateText value={recovery.entry.savedAt} kind="timestamp" />.{" "}
                {recovery.status === "stale" &&
                  "Restoring replaces newer changes; the original version is retained to prevent silent overwrites."}
                <Button
                  variant="secondary"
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
                  variant="ghost"
                  onClick={() => {
                    if (!draftStore.clear())
                      setDraftWarning("The local draft could not be removed.");
                    else setRecovery({ status: "missing" });
                  }}
                >
                  Discard local draft
                </Button>
              </InlineAlert>
            )}
          {recovery.status === "unavailable" && (
            <InlineAlert tone="warning">
              Local recovery and autosave are unavailable in this browser. Server
              saving is still available.
            </InlineAlert>
          )}
          {recovery?.status === "corrupt" && (
            <InlineAlert tone="warning">
              The local draft could not be read. Server data remains available.
              <Button
                variant="ghost"
                onClick={() => {
                  draftStore.clear();
                  setRecovery({ status: "missing" });
                }}
              >
                Discard unreadable draft
              </Button>
            </InlineAlert>
          )}

          {/* Locked banner when issued */}
          {locked && (
            <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-4 space-y-2">
              <div className="flex items-center gap-2 text-amber-600 dark:text-amber-400 font-semibold text-sm">
                <Lock className="h-4 w-4" />
                <span>This invoice has been issued</span>
              </div>
              <p className="text-xs text-muted-foreground leading-relaxed">
                The client, items, tax and amounts can no longer be changed. You can still edit the due date, payment terms and notes.
                To correct an amount, void this invoice and create a new one.
              </p>
            </div>
          )}

          <fieldset
            disabled={pending || role === "viewer" || unfinished}
            className="space-y-6"
          >
            <EditorFields
              form={form}
              locked={locked}
              taxes={taxes}
              kind={initial.kind}
              initialClientId={initialClientId}
            />
            {values.isCustomTable && (
              <FormSection title="Document tables">
                {tables.map((table, i) => (
                  <section
                    key={i}
                    className="detail-panel"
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
                        variant="ghost"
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
                <div className="page-actions">
                  <Button
                    variant="secondary"
                    disabled={locked}
                    onClick={() => setTables((t) => [...t, defaultTable()])}
                  >
                    Add another table
                  </Button>
                  <Button
                    variant="secondary"
                    disabled={locked}
                    onClick={() => setImporting(true)}
                  >
                    Import another table
                  </Button>
                </div>
              </FormSection>
            )}
          </fieldset>

          {/* Oracle Storage Badge */}
          {saved?.storage_key && (
            <div className="bg-card rounded-xl border border-border p-4 flex items-center gap-3">
              <Cloud className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
              <div>
                <p className="text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                  Stored in Oracle Object Storage
                </p>
                <p className="text-xs text-muted-foreground font-mono truncate max-w-md">
                  {saved.storage_key}
                </p>
              </div>
            </div>
          )}
        </div>

        {/* Right Column (Summary Panel) */}
        <div className="lg:col-span-5 xl:col-span-4 space-y-6 lg:sticky lg:top-4">
          <InvoiceSummaryPanel
            form={form}
            locked={locked}
            taxes={taxes}
            organization={organization}
            kind={initial.kind}
            isNew={!saved}
            breakdown={breakdown}
          />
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
          <>
            <a href={preview} download={`${saved?.reference || base.kind}.pdf`}>
              Download preview PDF
            </a>
            <iframe
              className="document-preview"
              src={preview}
              title="Document PDF"
            />
          </>
        )}
      </Dialog>
    </FormPage>
  );
}
