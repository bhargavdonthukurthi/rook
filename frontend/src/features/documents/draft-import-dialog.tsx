import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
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
import { useWorkspaceCapabilities } from "../../app/capabilities";
import { useClients } from "../../api/resource-hooks";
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
import { clientDisplayName } from "../clients/schemas";
import { useInvalidateDocuments } from "./hooks";
import { documentPayload, newDocument } from "./model";

const ACCEPTED_IMPORT_FILES = ".xlsx,.csv,.pdf,.png,.jpg,.jpeg,.webp";
const SPREADSHEET_EXT = /\.(xlsx|csv)$/i;
const MAX_POLL_ATTEMPTS = 30;
const POLL_INTERVAL_MS = 400;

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

function matchClientByName(
  clients: readonly { id: number; name: string; meta_json?: Record<string, unknown> }[],
  hint: string,
): string | null {
  const needle = hint.trim().toLowerCase();
  if (!needle) return null;
  const exact = clients.find(
    (c) =>
      c.name.trim().toLowerCase() === needle ||
      clientDisplayName(c as Parameters<typeof clientDisplayName>[0])
        .trim()
        .toLowerCase() === needle,
  );
  if (exact) return String(exact.id);
  const partial = clients.filter((c) => {
    const name = c.name.trim().toLowerCase();
    return name.includes(needle) || needle.includes(name);
  });
  return partial.length === 1 ? String(partial[0]!.id) : null;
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
  onClose,
}: {
  kind: "invoice" | "quote";
  onClose: () => void;
}) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const capabilities = useWorkspaceCapabilities();
  const clientsQuery = useClients();
  const invalidateDocuments = useInvalidateDocuments();
  const toast = useOptionalToast();
  const navigate = useNavigate();

  const noun = kind === "quote" ? "quote" : "invoice";
  const pathSegment = kind === "quote" ? "quotes" : "invoices";
  const defaultCurrency = normalizeCurrency(organization.currency) || "USD";

  const [files, setFiles] = useState<File[]>([]);
  const [sourceMode, setSourceMode] = useState<"none" | "spreadsheet" | "job">("none");
  const [phase, setPhase] = useState<ImportPhase>("idle");
  const [error, setError] = useState("");
  const [sheets, setSheets] = useState<SpreadsheetSheets | null>(null);
  const [firstRowIsHeader, setFirstRowIsHeader] = useState(true);
  const [tables, setTables] = useState<CustomTable[]>([]);
  const [reconciliation, setReconciliation] = useState<SheetSectionCheck[]>([]);
  const [job, setJob] = useState<DocumentImportJob | null>(null);

  const [clientId, setClientId] = useState<string | null>(null);
  const [reference, setReference] = useState("");
  const [currency, setCurrency] = useState(defaultCurrency);
  const [markPaymentApp, setMarkPaymentApp] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const headerCheckboxId = useId();
  const paymentAppCheckboxId = useId();

  const abortRef = useRef<AbortController>(new AbortController());
  useEffect(() => {
    const owner = new AbortController();
    abortRef.current = owner;
    return () => owner.abort();
  }, []);

  const clients = useMemo(() => clientsQuery.data ?? [], [clientsQuery.data]);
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

  const currencyCodes = useMemo(() => {
    const known = Object.keys(currencyExponents);
    return known.includes(defaultCurrency) ? known : [defaultCurrency, ...known];
  }, [defaultCurrency]);

  const grandTotalMinor = useMemo(
    () => sumMinor(reconciliation.map((s) => s.subtotalMinor)),
    [reconciliation],
  );
  const extractionStatus =
    typeof job?.parsed_payload?.extraction_status === "string"
      ? job.parsed_payload.extraction_status
      : null;
  const clientNameHint =
    typeof job?.parsed_payload?.client_name_hint === "string"
      ? job.parsed_payload.client_name_hint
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

  async function handleFileChange(nextFiles: File[]) {
    abortRef.current.abort();
    const owner = new AbortController();
    abortRef.current = owner;

    setFiles(nextFiles);
    setError("");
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
        for (let attempt = 0; attempt < MAX_POLL_ATTEMPTS; attempt += 1) {
          await waitMs(POLL_INTERVAL_MS, owner.signal);
          current = await documentImportsApi.get(
            store.api,
            context,
            current.id,
            owner.signal,
          );
          if (owner.signal.aborted) return;
          setJob(current);
          if (current.status === "ready" || current.status === "failed") {
            break;
          }
        }
      }

      if (current.status === "failed") {
        setPhase("error");
        setError(
          current.error_message?.trim() || "Document extraction failed.",
        );
        return;
      }

      if (current.status !== "ready") {
        setPhase("error");
        setError("Document analysis is still running. Try again in a moment.");
        return;
      }

      const payload = current.parsed_payload;
      let effectiveCurrency = currency;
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
        const clientHint = payload.client_name_hint;
        if (typeof clientHint === "string" && clientHint.trim()) {
          const matchedId = matchClientByName(clients, clientHint);
          if (matchedId) {
            setClientId((prev) => prev ?? matchedId);
          }
        }
      }

      const extracted = tablesFromJobPayload(payload);
      setTables(extracted);
      setReconciliation(buildChecksFromTables(extracted, effectiveCurrency));
      setPhase("ready");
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
    setSubmitting(true);
    setError("");
    try {
      const base = newDocument(organization, kind);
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

  const busy =
    phase === "parsing" ||
    phase === "uploading" ||
    phase === "polling" ||
    submitting;

  return (
    <Dialog
      open
      size="lg"
      title={`Import ${noun} draft`}
      description="Upload a multi-sheet spreadsheet (.xlsx, .csv) or source document (.pdf, image) to inspect sections and create a draft."
      dirty={files.length > 0 && !submitting}
      preventOutsideClose={busy}
      onOpenChange={(open) => {
        if (!open) {
          abortRef.current.abort();
          onClose();
        }
      }}
      footer={
        <div className="flex flex-wrap items-center justify-end gap-2">
          <DialogClose>
            <Button type="button" variant="secondary" disabled={submitting}>
              Cancel
            </Button>
          </DialogClose>
          <Button
            type="button"
            disabled={phase !== "ready" || submitting}
            onClick={() => void handleCreateDraft()}
          >
            {submitting ? "Creating draft..." : `Create ${noun} draft`}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-5">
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

        {error && <InlineAlert tone="error">{error}</InlineAlert>}

        {(phase === "parsing" || phase === "uploading" || phase === "polling") && (
          <div
            className="flex flex-col gap-3 rounded-md border border-border p-4"
            aria-live="polite"
          >
            <div className="flex items-center gap-2 text-sm font-medium">
              <FileUp className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
              <span>
                {phase === "parsing"
                  ? "Reading workbook sheets and calculating section totals..."
                  : phase === "uploading"
                    ? "Uploading source document..."
                    : "Analyzing document job..."}
              </span>
            </div>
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
                className="overflow-x-auto rounded-md border border-border"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-4 py-3">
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
                  onValueChange={setClientId}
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
                  placeholder={kind === "quote" ? "e.g. QUO-0024" : "e.g. INV-0013"}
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
