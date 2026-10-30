import { useEffect, useMemo, useRef, useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { Download } from "lucide-react";
import {
  Badge,
  Button,
  DataTable,
  Dialog,
  FileUpload,
  FormField,
  InlineAlert,
  MoneyText,
  Select,
  type BadgeProps,
} from "../../design-system";
import { ApiError, isAbort, safeMessage } from "../../api/errors";
import {
  PRICE_BATCH_SIZE,
  useUpdatePriceListItems,
  type PriceUpdateAction,
  type PriceUpdateReport,
  type PriceUpdateRow,
} from "../../api/price-lists";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { formatNumber } from "../../domain/number-format";
import type { SpreadsheetSheets } from "../../import-engine";
import { chunk } from "./import-model";
import {
  buildPriceRows,
  matchPriceColumns,
  mergePriceReports,
  priceTemplateCsv,
  type MergedPriceReport,
  type PriceColumns,
} from "./price-import-model";

/** Same ceiling the spreadsheet reader enforces (10 MB). */
const MAX_FILE_BYTES = 10 * 1024 * 1024;
type Phase = "idle" | "parsing" | "checking" | "importing" | "done";
type RowAction = PriceUpdateAction | "pending" | "not_found" | "left_out";

type Checked = {
  merged: MergedPriceReport;
  /** Row numbers of the rows that were dry-run, in order; merged indexes refer to this list. */
  sent: number[];
};
type Outcome = {
  created: number;
  updated: number;
  removed: number;
  unchanged: number;
  failure: {
    batch: number;
    firstRow: number;
    lastRow: number;
    message: string;
    rowErrors: { rowNumber: number; message: string }[];
  } | null;
  batchesDone: number;
  batchesTotal: number;
};
type PreviewRow = {
  rowNumber: number;
  sku: string;
  price: number | null;
  action: RowAction;
  issues: string;
};

const actionBadge: Record<
  RowAction,
  { label: string; tone: NonNullable<BadgeProps["tone"]> }
> = {
  create: { label: "New price", tone: "success" },
  update: { label: "Price changes", tone: "info" },
  remove: { label: "Price removed", tone: "info" },
  unchanged: { label: "Same price", tone: "neutral" },
  not_found: { label: "Not found", tone: "warning" },
  error: { label: "Error", tone: "danger" },
  left_out: { label: "Left out", tone: "neutral" },
  pending: { label: "Not checked yet", tone: "neutral" },
};

function downloadTemplate() {
  const url = URL.createObjectURL(
    new Blob([priceTemplateCsv], { type: "text/csv;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = "price-list-template.csv";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

const count = (value: number) => formatNumber(value);

/**
 * Import prices into one list from a CSV or Excel file: items are matched by SKU. The file is checked with a dry run
 * first (what changes, what stays, which SKUs are not found); nothing is saved until the person confirms.
 */
export function PriceImportDialog({
  listId,
  listName,
  currency,
  close,
}: {
  listId: number;
  listName: string;
  currency: string;
  close: () => void;
}) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const updater = useUpdatePriceListItems();
  const [phase, setPhase] = useState<Phase>("idle");
  const [files, setFiles] = useState<File[]>([]);
  const [sheets, setSheets] = useState<SpreadsheetSheets | null>(null);
  const [sheetName, setSheetName] = useState("");
  const [columns, setColumns] = useState<PriceColumns | null>(null);
  const [skipInvalid, setSkipInvalid] = useState(false);
  const [checked, setChecked] = useState<Checked | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [error, setError] = useState("");
  const owner = useRef(new AbortController());
  useEffect(() => {
    const controller = new AbortController();
    owner.current = controller;
    return () => controller.abort();
  }, []);

  const grid = useMemo(
    () => (sheets && sheetName ? (sheets[sheetName] ?? []) : []),
    [sheets, sheetName],
  );
  const headers = grid[0] ?? [];
  const rows = useMemo(
    () => (columns ? buildPriceRows(grid.slice(1), columns, currency) : []),
    [grid, columns, currency],
  );
  const sendable = useMemo(
    () => rows.filter((row) => row.payload !== null),
    [rows],
  );
  const requiredMissing =
    columns === null || columns.sku === null || columns.price === null;
  const busy =
    phase === "parsing" || phase === "checking" || phase === "importing";

  const preview = useMemo<PreviewRow[]>(() => {
    const serverErrors = new Map<number, { field: string; message: string }[]>();
    for (const item of checked?.merged.errors ?? []) {
      const list = serverErrors.get(item.index) ?? [];
      list.push({ field: item.field, message: item.message });
      serverErrors.set(item.index, list);
    }
    const sentIndex = new Map(
      (checked?.sent ?? []).map((rowNumber, index) => [rowNumber, index]),
    );
    const list = rows.map((row): PreviewRow => {
      const index = sentIndex.get(row.rowNumber);
      const server = index === undefined ? [] : (serverErrors.get(index) ?? []);
      const notFound =
        server.length > 0 && server.every((item) => item.field === "sku");
      const issues = [...row.errors, ...server.map((item) => item.message)];
      let action: RowAction = "pending";
      if (row.errors.length > 0) action = "error";
      else if (row.leftOut) action = "left_out";
      else if (server.length > 0) action = notFound ? "not_found" : "error";
      else if (index !== undefined && checked)
        action = checked.merged.actions.get(index) ?? "pending";
      return {
        rowNumber: row.rowNumber,
        sku: row.sku,
        price: row.price,
        action: action,
        issues: row.leftOut ? "No price in this row" : issues.join("; "),
      };
    });
    // Problems first so they are on the first page of the preview.
    const problem = (row: PreviewRow) =>
      row.action === "error" || row.action === "not_found";
    return [...list.filter(problem), ...list.filter((row) => !problem(row))];
  }, [rows, checked]);
  const problemRows = preview.filter(
    (row) => row.action === "error" || row.action === "not_found",
  ).length;
  const notFoundRows = preview.filter((row) => row.action === "not_found").length;
  const leftOutRows = rows.filter((row) => row.leftOut).length;

  function resetCheck() {
    setChecked(null);
    setOutcome(null);
    setError("");
  }

  async function readFile(file: File) {
    const controller = owner.current;
    setPhase("parsing");
    resetCheck();
    setSheets(null);
    setColumns(null);
    try {
      const { parseSpreadsheetWorker } = await import("../../import-engine");
      const result = await parseSpreadsheetWorker(
        file.name,
        new Uint8Array(await file.arrayBuffer()),
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      const first = Object.keys(result).find(
        (name) => (result[name]?.length ?? 0) > 0,
      );
      if (!first) {
        setError(
          "The file has no rows. Add a heading row with SKU and Price, then choose it again.",
        );
        setPhase("idle");
        return;
      }
      setSheets(result);
      setSheetName(first);
      setColumns(matchPriceColumns(result[first]?.[0] ?? []));
      setPhase("idle");
    } catch (caught) {
      if (controller.signal.aborted || isAbort(caught)) return;
      setError(
        caught instanceof Error && caught.message
          ? caught.message
          : "This file could not be read.",
      );
      setPhase("idle");
    }
  }

  function chooseSheet(name: string) {
    setSheetName(name);
    setColumns(matchPriceColumns(sheets?.[name]?.[0] ?? []));
    resetCheck();
  }

  function mapColumn(key: keyof PriceColumns, value: string) {
    setColumns((previous) =>
      previous
        ? { ...previous, [key]: value === "" ? null : Number(value) }
        : previous,
    );
    resetCheck();
  }

  async function checkFile() {
    if (sendable.length === 0) return;
    setPhase("checking");
    resetCheck();
    try {
      const run = updater.run;
      const reports: PriceUpdateReport[] = [];
      for (const batch of chunk(sendable, PRICE_BATCH_SIZE)) {
        const report = await run(
          listId,
          batch.map((row) => row.payload as PriceUpdateRow),
          { dryRun: true },
        );
        if (!store.isCurrent(context)) return;
        if (!report) {
          setError(safeMessage(updater.lastError.current));
          return;
        }
        reports.push(report);
      }
      setChecked({
        merged: mergePriceReports(reports),
        sent: sendable.map((row) => row.rowNumber),
      });
    } finally {
      if (store.isCurrent(context)) setPhase("idle");
    }
  }

  async function commit() {
    if (!checked) return;
    const failedIndexes = new Set(checked.merged.errors.map((e) => e.index));
    const send = sendable.filter((_, index) => !failedIndexes.has(index));
    const batches = chunk(send, PRICE_BATCH_SIZE);
    const result: Outcome = {
      created: 0,
      updated: 0,
      removed: 0,
      unchanged: 0,
      failure: null,
      batchesDone: 0,
      batchesTotal: batches.length,
    };
    setPhase("importing");
    setError("");
    const run = updater.run;
    for (const [number, batch] of batches.entries()) {
      const payloads = batch.map((row) => row.payload as PriceUpdateRow);
      const report = await run(listId, payloads, { dryRun: false });
      if (!store.isCurrent(context)) return;
      if (report) {
        result.created += report.created;
        result.updated += report.updated;
        result.removed += report.removed;
        result.unchanged += report.unchanged;
        result.batchesDone += 1;
        continue;
      }
      const caught = updater.lastError.current;
      result.failure = {
        batch: number + 1,
        firstRow: batch[0]?.rowNumber ?? 0,
        lastRow: batch[batch.length - 1]?.rowNumber ?? 0,
        message: safeMessage(caught),
        rowErrors: [],
      };
      if (caught instanceof ApiError && caught.status === 422) {
        // A refused batch wrote nothing; a dry run of the same rows says which rows are at fault.
        const dry = await run(listId, payloads, { dryRun: true });
        if (dry)
          result.failure.rowErrors = dry.errors.map((item) => ({
            rowNumber: batch[item.index]?.rowNumber ?? 0,
            message: item.message,
          }));
      }
      break;
    }
    if (!store.isCurrent(context)) return;
    setOutcome(result);
    setPhase("done");
  }

  const tableColumns: ColumnDef<PreviewRow>[] = [
    {
      id: "row",
      header: "Row",
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) => row.original.rowNumber,
    },
    {
      id: "sku",
      header: "SKU",
      enableSorting: false,
      cell: ({ row }) => row.original.sku || "—",
    },
    {
      id: "price",
      header: "Price",
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) =>
        row.original.price === null ? (
          "—"
        ) : (
          <MoneyText minor={row.original.price} currency={currency} />
        ),
    },
    {
      id: "action",
      header: "Result",
      enableSorting: false,
      cell: ({ row }) => {
        const badge = actionBadge[row.original.action];
        return <Badge tone={badge.tone}>{badge.label}</Badge>;
      },
    },
    {
      id: "issues",
      header: "Problem",
      enableSorting: false,
      cell: ({ row }) => row.original.issues || "—",
    },
  ];

  const willChange = checked
    ? checked.merged.created + checked.merged.updated + checked.merged.removed
    : 0;
  const blocked =
    problemRows > 0 && !skipInvalid
      ? "Fix the rows with problems in your file, or choose to leave them out."
      : "";
  const headingOptions = headers.map((heading, column) => (
    <option key={column} value={column}>
      {heading.trim() || `Column ${column + 1}`}
    </option>
  ));

  return (
    <Dialog
      open
      size="lg"
      title="Import prices"
      description={`Set prices in ${listName} from a CSV or Excel file. Items are matched by SKU and prices are in your organization currency.`}
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={close}>
            {phase === "done" ? "Close" : "Cancel"}
          </Button>
          {phase !== "done" && sheets && !checked && (
            <Button
              onClick={() => void checkFile()}
              pending={phase === "checking"}
              disabled={busy || requiredMissing || sendable.length === 0}
            >
              Check file
            </Button>
          )}
          {phase !== "done" && checked && (
            <Button
              onClick={() => void commit()}
              pending={phase === "importing"}
              disabled={busy || willChange === 0 || blocked !== ""}
            >
              {`Save ${count(willChange)} ${willChange === 1 ? "price" : "prices"}`}
            </Button>
          )}
        </>
      }
    >
      <div className="field-stack">
        {phase !== "done" && (
          <>
            <FileUpload
              label="Spreadsheet file"
              value={files}
              onChange={(next) => {
                setFiles(next);
                const file = next[0];
                if (file) void readFile(file);
                else {
                  setSheets(null);
                  setColumns(null);
                  resetCheck();
                }
              }}
              accept=".csv,.xlsx"
              maxSizeBytes={MAX_FILE_BYTES}
              disabled={busy}
              hint="The first row must hold the column headings, including SKU and Price."
            />
            <div>
              <Button variant="ghost" onClick={downloadTemplate}>
                <Download aria-hidden="true" />
                Download CSV template
              </Button>
            </div>
          </>
        )}
        {error && <InlineAlert tone="error">{error}</InlineAlert>}
        {sheets && columns && phase !== "done" && (
          <>
            {Object.keys(sheets).length > 1 && (
              <FormField label="Sheet">
                <Select
                  value={sheetName}
                  disabled={busy}
                  onChange={(event) => chooseSheet(event.target.value)}
                >
                  {Object.keys(sheets).map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </Select>
              </FormField>
            )}
            <fieldset className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <legend className="field-label">Match your columns</legend>
              <FormField label="SKU" required>
                <Select
                  value={columns.sku === null ? "" : String(columns.sku)}
                  disabled={busy}
                  onChange={(event) => mapColumn("sku", event.target.value)}
                >
                  <option value="">Not in my file</option>
                  {headingOptions}
                </Select>
              </FormField>
              <FormField label="Price" required>
                <Select
                  value={columns.price === null ? "" : String(columns.price)}
                  disabled={busy}
                  onChange={(event) => mapColumn("price", event.target.value)}
                >
                  <option value="">Not in my file</option>
                  {headingOptions}
                </Select>
              </FormField>
            </fieldset>
            {requiredMissing && (
              <InlineAlert tone="warning">
                Match the SKU and Price columns to continue.
              </InlineAlert>
            )}
            {!requiredMissing && (
              <>
                <p aria-live="polite">
                  {checked
                    ? `Checked ${count(rows.length)} rows: ${count(willChange)} will change, ${count(checked.merged.unchanged)} stay the same, ${count(notFoundRows)} not found, ${count(problemRows - notFoundRows)} with other problems${leftOutRows > 0 ? `, ${count(leftOutRows)} left out (no price)` : ""}.`
                    : `${count(rows.length)} rows found. Check the file to see what will happen to each row.`}
                </p>
                <DataTable
                  mode="client"
                  variant="embedded"
                  label="Import preview"
                  itemLabel={["row", "rows"]}
                  data={preview}
                  columns={tableColumns}
                  getRowId={(row) => String(row.rowNumber)}
                  pageSize={10}
                  mobileCards={false}
                  emptyTitle="No rows to import"
                  emptyDescription="The file has no rows under the headings."
                />
                {problemRows > 0 && (
                  <FormField label="Rows with problems">
                    <Select
                      value={skipInvalid ? "leave-out" : "block"}
                      disabled={busy}
                      onChange={(event) =>
                        setSkipInvalid(event.target.value === "leave-out")
                      }
                    >
                      <option value="block">Stop: I will fix my file</option>
                      <option value="leave-out">
                        Leave those rows out and save the rest
                      </option>
                    </Select>
                  </FormField>
                )}
                {blocked && checked && (
                  <InlineAlert tone="warning">{blocked}</InlineAlert>
                )}
              </>
            )}
          </>
        )}
        {phase === "importing" && (
          <p role="status">Saving prices. Keep this window open.</p>
        )}
        {phase === "done" && outcome && (
          <section aria-label="Import report" className="field-stack">
            <InlineAlert tone={outcome.failure ? "error" : "success"}>
              {outcome.failure
                ? `The import stopped. ${count(outcome.created)} new prices, ${count(outcome.updated)} changed prices and ${count(outcome.unchanged)} unchanged were saved before the problem.`
                : `Import finished: ${count(outcome.created)} new prices, ${count(outcome.updated)} changed, ${count(outcome.unchanged)} unchanged.`}
            </InlineAlert>
            {outcome.failure && (
              <>
                <p>
                  {`Batch ${outcome.failure.batch} of ${outcome.batchesTotal} (rows ${count(outcome.failure.firstRow)} to ${count(outcome.failure.lastRow)}) was not saved and nothing from it was changed. ${outcome.failure.message}`}
                </p>
                {outcome.failure.rowErrors.length > 0 && (
                  <ul aria-label="Rows with problems">
                    {outcome.failure.rowErrors.map((item, index) => (
                      <li key={index}>
                        {`Row ${count(item.rowNumber)}: ${item.message}`}
                      </li>
                    ))}
                  </ul>
                )}
                <p>
                  {`Batches before it (${count(outcome.batchesDone)}) are saved. Fix the file and import it again; prices already saved are matched, so nothing is duplicated.`}
                </p>
              </>
            )}
          </section>
        )}
      </div>
    </Dialog>
  );
}
