import { useMemo, useRef, useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { useQueryClient } from "@tanstack/react-query";
import { Download } from "lucide-react";
import {
  Badge,
  Button,
  DataTable,
  Dialog,
  FileUpload,
  FormField,
  InlineAlert,
  Select,
  tableTextColumn,
} from "../../design-system";
import {
  bulkImportApi,
  type BulkDuplicateMode,
  type BulkImportReport,
} from "../../api/bulk-import";
import { isAbort, safeMessage } from "../../api/errors";
import {
  isUncertainWriteError,
  markReportsStaleForResources,
} from "../../api/report-revisions";
import { saveBlob } from "../../api/exports";
import { useBatchKeys } from "../../api/idempotency";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { useWorkspace } from "../../app/workspace-context";
import type { SpreadsheetSheets } from "../../import-engine";
import type {
  ImportColumnSpec,
  SpreadsheetImportConfig,
} from "./presets";

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const BATCH_SIZE = 250;

type Phase = "idle" | "parsing" | "checking" | "importing" | "done";

function normalizeHeader(value: unknown): string {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function autoMatchColumns(
  headerRow: readonly unknown[],
  columns: readonly ImportColumnSpec[],
): Record<string, number | null> {
  const normalizedHeaders = headerRow.map(normalizeHeader);
  const mapping: Record<string, number | null> = {};
  for (const col of columns) {
    const candidates = [
      normalizeHeader(col.key),
      normalizeHeader(col.label),
      ...(col.aliases ?? []).map(normalizeHeader),
    ].filter(Boolean);
    const exactIdx = normalizedHeaders.findIndex((h) => candidates.includes(h));
    if (exactIdx >= 0) {
      mapping[col.key] = exactIdx;
      continue;
    }
    const partialIdx = normalizedHeaders.findIndex(
      (h) => h && candidates.some((c) => h.includes(c) || c.includes(h)),
    );
    mapping[col.key] = partialIdx >= 0 ? partialIdx : null;
  }
  return mapping;
}

function csvCell(value: unknown): string {
  const s = String(value ?? "");
  const safe = /^[\s]*[-=+@]/.test(s) ? `'${s}` : s;
  return /[,"\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

function buildTemplateCsv(config: SpreadsheetImportConfig): string {
  const header = config.columns.map((c) => c.label);
  const lines = [header, ...config.templateSampleRows].map((row) =>
    row.map(csvCell).join(","),
  );
  return lines.join("\r\n");
}

function coerceCell(
  raw: unknown,
  spec: ImportColumnSpec,
): unknown {
  const str = String(raw ?? "").trim();
  if (!str) return undefined;
  if (spec.type === "integer") {
    const n = Number(str);
    return Number.isFinite(n) ? Math.trunc(n) : str;
  }
  if (spec.type === "number") {
    const n = Number(str.replaceAll(",", ""));
    return Number.isFinite(n) ? n : str;
  }
  if (spec.type === "boolean") {
    return !["no", "false", "0", "n"].includes(str.toLowerCase());
  }
  return str;
}

function buildPayloadRows(
  sheetRows: readonly (readonly unknown[])[],
  mapping: Record<string, number | null>,
  columns: readonly ImportColumnSpec[],
): { rowNumber: number; payload: Record<string, unknown> }[] {
  const out: { rowNumber: number; payload: Record<string, unknown> }[] = [];
  for (let i = 1; i < sheetRows.length; i++) {
    const rawRow = sheetRows[i] ?? [];
    const payload: Record<string, unknown> = {};
    let hasValue = false;
    for (const col of columns) {
      const idx = mapping[col.key];
      if (idx === null || idx === undefined) continue;
      const val = coerceCell(rawRow[idx], col);
      if (val !== undefined) {
        payload[col.key] = val;
        hasValue = true;
      }
    }
    if (hasValue) {
      out.push({ rowNumber: i + 1, payload });
    }
  }
  return out;
}

function chunkList<T>(items: readonly T[], size = BATCH_SIZE): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

function mergeReports(reports: BulkImportReport[]): BulkImportReport {
  let offset = 0;
  const errors: BulkImportReport["errors"] = [];
  const results: BulkImportReport["results"] = [];
  let created = 0;
  let updated = 0;
  let skipped = 0;
  let dry_run = true;
  for (const rep of reports) {
    dry_run = rep.dry_run;
    created += rep.created;
    updated += rep.updated;
    skipped += rep.skipped;
    for (const e of rep.errors) {
      errors.push({ ...e, index: e.index + offset });
    }
    for (const r of rep.results) {
      const rIdx = typeof r.index === "number" ? r.index + offset : offset;
      results.push({ ...r, index: rIdx });
    }
    offset += rep.results.length;
  }
  return {
    dry_run,
    created,
    updated,
    skipped,
    errors,
    warnings: [],
    results,
  };
}

type PreviewRow = {
  rowNumber: number;
  summary: string;
  action: string;
  issue: string;
};

export function SpreadsheetImportDialog({
  config,
  open,
  onOpenChange,
}: {
  config: SpreadsheetImportConfig;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const queryClient = useQueryClient();
  const batchKeys = useBatchKeys();
  const abortRef = useRef<AbortController | null>(null);

  const [files, setFiles] = useState<File[]>([]);
  const [sheets, setSheets] = useState<SpreadsheetSheets | null>(null);
  const [sheetName, setSheetName] = useState("");
  const [mapping, setMapping] = useState<Record<string, number | null>>({});
  const [duplicates, setDuplicates] = useState<BulkDuplicateMode>("update");
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState("");
  const [report, setReport] = useState<BulkImportReport | null>(null);

  const activeRows = useMemo(
    () => (sheets && sheetName ? sheets[sheetName] ?? [] : []),
    [sheets, sheetName],
  );
  const headers = useMemo(() => activeRows[0] ?? [], [activeRows]);
  const preparedRows = useMemo(
    () =>
      activeRows.length > 1
        ? buildPayloadRows(activeRows, mapping, config.columns)
        : [],
    [activeRows, mapping, config.columns],
  );

  const previewData = useMemo<PreviewRow[]>(() => {
    const errByIdx = new Map<number, string>();
    for (const err of report?.errors ?? []) {
      errByIdx.set(err.index, err.message);
    }
    const actionByIdx = new Map<number, string>();
    for (const res of report?.results ?? []) {
      if (typeof res.index === "number" && typeof res.action === "string") {
        actionByIdx.set(res.index, res.action);
      }
    }
    const primaryKeys = config.columns.slice(0, 3).map((c) => c.key);
    return preparedRows.slice(0, 100).map((row, idx) => ({
      rowNumber: row.rowNumber,
      summary: primaryKeys
        .map((k) => row.payload[k])
        .filter((v) => v !== undefined && v !== "")
        .map(String)
        .join(" · ") || `Row ${row.rowNumber}`,
      action: actionByIdx.get(idx) ?? "pending",
      issue: errByIdx.get(idx) ?? "",
    }));
  }, [preparedRows, report, config.columns]);

  const previewColumns = useMemo<ColumnDef<PreviewRow>[]>(
    () => [
      tableTextColumn({
        id: "rowNumber",
        header: "Row",
        accessorKey: "rowNumber",
      }),
      tableTextColumn({
        id: "summary",
        header: "Record",
        accessorKey: "summary",
      }),
      {
        id: "action",
        header: "Action",
        cell: ({ row }) => {
          const act = row.original.action;
          const tone =
            act === "error"
              ? "danger"
              : act === "create"
                ? "success"
                : act === "update"
                  ? "info"
                  : "neutral";
          return <Badge tone={tone}>{act}</Badge>;
        },
      },
      tableTextColumn({
        id: "issue",
        header: "Validation note",
        accessorKey: "issue",
        cell: ({ row }) => row.original.issue || "Ready",
      }),
    ],
    [],
  );

  function resetAll() {
    abortRef.current?.abort();
    setFiles([]);
    setSheets(null);
    setSheetName("");
    setMapping({});
    setReport(null);
    setError("");
    setPhase("idle");
    batchKeys.reset();
  }

  async function handleFileSelect(nextFiles: File[]) {
    const file = nextFiles[0];
    setFiles(nextFiles);
    setReport(null);
    setError("");
    batchKeys.reset();
    if (!file) {
      setSheets(null);
      return;
    }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setPhase("parsing");
    try {
      const { parseSpreadsheetWorker } = await import("../../import-engine");
      const parsed = await parseSpreadsheetWorker(
        file.name,
        new Uint8Array(await file.arrayBuffer()),
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      const firstSheet = Object.keys(parsed).find(
        (name) => (parsed[name]?.length ?? 0) > 1,
      );
      if (!firstSheet) {
        setError(
          `No data rows found. Ensure your spreadsheet has a header row and at least one ${config.nounPlural} row.`,
        );
        setSheets(null);
        setPhase("idle");
        return;
      }
      setSheets(parsed);
      setSheetName(firstSheet);
      setMapping(autoMatchColumns(parsed[firstSheet]?.[0] ?? [], config.columns));
      setPhase("idle");
    } catch (err) {
      if (controller.signal.aborted || isAbort(err)) return;
      setError(safeMessage(err));
      setPhase("idle");
    }
  }

  async function runValidation() {
    if (preparedRows.length === 0) return;
    setPhase("checking");
    setError("");
    batchKeys.reset();
    try {
      const batches = chunkList(preparedRows.map((r) => r.payload));
      const parts: BulkImportReport[] = [];
      for (const batch of batches) {
        parts.push(
          await bulkImportApi.run(store.api, context, config.endpoint, {
            rows: batch,
            dry_run: true,
            duplicates,
          }),
        );
      }
      setReport(mergeReports(parts));
      setPhase("idle");
    } catch (err) {
      setError(safeMessage(err));
      setPhase("idle");
    }
  }

  async function runCommit() {
    if (!report || report.errors.length > 0 || preparedRows.length === 0) {
      return;
    }
    setPhase("importing");
    setError("");
    let anyCommitted = false;
    try {
      const batches = chunkList(preparedRows.map((r) => r.payload));
      const parts: BulkImportReport[] = [];
      for (let i = 0; i < batches.length; i++) {
        const batchResult = await bulkImportApi.run(
          store.api,
          context,
          config.endpoint,
          {
            rows: batches[i]!,
            dry_run: false,
            duplicates,
          },
          batchKeys.keyFor(i),
        );
        parts.push(batchResult);
        if (batchResult.created > 0 || batchResult.updated > 0) {
          anyCommitted = true;
          markReportsStaleForResources(queryClient, context, config.resourceKeys);
        }
      }
      const merged = mergeReports(parts);
      setReport(merged);
      await Promise.all(
        config.resourceKeys.map((res) =>
          queryClient.invalidateQueries({ queryKey: queryKey(context, res) }),
        ),
      );
      if (anyCommitted || merged.created > 0 || merged.updated > 0) {
        markReportsStaleForResources(queryClient, context, config.resourceKeys);
      }
      setPhase(merged.errors.length === 0 ? "done" : "idle");
    } catch (err) {
      if (anyCommitted || isUncertainWriteError(err)) {
        markReportsStaleForResources(queryClient, context, config.resourceKeys);
      }
      setError(safeMessage(err));
      setPhase("idle");
    }
  }

  const busy = phase === "parsing" || phase === "checking" || phase === "importing";
  const canCommit =
    Boolean(report) &&
    report!.dry_run &&
    report!.errors.length === 0 &&
    preparedRows.length > 0 &&
    !busy;

  return (
    <Dialog
      open={open}
      size="lg"
      onOpenChange={(next) => {
        if (!next) resetAll();
        onOpenChange(next);
      }}
      title={config.title}
      description={config.description}
      footer={
        <>
          <Button
            type="button"
            variant="secondary"
            disabled={phase === "importing"}
            onClick={() => {
              resetAll();
              onOpenChange(false);
            }}
          >
            {phase === "done" ? "Close" : "Cancel"}
          </Button>
          {phase !== "done" && (
            <>
              <Button
                type="button"
                variant="secondary"
                disabled={preparedRows.length === 0 || busy}
                pending={phase === "checking"}
                onClick={() => void runValidation()}
              >
                Validate rows ({preparedRows.length})
              </Button>
              <Button
                type="button"
                variant="primary"
                disabled={!canCommit}
                pending={phase === "importing"}
                onClick={() => void runCommit()}
              >
                Import {config.nounPlural}
              </Button>
            </>
          )}
        </>
      }
    >
      <div className="space-y-4">
        {error && <InlineAlert tone="error">{error}</InlineAlert>}

        {phase === "done" && report && (
          <InlineAlert tone="success">
            Imported {report.created} created, {report.updated} updated,{" "}
            {report.skipped} skipped.
          </InlineAlert>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm text-muted-foreground">
            Upload `.csv`, `.xlsx`, or `.xls` up to 10 MB.
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() =>
              saveBlob(
                new Blob(["\uFEFF", buildTemplateCsv(config)], {
                  type: "text/csv;charset=utf-8",
                }),
                config.templateFilename,
              )
            }
          >
            <Download size={14} aria-hidden="true" />
            Download CSV template
          </Button>
        </div>

        <FileUpload
          label={`Choose ${config.nounPlural} spreadsheet`}
          accept=".csv,.xlsx,.xls"
          maxSizeBytes={MAX_FILE_BYTES}
          value={files}
          disabled={busy}
          onChange={(next) => void handleFileSelect(next)}
        />

        {sheets && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {Object.keys(sheets).length > 1 && (
              <FormField label="Worksheet">
                <Select
                  id="import-sheet"
                  value={sheetName}
                  onChange={(e) => {
                    const nextSheet = e.target.value;
                    setSheetName(nextSheet);
                    setMapping(
                      autoMatchColumns(
                        sheets[nextSheet]?.[0] ?? [],
                        config.columns,
                      ),
                    );
                    setReport(null);
                  }}
                >
                  {Object.keys(sheets).map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </Select>
              </FormField>
            )}
            <FormField label="Existing records">
              <Select
                id="import-duplicates"
                value={duplicates}
                onChange={(e) => {
                  setDuplicates(e.target.value as BulkDuplicateMode);
                  setReport(null);
                }}
              >
                <option value="update">Update existing matches</option>
                <option value="skip">Skip existing matches</option>
              </Select>
            </FormField>
          </div>
        )}

        {headers.length > 0 && (
          <div className="space-y-3">
            <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Column mapping
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {config.columns.map((col) => (
                <FormField
                  key={col.key}
                  label={col.label}
                  required={col.required}
                >
                  <Select
                    id={`map-${col.key}`}
                    value={
                      mapping[col.key] === null || mapping[col.key] === undefined
                        ? ""
                        : String(mapping[col.key])
                    }
                    onChange={(e) => {
                      const val = e.target.value;
                      setMapping((prev) => ({
                        ...prev,
                        [col.key]: val === "" ? null : Number(val),
                      }));
                      setReport(null);
                    }}
                  >
                    <option value="">Not mapped</option>
                    {headers.map((h, idx) => (
                      <option key={idx} value={String(idx)}>
                        {String(h || `Column ${idx + 1}`)}
                      </option>
                    ))}
                  </Select>
                </FormField>
              ))}
            </div>
          </div>
        )}

        {report && (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              <Badge tone="success">Create: {report.created}</Badge>
              <Badge tone="info">Update: {report.updated}</Badge>
              <Badge tone="neutral">Skip: {report.skipped}</Badge>
              {report.errors.length > 0 && (
                <Badge tone="danger">Errors: {report.errors.length}</Badge>
              )}
            </div>
            <DataTable<PreviewRow>
              mode="client"
              variant="embedded"
              label="Import validation preview"
              itemLabel={["row", "rows"]}
              data={previewData}
              columns={previewColumns}
              getRowId={(r) => String(r.rowNumber)}
            />
          </div>
        )}
      </div>
    </Dialog>
  );
}
