import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { queryKey } from "../../auth/session";
import { CheckCircle2, FileSpreadsheet, FileUp } from "lucide-react";
import {
  Badge,
  Button,
  Combobox,
  Dialog,
  DialogClose,
  FileUpload,
  FormField,
  InlineAlert,
  Input,
  MoneyText,
  Select,
  Separator,
  Skeleton,
  useOptionalToast,
} from "../../design-system";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { orgCalendarDate } from "../../domain/dates";
import { useWorkspaceCapabilities } from "../../app/capabilities";
import { useClientSearch } from "../../api/record-search";
import { clientsApi } from "../../api/clients";
import { safeMessage } from "../../api/errors";
import { documentsApi } from "../../api/documents";
import {
  documentImportsApi,
  type DocumentImportJob,
} from "../../api/document-imports";
import {
  customTable,
  subtotalMinor,
  type CustomTable,
} from "../../domain/custom-table";
import {
  currencyExponents,
  exponentForCurrency,
  normalizeCurrency,
  sumMinor,
} from "../../domain/money";
import { importLimits } from "../../import-engine/limits";
import type { SpreadsheetSheets } from "../../import-engine/parser";
import type { SheetSectionCheck } from "../../import-engine/table-import";
import { clientDisplayName } from "../clients/public";
import { useInvalidateDocuments } from "./hooks";
import { useOptionalImportWatcher } from "./import-job-watcher-context";
import { documentPayload, newDocument } from "./model";

const ACCEPTED_IMPORT_FILES = ".xlsx,.csv,.pdf,.png,.jpg,.jpeg,.webp";
const SPREADSHEET_EXT = /\.(xlsx|csv)$/i;
const MAX_STANDALONE_POLL_MS = 90_000;
const STANDALONE_POLL_INTERVALS_MS = [400, 1000, 2000, 3000] as const;
const SLOW_ANALYSIS_WARNING_MS = 90_000;

type ImportPhase =
  | "idle"
  | "parsing"
  | "uploading"
  | "polling"
  | "ready"
  | "error";

function buildChecksFromTables(
  tables: readonly CustomTable[],
  currency: string,
): SheetSectionCheck[] {
  const exponent = exponentForCurrency(currency);
  return tables.map((table, index) => ({
    index,
    label: table.label?.trim() || `Section ${index + 1}`,
    rowCount: table.rows.length,
    amountColumnIndex: table.amountColumnIndex,
    subtotalMinor: subtotalMinor(table, exponent),
  }));
}

function tablesFromJobPayload(
  payload: Record<string, unknown> | null | undefined,
): CustomTable[] {
  if (!payload || !payload.custom_table || typeof payload.custom_table !== "object") {
    return [];
  }
  const primary = customTable(payload.custom_table);
  const additional = Array.isArray(payload.additional_tables)
    ? payload.additional_tables
        .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === "object"))
        .map((t) => customTable(t))
    : [];
  return [primary, ...additional];
}

function waitMs(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException("Import cancelled", "AbortError"));
      return;
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException("Import cancelled", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export function DraftImportDialog({
  kind,
  initialJob,
  onClose,
}: {
  kind: "invoice" | "quote";
  initialJob?: DocumentImportJob;
  onClose: () => void;
}) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const capabilities = useWorkspaceCapabilities();
  const invalidateDocuments = useInvalidateDocuments();
  const watcher = useOptionalImportWatcher();
  const toast = useOptionalToast();
  const navigate = useNavigate();

  const noun = kind === "quote" ? "quote" : "invoice";
  const pathSegment = kind === "quote" ? "quotes" : "invoices";
  const defaultCurrency = normalizeCurrency(organization.currency) || "USD";
  const currencyCodes = useMemo(() => {
    const known = Object.keys(currencyExponents);
    return known.includes(defaultCurrency) ? known : [defaultCurrency, ...known];
  }, [defaultCurrency]);

  const initialReady = initialJob?.status === "ready" ? initialJob : null;
  const initialCurrency = (() => {
    const raw = initialReady?.parsed_payload?.currency;
    if (typeof raw === "string") {
      const code = raw.trim().toUpperCase();
      if (currencyCodes.includes(code)) return code;
    }
    return defaultCurrency;
  })();
  const initialTables = useMemo(
    () => (initialReady ? tablesFromJobPayload(initialReady.parsed_payload) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const [files, setFiles] = useState<File[]>([]);
  const [sourceMode, setSourceMode] = useState<"none" | "spreadsheet" | "job">(
    initialJob ? "job" : "none",
  );
  const [phase, setPhase] = useState<ImportPhase>(() => {
    if (!initialJob) return "idle";
    if (initialJob.status === "ready") return "ready";
    if (initialJob.status === "failed") return "error";
    return "polling";
  });
  const [error, setError] = useState(() =>
    initialJob?.status === "failed"
      ? initialJob.error_message?.trim() || "Document extraction failed."
      : "",
  );
  const [slowWarning, setSlowWarning] = useState(false);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [sheets, setSheets] = useState<SpreadsheetSheets | null>(null);
  const [firstRowIsHeader, setFirstRowIsHeader] = useState(true);
  const [tables, setTables] = useState<CustomTable[]>(() => initialTables);
  const [reconciliation, setReconciliation] = useState<SheetSectionCheck[]>(() =>
    initialTables.length > 0
      ? buildChecksFromTables(initialTables, initialCurrency)
      : [],
  );
  const [job, setJob] = useState<DocumentImportJob | null>(initialJob ?? null);

  // `undefined` means user has not explicitly picked/cleared a client yet, so auto-match applies.
  const [clientChoice, setClientChoice] = useState<string | null | undefined>(
    undefined,
  );
  const clientsQuery = useClientSearch(true, Number(clientChoice) || undefined);
  const clientNameHint = typeof job?.parsed_payload?.client_name_hint === "string" ? job.parsed_payload.client_name_hint : null;
  const exactMatch = useQuery({
    queryKey: queryKey(context, "clients", "import-exact", clientNameHint),
    queryFn: ({ signal }) => clientsApi.search(store.api, context, { exact_name: clientNameHint ?? "", limit: 2 }, signal),
    enabled: phase === "ready" && clientChoice === undefined && !!clientNameHint?.trim(),
    retry: false,
  });
  const [reference, setReference] = useState(() => {
    const hint = initialReady?.parsed_payload?.reference_hint;
    return typeof hint === "string" ? hint.trim() : "";
  });
  const [currency, setCurrency] = useState(initialCurrency);
  const [markPaymentApp, setMarkPaymentApp] = useState(() => {
    const titleHint = initialReady?.parsed_payload?.document_title;
    return (
      typeof titleHint === "string" &&
      /payment\s+application/i.test(titleHint) &&
      kind === "invoice" &&
      capabilities.progressiveInvoices
    );
  });
  const [submitting, setSubmitting] = useState(false);

  const headerCheckboxId = useId();
  const paymentAppCheckboxId = useId();

  const abortRef = useRef<AbortController>(new AbortController());
  useEffect(() => {
    const owner = new AbortController();
    abortRef.current = owner;
    return () => owner.abort();
  }, []);

  const clients = useMemo(() => {
    const rows = clientsQuery.data;
    const exact = exactMatch.data?.total === 1 ? exactMatch.data.data[0] : undefined;
    return exact && !rows.some((row) => row.id === exact.id) ? [exact, ...rows] : rows;
  }, [clientsQuery.data, exactMatch.data]);
  const clientOptions = useMemo(
    () =>
      clients.map((c) => ({
        value: String(c.id),
        label: c.name,
        description:
          [
            c.email,
            clientDisplayName(c) !== c.name && clientDisplayName(c),
          ]
            .filter(Boolean)
            .join(" · ") || undefined,
      })),
    [clients],
  );

  const grandTotalMinor = useMemo(
    () => sumMinor(reconciliation.map((s) => s.subtotalMinor)),
    [reconciliation],
  );
  const extractionStatus =
    typeof job?.parsed_payload?.extraction_status === "string"
      ? job.parsed_payload.extraction_status
      : null;
  const reportedTotalMinor = (() => {
    const rec = job?.parsed_payload?.reconciliation;
    if (!rec || typeof rec !== "object") return null;
    const raw = (rec as Record<string, unknown>).reported_total_minor;
    return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
  })();
  const matchesSource =
    reportedTotalMinor !== null && reconciliation.length > 0
      ? reportedTotalMinor === grandTotalMinor
      : null;

  const autoMatchedClientId = exactMatch.data?.total === 1 ? String(exactMatch.data.data[0]?.id ?? "") || null : null;
  const clientId =
    clientChoice === undefined ? autoMatchedClientId : clientChoice;

  const applyReadyJob = useCallback(
    (readyJob: DocumentImportJob) => {
      setSourceMode("job");
      setJob(readyJob);
      setError("");
      setSlowWarning(false);

      const payload = readyJob.parsed_payload;
      let effectiveCurrency = defaultCurrency;
      if (payload) {
        const refHint = payload.reference_hint;
        if (typeof refHint === "string" && refHint.trim()) {
          setReference((prev) => (prev.trim() ? prev : refHint.trim()));
        }
        const currHint = payload.currency;
        if (
          typeof currHint === "string" &&
          currencyCodes.includes(currHint.trim().toUpperCase())
        ) {
          effectiveCurrency = currHint.trim().toUpperCase();
          setCurrency(effectiveCurrency);
        }
        const titleHint = payload.document_title;
        if (
          typeof titleHint === "string" &&
          /payment\s+application/i.test(titleHint) &&
          kind === "invoice" &&
          capabilities.progressiveInvoices
        ) {
          setMarkPaymentApp(true);
        }
      }

      const extracted = tablesFromJobPayload(payload);
      setTables(extracted);
      setReconciliation(buildChecksFromTables(extracted, effectiveCurrency));
      setPhase("ready");
    },
    [capabilities.progressiveInvoices, currencyCodes, defaultCurrency, kind],
  );

  // Register initialJob once if provided (state was initialized synchronously above).
  const trackedInitialIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!initialJob || !watcher) return;
    if (trackedInitialIdRef.current === initialJob.id) return;
    trackedInitialIdRef.current = initialJob.id;
    watcher.trackJob(initialJob);
  }, [initialJob, watcher]);

  // Tell the background watcher which job is actively displayed so it suppresses duplicate toasts.
  useEffect(() => {
    if (!watcher) return;
    watcher.setActiveDialogJobId(job?.id ?? null);
    return () => {
      watcher.setActiveDialogJobId(null);
    };
  }, [job?.id, watcher]);

  // Subscribe to watcher updates (via SSE push or safety-net poll) into the open dialog.
  useEffect(() => {
    if (!watcher || !job?.id || sourceMode !== "job") return;
    return watcher.subscribeJob(job.id, (latest) => {
      if (latest.status === "ready") {
        applyReadyJob(latest);
      } else if (latest.status === "failed") {
        setJob(latest);
        setSlowWarning(false);
        setPhase("error");
        setError(latest.error_message?.trim() || "Document extraction failed.");
      } else {
        setJob(latest);
      }
    });
  }, [applyReadyJob, job?.id, sourceMode, watcher]);

  // Warn gently if analysis stays in polling longer than expected and offer manual check.
  useEffect(() => {
    if (phase !== "polling") return;
    const timer = window.setTimeout(() => {
      setSlowWarning(true);
    }, SLOW_ANALYSIS_WARNING_MS);
    return () => window.clearTimeout(timer);
  }, [phase, job?.id]);

  async function recomputeSpreadsheet(
    nextSheets: SpreadsheetSheets,
    hasHeader: boolean,
    nextCurrency: string,
  ) {
    const { buildCustomTablesFromWorkbook } = await import("../../import-engine");
    const built = buildCustomTablesFromWorkbook(nextSheets, {
      firstRowIsHeader: hasHeader,
      currency: nextCurrency,
    });
    setTables(built.tables);
    setReconciliation(built.reconciliation);
  }

  async function waitStandaloneForJob(
    initial: DocumentImportJob,
    signal: AbortSignal,
  ): Promise<DocumentImportJob> {
    let current = initial;
    let sseDone = false;
    const sseController = new AbortController();
    const onOuterAbort = () => sseController.abort();
    signal.addEventListener("abort", onOuterAbort, { once: true });

    const ssePromise = documentImportsApi
      .subscribe(store.api, context, {
        jobId: initial.id,
        signal: sseController.signal,
        onEvent: (ev) => {
          if (ev.job_id !== initial.id) return;
          if (ev.status === "ready" || ev.status === "failed") {
            sseDone = true;
            sseController.abort();
          }
        },
      })
      .catch(() => {
        // Fallback polling below handles environments without SSE.
      });

    const startedAt = Date.now();
    let pollIdx = 0;
    try {
      while (!signal.aborted && Date.now() - startedAt < MAX_STANDALONE_POLL_MS) {
        if (sseDone) {
          current = await documentImportsApi.get(
            store.api,
            context,
            initial.id,
            signal,
          );
          break;
        }
        const delay =
          STANDALONE_POLL_INTERVALS_MS[
            Math.min(pollIdx, STANDALONE_POLL_INTERVALS_MS.length - 1)
          ] ?? 3000;
        pollIdx += 1;
        await Promise.race([
          waitMs(delay, signal),
          ssePromise,
        ]);
        if (signal.aborted) break;
        current = await documentImportsApi.get(
          store.api,
          context,
          initial.id,
          signal,
        );
        setJob(current);
        if (current.status === "ready" || current.status === "failed") {
          break;
        }
      }
    } finally {
      signal.removeEventListener("abort", onOuterAbort);
      sseController.abort();
    }
    return current;
  }

  async function handleCheckStatus() {
    if (!job || checkingStatus) return;
    setCheckingStatus(true);
    setError("");
    try {
      const latest = await documentImportsApi.get(
        store.api,
        context,
        job.id,
        abortRef.current.signal,
      );
      watcher?.trackJob(latest);
      if (latest.status === "ready") {
        applyReadyJob(latest);
      } else if (latest.status === "failed") {
        setJob(latest);
        setPhase("error");
        setError(latest.error_message?.trim() || "Document extraction failed.");
      } else {
        setJob(latest);
        setSlowWarning(false);
        setPhase("polling");
      }
    } catch (err) {
      if (!abortRef.current.signal.aborted) {
        setError(safeMessage(err));
      }
    } finally {
      setCheckingStatus(false);
    }
  }

  async function handleFileChange(nextFiles: File[]) {
    abortRef.current.abort();
    const owner = new AbortController();
    abortRef.current = owner;

    setFiles(nextFiles);
    setError("");
    setSlowWarning(false);
    setSheets(null);
    setTables([]);
    setReconciliation([]);
    setJob(null);

    const file = nextFiles[0];
    if (!file) {
      setSourceMode("none");
      setPhase("idle");
      return;
    }

    if (SPREADSHEET_EXT.test(file.name)) {
      setSourceMode("spreadsheet");
      setPhase("parsing");
      try {
        const { parseSpreadsheetWorker, buildCustomTablesFromWorkbook } =
          await import("../../import-engine");
        const bytes = new Uint8Array(await file.arrayBuffer());
        const parsed = await parseSpreadsheetWorker(file.name, bytes, {
          signal: owner.signal,
        });
        if (owner.signal.aborted) return;
        const built = buildCustomTablesFromWorkbook(parsed, {
          firstRowIsHeader,
          currency,
        });
        setSheets(parsed);
        setTables(built.tables);
        setReconciliation(built.reconciliation);
        setPhase("ready");
      } catch (err) {
        if (owner.signal.aborted) return;
        setPhase("error");
        setError(safeMessage(err));
      }
      return;
    }

    setSourceMode("job");
    setPhase("uploading");
    try {
      let current = await documentImportsApi.create(
        store.api,
        context,
        file,
        kind,
        owner.signal,
      );
      if (owner.signal.aborted) return;
      setJob(current);

      if (current.status === "queued" || current.status === "processing") {
        setPhase("polling");
        if (watcher) {
          watcher.trackJob(current);
          return;
        }
        current = await waitStandaloneForJob(current, owner.signal);
        if (owner.signal.aborted) return;
      }

      if (current.status === "failed") {
        setPhase("error");
        setError(
          current.error_message?.trim() || "Document extraction failed.",
        );
        return;
      }

      if (current.status !== "ready") {
        setSlowWarning(true);
        return;
      }

      applyReadyJob(current);
    } catch (err) {
      if (owner.signal.aborted) return;
      setPhase("error");
      setError(safeMessage(err));
    }
  }

  async function handleToggleHeader(checked: boolean) {
    setFirstRowIsHeader(checked);
    if (sourceMode === "spreadsheet" && sheets) {
      try {
        await recomputeSpreadsheet(sheets, checked, currency);
      } catch (err) {
        setPhase("error");
        setError(safeMessage(err));
      }
    }
  }

  async function handleCurrencyChange(nextCurrency: string) {
    setCurrency(nextCurrency);
    if (sourceMode === "spreadsheet" && sheets) {
      try {
        await recomputeSpreadsheet(sheets, firstRowIsHeader, nextCurrency);
      } catch (err) {
        setPhase("error");
        setError(safeMessage(err));
      }
    } else if (tables.length > 0) {
      setReconciliation(buildChecksFromTables(tables, nextCurrency));
    }
  }

  async function handleCreateDraft() {
    if (phase !== "ready" || submitting) return;
    if (exactMatch.isFetching || (clientId && !clients.some((client) => String(client.id) === clientId))) {
      setError("The selected client is still loading. Please try again.");
      return;
    }
    setSubmitting(true);
    setError("");
    try {
      const base = newDocument(organization, kind, orgCalendarDate(organization.timezone).date);
      const selectedClient = clients.find((c) => String(c.id) === clientId);

      base.status = "draft";
      base.currencyCode = currency;
      if (reference.trim()) {
        base.reference = reference.trim();
      }
      if (selectedClient) {
        const displayName = clientDisplayName(selectedClient);
        base.clientId = selectedClient.id;
        base.clientName = selectedClient.name;
        base.clientEmail = selectedClient.email ?? "";
        base.clientAddress = selectedClient.address ?? "";
        base.clientTaxId = selectedClient.tax_id ?? "";
        if (typeof selectedClient.meta_json?.salutation === "string") {
          base.salutation = selectedClient.meta_json.salutation;
        }
        base.metaJson = {
          ...base.metaJson,
          ...(displayName !== selectedClient.name
            ? { client_display_name: displayName }
            : {}),
        };
      }
      if (kind === "invoice" && markPaymentApp) {
        base.metaJson = {
          ...base.metaJson,
          document_title: "PAYMENT APPLICATION",
        };
      }
      if (tables.length > 0) {
        base.isCustomTable = true;
        base.customTable = tables[0]!;
        base.additionalTables = tables.slice(1);
      }

      const payload = documentPayload(base);
      const created =
        sourceMode === "job" && job
          ? (
              await documentImportsApi.commit(
                store.api,
                context,
                job.id,
                payload as unknown as Record<string, unknown>,
              )
            ).document
          : await documentsApi.save(store.api, context, payload);

      if (sourceMode === "job" && job) {
        watcher?.markJobHandled(job.id);
      }
      await invalidateDocuments(context);
      toast?.notify({
        tone: "success",
        title: `Draft ${noun} created.`,
      });
      onClose();
      navigate(`/org/${context.orgId}/${pathSegment}/${created.id}/edit`);
    } catch (err) {
      setError(safeMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  function handleContinueInBackground() {
    if (!job || !watcher) return;
    watcher.setActiveDialogJobId(null);
    toast?.notify({
      tone: "info",
      title: `Analyzing ${job.source_name} in the background`,
      description: "You will be notified here as soon as it is ready.",
    });
    onClose();
  }

  function handleDialogClose() {
    abortRef.current.abort();
    if (job && watcher && (phase === "polling" || phase === "error")) {
      watcher.markJobHandled(job.id);
    }
    onClose();
  }

  const resumableJobs = useMemo(
    () =>
      (watcher?.jobs ?? []).filter(
        (item) =>
          item.document_kind === kind &&
          item.id !== job?.id &&
          (item.status === "queued" ||
            item.status === "processing" ||
            item.status === "ready"),
      ),
    [job?.id, kind, watcher?.jobs],
  );

  const busy =
    phase === "parsing" ||
    phase === "uploading" ||
    submitting;

  return (
    <Dialog
      open
      size="lg"
      title={`Import ${noun} draft`}
      description="Upload a multi-sheet spreadsheet (.xlsx, .csv) or source document (.pdf, image) to inspect sections and create a draft."
      dirty={files.length > 0 && !submitting && phase !== "polling"}
      preventOutsideClose={busy}
      onOpenChange={(open) => {
        if (!open) {
          handleDialogClose();
        }
      }}
      footer={
        <div className="flex flex-wrap items-center justify-end gap-2">
          <DialogClose>
            <Button
              type="button"
              variant="secondary"
              disabled={submitting}
            >
              Cancel
            </Button>
          </DialogClose>
          {phase === "polling" && watcher && job && (
            <Button
              type="button"
              variant="secondary"
              onClick={handleContinueInBackground}
            >
              Continue in background
            </Button>
          )}
          <Button
            type="button"
            disabled={phase !== "ready" || submitting || exactMatch.isFetching || (!!clientId && !clients.some((client) => String(client.id) === clientId))}
            onClick={() => void handleCreateDraft()}
          >
            {submitting ? "Creating draft..." : `Create ${noun} draft`}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-5">
        {phase === "idle" && resumableJobs.length > 0 && (
          <section
            aria-label="Recent background imports"
            className="flex flex-col gap-2 border border-border bg-surface-muted/30 p-3"
          >
            <p className="text-xs font-medium text-muted-foreground">
              Active and ready background imports
            </p>
            <div className="divide-y divide-border border border-border bg-background">
              {resumableJobs.map((item) => (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate font-medium">
                      {item.source_name}
                    </span>
                    <Badge
                      tone={item.status === "ready" ? "success" : "neutral"}
                    >
                      {item.status === "ready" ? "Ready" : "Analyzing"}
                    </Badge>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      if (item.status === "ready") {
                        applyReadyJob(item);
                      } else {
                        setSourceMode("job");
                        setJob(item);
                        setPhase("polling");
                      }
                    }}
                  >
                    {item.status === "ready" ? "Review draft" : "View status"}
                  </Button>
                </div>
              ))}
            </div>
          </section>
        )}

        <FileUpload
          label="Source file"
          accept={ACCEPTED_IMPORT_FILES}
          maxSizeBytes={importLimits.fileBytes}
          value={files}
          disabled={submitting}
          hint="Supports .xlsx, .csv, .pdf, and images up to 10 MB. Imports always create a draft first."
          onChange={(next) => void handleFileChange(next)}
          onReject={(rejections) => {
            const first = rejections[0];
            if (first) setError(first.message);
          }}
        />

        {initialJob && files.length === 0 && job && (
          <InlineAlert tone="info">
            Loaded extracted source document: <strong>{job.source_name}</strong>
          </InlineAlert>
        )}

        {error && <InlineAlert tone="error">{error}</InlineAlert>}

        {(phase === "parsing" || phase === "uploading" || phase === "polling") && (
          <div
            className="flex flex-col gap-3 border border-border p-4"
            aria-live="polite"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-medium">
                <FileUp className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                <span>
                  {phase === "parsing"
                    ? "Reading workbook sheets and calculating section totals..."
                    : phase === "uploading"
                      ? "Uploading source document..."
                      : "Analyzing document..."}
                </span>
              </div>
              {phase === "polling" && slowWarning && (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={checkingStatus}
                  onClick={() => void handleCheckStatus()}
                >
                  {checkingStatus ? "Checking..." : "Check status"}
                </Button>
              )}
            </div>
            {phase === "polling" && (
              <p className="text-xs text-muted-foreground">
                {slowWarning
                  ? "Document analysis is taking longer than usual. You can check status now or continue in the background."
                  : watcher
                    ? "Extracting tables and totals. You can wait here or continue in the background to be notified when ready."
                    : "Extracting tables and totals from the uploaded document."}
              </p>
            )}
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-4 w-1/2" />
          </div>
        )}

        {phase === "ready" && (
          <>
            {sourceMode === "spreadsheet" && (
              <label
                htmlFor={headerCheckboxId}
                className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium"
              >
                <Input
                  id={headerCheckboxId}
                  type="checkbox"
                  className="h-4 w-4 shrink-0"
                  checked={firstRowIsHeader}
                  disabled={submitting}
                  onChange={(e) => void handleToggleHeader(e.target.checked)}
                />
                <span>First row of each sheet contains column headers</span>
              </label>
            )}

            {extractionStatus === "awaiting_extractor" && tables.length === 0 && (
              <InlineAlert tone="info">
                Source document uploaded and staged (job {job?.id.slice(0, 8)}).
                Configure GEMINI_API_KEY on the API server to enable automatic
                PDF/image extraction, or create a starter {noun} draft linked
                to this import job.
              </InlineAlert>
            )}

            {matchesSource === false && reportedTotalMinor !== null && (
              <InlineAlert tone="warning">
                Extracted sections sum to{" "}
                <MoneyText minor={grandTotalMinor} currency={currency} />, while
                the source document prints{" "}
                <MoneyText minor={reportedTotalMinor} currency={currency} />.
                Review the rows in the editor after creating the draft.
              </InlineAlert>
            )}

            {reconciliation.length > 0 && (
              <section
                aria-label="Imported section reconciliation"
                className="overflow-x-auto border border-border"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-muted/40 px-4 py-3">
                  <div className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                    <FileSpreadsheet className="h-4 w-4" aria-hidden="true" />
                    <span>
                      Extracted sections ({reconciliation.length})
                    </span>
                    {matchesSource === true && (
                      <Badge tone="success">Matches source total</Badge>
                    )}
                  </div>
                  <div className="flex items-center gap-2 text-sm font-semibold">
                    <CheckCircle2
                      className="h-4 w-4 text-brand"
                      aria-hidden="true"
                    />
                    <span>Total:</span>
                    <MoneyText
                      minor={grandTotalMinor}
                      currency={currency}
                    />
                  </div>
                </div>
                <div className="divide-y divide-border">
                  {reconciliation.map((section) => (
                    <div
                      key={`${section.index}-${section.label}`}
                      className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm"
                    >
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <Badge tone="neutral">#{section.index + 1}</Badge>
                        <span className="truncate font-medium">
                          {section.label}
                        </span>
                        <span className="text-muted-foreground">
                          {section.rowCount}{" "}
                          {section.rowCount === 1 ? "row" : "rows"}
                        </span>
                        {section.amountColumnIndex === null && (
                          <Badge tone="warning">No amount column detected</Badge>
                        )}
                      </div>
                      <MoneyText
                        minor={section.subtotalMinor}
                        currency={currency}
                      />
                    </div>
                  ))}
                </div>
              </section>
            )}

            <Separator />

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {exactMatch.isError && clientChoice === undefined && (
                <InlineAlert tone="error" action={<Button variant="secondary" size="sm" onClick={() => void exactMatch.refetch()}>Try again</Button>}>
                  Could not match the detected client. Choose one manually or try again.
                </InlineAlert>
              )}
              <FormField
                label="Client (optional)"
                hint={
                  clientNameHint
                    ? `Detected bill-to: ${clientNameHint}`
                    : undefined
                }
              >
                <Combobox
                  options={clientOptions}
                  value={clientId}
                  onValueChange={(next) => setClientChoice(next)}
                  onQueryChange={clientsQuery.setQuery}
                  filterOptions={false}
                  loading={clientsQuery.isFetching}
                  placeholder={
                    clientsQuery.isPending
                      ? "Loading clients..."
                      : "Select a saved client..."
                  }
                  emptyText="No matching client."
                  clearable
                  inlinePopup
                  data-dialog-escape="close"
                  disabled={submitting || clientsQuery.isPending}
                />
              </FormField>

              <FormField label="Currency">
                <Select
                  aria-label="Currency"
                  value={currency}
                  disabled={submitting}
                  onChange={(e) => void handleCurrencyChange(e.target.value)}
                >
                  {currencyCodes.map((code) => (
                    <option key={code} value={code}>
                      {code}
                    </option>
                  ))}
                </Select>
              </FormField>

              <FormField
                label="Reference override (optional)"
                hint="Leave blank to generate the next sequence number automatically."
              >
                <Input
                  value={reference}
                  disabled={submitting}
                  placeholder={kind === "quote" ? "e.g. Q-0024" : "e.g. INV-0013"}
                  onChange={(e) => setReference(e.target.value)}
                />
              </FormField>

              {kind === "invoice" && capabilities.progressiveInvoices && (
                <div className="flex items-end">
                  <label
                    htmlFor={paymentAppCheckboxId}
                    className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium"
                  >
                    <Input
                      id={paymentAppCheckboxId}
                      type="checkbox"
                      className="h-4 w-4 shrink-0"
                      checked={markPaymentApp}
                      disabled={submitting}
                      onChange={(e) => setMarkPaymentApp(e.target.checked)}
                    />
                    <span>Mark header as Payment Application</span>
                  </label>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
