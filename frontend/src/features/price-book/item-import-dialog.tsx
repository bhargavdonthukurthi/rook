import { useEffect, useMemo, useRef, useState } from "react";
import { useForm } from "react-hook-form";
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
  MoneyText,
  RHFCheckbox,
  Select,
  type BadgeProps,
} from "../../design-system";
import {
  IMPORT_BATCH_SIZE,
  itemsApi,
  type DuplicateRule,
  type ImportAction,
  type ItemPayload,
} from "../../api/items";
import { ApiError, isAbort, safeMessage } from "../../api/errors";
import { saveBlob } from "../../api/exports";
import { useBatchKeys } from "../../api/idempotency";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { useWorkspace } from "../../app/workspace-context";
import { formatNumber } from "../../domain/number-format";
import { formatQuantity } from "../../domain/quantity";
import type { SpreadsheetSheets } from "../../import-engine";
import {
  buildImportRows,
  chunk,
  importFields,
  importTemplateCsv,
  importTemplateWithStockCsv,
  matchColumns,
  mergeReports,
  plainOpeningStockNote,
  withoutOpeningStock,
  type ColumnMapping,
  type ImportFieldKey,
  type MergedReport,
} from "./import-model";
import { planSkus, skuPrefix } from "./sku-model";

/** Same ceiling the spreadsheet reader enforces (10 MB); shown in the file field before reading. */
const MAX_FILE_BYTES = 10 * 1024 * 1024;

type Phase = "idle" | "parsing" | "checking" | "importing" | "done";

type Checked = {
  merged: MergedReport;
  /** The rows that were sent to the dry run, in order; `merged` indexes refer to this list. */
  sent: { rowNumber: number }[];
  /** SKUs created for rows that had none, by spreadsheet row number. Empty unless the option was on. */
  generated: ReadonlyMap<number, string>;
};

type Failure = {
  /** The server refused the batch (a 4xx answer), so nothing from it was saved. Otherwise the answer was lost and the batch may have been saved. */
  refused: boolean;
  batch: number;
  firstRow: number;
  lastRow: number;
  message: string;
  rowErrors: { rowNumber: number; message: string }[];
};

type Outcome = {
  created: number;
  updated: number;
  skipped: number;
  openingStockSet: number;
  batchesDone: number;
  batchesTotal: number;
  failure: Failure | null;
};

type PreviewRow = {
  rowNumber: number;
  name: string;
  sku: string;
  skuGenerated: boolean;
  price: number | null;
  /** Thousandths of the item's unit; null when the row has none. */
  openingStock: number | null;
  action: ImportAction | "pending";
  issues: string;
};

const actionBadge: Record<
  PreviewRow["action"],
  { label: string; tone: NonNullable<BadgeProps["tone"]> }
> = {
  create: { label: "New item", tone: "success" },
  update: { label: "Update", tone: "info" },
  skip: { label: "Skip (already exists)", tone: "neutral" },
  error: { label: "Error", tone: "danger" },
  pending: { label: "Not checked yet", tone: "neutral" },
};

function downloadTemplate(withStock: boolean) {
  saveBlob(
    new Blob([withStock ? importTemplateWithStockCsv : importTemplateCsv], {
      type: "text/csv;charset=utf-8",
    }),
    "price-book-template.csv",
  );
}

function plural(value: number, one: string, many: string) {
  return `${formatNumber(value)} ${value === 1 ? one : many}`;
}

/** A definite refusal: the server answered 4xx (422, 409, 403...), so the batch was not saved. A timeout (408) or a lost answer is not. */
function wasRefused(caught: unknown) {
  return (
    caught instanceof ApiError &&
    caught.status >= 400 &&
    caught.status < 500 &&
    caught.status !== 408
  );
}

function count(value: number) {
  return formatNumber(value);
}

export function ItemImportDialog({ close }: { close: () => void }) {
  const { store } = useAuth();
  const { context, organization, modules } = useWorkspace();
  const cache = useQueryClient();
  const currency = organization.currency;
  // The Opening stock column needs the inventory module; without it the column is not offered and never read.
  const showStock = modules.includes("inventory");
  const [phase, setPhase] = useState<Phase>("idle");
  const [files, setFiles] = useState<File[]>([]);
  const [sheets, setSheets] = useState<SpreadsheetSheets | null>(null);
  const [sheetName, setSheetName] = useState("");
  const [mapping, setMapping] = useState<ColumnMapping | null>(null);
  const [onDuplicate, setOnDuplicate] = useState<DuplicateRule>("update");
  const [skipInvalid, setSkipInvalid] = useState(false);
  const [createSkus, setCreateSkus] = useState(false);
  const skuForm = useForm({ defaultValues: { createSkus: false } });
  const [checked, setChecked] = useState<Checked | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState("");
  const batchKeys = useBatchKeys();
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
    () =>
      mapping
        ? buildImportRows(
            grid.slice(1),
            showStock ? mapping : withoutOpeningStock(mapping),
            currency,
          )
        : [],
    [grid, mapping, currency, showStock],
  );
  const sendable = useMemo(
    () => rows.filter((row) => row.payload !== null),
    [rows],
  );
  const localErrors = rows.length - sendable.length;
  const requiredMissing =
    mapping === null ||
    importFields.some((field) => field.required && mapping[field.key] === null);
  const busy =
    phase === "parsing" || phase === "checking" || phase === "importing";

  const preview = useMemo<PreviewRow[]>(() => {
    const serverErrors = new Map<number, string[]>();
    for (const item of checked?.merged.errors ?? []) {
      const list = serverErrors.get(item.index) ?? [];
      list.push(item.message);
      serverErrors.set(item.index, list);
    }
    const stockNotes = new Map<number, string[]>();
    for (const item of checked?.merged.warnings ?? []) {
      const note = plainOpeningStockNote(item.message);
      if (!note) continue;
      stockNotes.set(item.index, [...(stockNotes.get(item.index) ?? []), note]);
    }
    const sentIndex = new Map(
      (checked?.sent ?? []).map((row, index) => [row.rowNumber, index]),
    );
    const list = rows.map((row): PreviewRow => {
      const index = sentIndex.get(row.rowNumber);
      const server = index === undefined ? [] : (serverErrors.get(index) ?? []);
      const notes = index === undefined ? [] : (stockNotes.get(index) ?? []);
      const issues = [...row.errors.map((e) => e.message), ...server];
      const action =
        issues.length > 0
          ? "error"
          : index === undefined || !checked
            ? "pending"
            : (checked.merged.actions.get(index) ?? "pending");
      const generated = checked?.generated.get(row.rowNumber);
      return {
        rowNumber: row.rowNumber,
        name: row.name,
        sku: generated ?? row.payload?.sku ?? "",
        skuGenerated: generated !== undefined,
        price: row.payload?.price_minor ?? null,
        openingStock: row.openingStockMilli,
        action,
        issues: [...issues, ...notes].join("; "),
      };
    });
    // Problems first so they are on the first page of the preview.
    return [
      ...list.filter((row) => row.action === "error"),
      ...list.filter((row) => row.action !== "error"),
    ];
  }, [rows, checked]);
  const problemRows = preview.filter((row) => row.action === "error").length;

  function resetCheck() {
    batchKeys.reset();
    setChecked(null);
    setOutcome(null);
    setError("");
  }

  async function readFile(file: File) {
    const controller = owner.current;
    setPhase("parsing");
    resetCheck();
    setSheets(null);
    setMapping(null);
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
          "The file has no rows. Add a heading row and your items, then choose it again.",
        );
        setPhase("idle");
        return;
      }
      setSheets(result);
      setSheetName(first);
      setMapping(matchColumns(result[first]?.[0] ?? []));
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
    setMapping(matchColumns(sheets?.[name]?.[0] ?? []));
    resetCheck();
  }

  function mapField(key: ImportFieldKey, value: string) {
    setMapping((previous) =>
      previous
        ? { ...previous, [key]: value === "" ? null : Number(value) }
        : previous,
    );
    resetCheck();
  }

  /** The payload as it is sent: with the generated SKU when this row got one. */
  function payloadFor(
    row: { rowNumber: number; payload: ItemPayload | null },
    generated: ReadonlyMap<number, string>,
  ): ItemPayload {
    const sku = generated.get(row.rowNumber);
    return sku === undefined ? row.payload! : { ...row.payload!, sku };
  }

  async function checkFile() {
    if (sendable.length === 0) return;
    setPhase("checking");
    resetCheck();
    try {
      const dryRun = async (payloads: ItemPayload[]) => {
        const reports = [];
        for (const batch of chunk(payloads)) {
          reports.push(
            await itemsApi.importBatch(store.api, context, batch, {
              dryRun: true,
              onDuplicate,
            }),
          );
          if (!store.isCurrent(context)) return null;
        }
        return mergeReports(reports);
      };
      let merged = await dryRun(sendable.map((row) => row.payload!));
      if (!merged) return;
      const generated = new Map<number, string>();
      if (createSkus) {
        // Only rows that would become new items get a SKU: a row without one that matches an existing item by name must
        // keep matching it (a SKU would turn it into a second item).
        const actions = merged.actions;
        const needing = sendable.filter(
          (row, index) => !row.payload!.sku && actions.get(index) === "create",
        );
        if (needing.length > 0) {
          // One suggestion per prefix; the rest of that prefix's rows count up from it inside this file.
          const suggestions = new Map<string, string>();
          for (const row of needing) {
            const prefix = skuPrefix(row.payload!.category);
            if (suggestions.has(prefix)) continue;
            const { sku } = await itemsApi.suggestSku(store.api, context, {
              category: row.payload!.category,
            });
            if (!store.isCurrent(context)) return;
            suggestions.set(prefix, sku);
          }
          const skus = planSkus(
            needing.map((row) => row.payload!.category),
            suggestions,
          );
          needing.forEach((row, index) =>
            generated.set(row.rowNumber, skus[index]!),
          );
          // Check again with the new SKUs so the preview and the report describe exactly what will be sent.
          merged = await dryRun(
            sendable.map((row) => payloadFor(row, generated)),
          );
          if (!merged) return;
        }
      }
      setChecked({
        merged,
        sent: sendable.map((row) => ({ rowNumber: row.rowNumber })),
        generated,
      });
    } catch (caught) {
      if (store.isCurrent(context) && !isAbort(caught))
        setError(safeMessage(caught));
    } finally {
      if (store.isCurrent(context)) setPhase("idle");
    }
  }

  async function commit() {
    if (!checked) return;
    const failedIndexes = new Set(checked.merged.errors.map((e) => e.index));
    const send = sendable.filter((_, index) => !failedIndexes.has(index));
    const batches = chunk(send);
    const total = send.length;
    const result: Outcome = {
      created: 0,
      updated: 0,
      skipped: 0,
      openingStockSet: 0,
      batchesDone: 0,
      batchesTotal: batches.length,
      failure: null,
    };
    setPhase("importing");
    setProgress(0);
    setError("");
    let done = 0;
    for (const [number, batch] of batches.entries()) {
      const firstRow = send[number * IMPORT_BATCH_SIZE]!.rowNumber;
      const lastRow =
        send[number * IMPORT_BATCH_SIZE + batch.length - 1]!.rowNumber;
      try {
        const report = await itemsApi.importBatch(
          store.api,
          context,
          batch.map((row) => payloadFor(row, checked.generated)),
          {
            dryRun: false,
            onDuplicate,
            idempotencyKey: batchKeys.keyFor(number),
          },
        );
        if (!store.isCurrent(context)) return;
        batchKeys.done(number);
        result.created += report.created;
        result.updated += report.updated;
        result.skipped += report.skipped;
        result.openingStockSet += report.opening_stock_set ?? 0;
        result.batchesDone += 1;
        done += batch.length;
        setProgress(Math.round((done / total) * 100));
      } catch (caught) {
        if (!store.isCurrent(context) || isAbort(caught)) return;
        const failure: Failure = {
          refused: wasRefused(caught),
          batch: number + 1,
          firstRow,
          lastRow,
          message: safeMessage(caught),
          rowErrors: [],
        };
        if (caught instanceof ApiError && caught.status === 422) {
          // A refused batch wrote nothing; a dry run of the same rows says which rows are at fault.
          try {
            const dry = await itemsApi.importBatch(
              store.api,
              context,
              batch.map((row) => payloadFor(row, checked.generated)),
              { dryRun: true, onDuplicate },
            );
            failure.rowErrors = dry.errors.map((item) => ({
              rowNumber: batch[item.index]?.rowNumber ?? firstRow,
              message: item.message,
            }));
          } catch {
            // The generic message above stands.
          }
        }
        result.failure = failure;
        break;
      }
    }
    if (!store.isCurrent(context)) return;
    // A batch whose answer was lost may have been saved, so the lists are read again then too.
    if (result.batchesDone > 0 || (result.failure && !result.failure.refused)) {
      await Promise.all(
        ["items", "stock", "stock-movements", "stock-summary", "reports"].map((resource) =>
          cache.invalidateQueries({ queryKey: queryKey(context, resource) }),
        ),
      );
    }
    setOutcome(result);
    setProgress(null);
    setPhase("done");
  }

  const stockColumn: ColumnDef<PreviewRow>[] = showStock
    ? [
        {
          id: "opening_stock",
          header: "Opening stock",
          enableSorting: false,
          meta: { align: "right" },
          cell: ({ row }) =>
            row.original.openingStock === null
              ? "—"
              : formatQuantity(row.original.openingStock),
        },
      ]
    : [];
  const columns: ColumnDef<PreviewRow>[] = [
    {
      id: "row",
      header: "Row",
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) => row.original.rowNumber,
    },
    {
      id: "name",
      header: "Name",
      enableSorting: false,
      cell: ({ row }) => row.original.name || "—",
    },
    {
      id: "sku",
      header: "SKU",
      enableSorting: false,
      cell: ({ row }) =>
        row.original.sku
          ? row.original.skuGenerated
            ? `${row.original.sku} (generated)`
            : row.original.sku
          : "—",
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
    ...stockColumn,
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

  const toImport = checked
    ? checked.merged.created + checked.merged.updated
    : 0;
  const blocked =
    problemRows > 0 && !skipInvalid
      ? "Fix the rows with problems in your file, or choose to leave them out."
      : "";

  return (
    <Dialog
      open
      size="lg"
      title="Import items"
      description="Add or update items from a CSV or Excel file. Prices in the file are in your organization currency."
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
              disabled={busy || toImport === 0 || blocked !== ""}
            >
              {`Import ${count(toImport)} ${toImport === 1 ? "item" : "items"}`}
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
                  setMapping(null);
                  resetCheck();
                }
              }}
              accept=".csv,.xlsx"
              maxSizeBytes={MAX_FILE_BYTES}
              disabled={busy}
              hint="The first row must hold the column headings."
              progress={phase === "importing" ? progress : null}
            />
            <div>
              <Button
                variant="ghost"
                onClick={() => downloadTemplate(showStock)}
              >
                <Download aria-hidden="true" />
                Download CSV template
              </Button>
            </div>
          </>
        )}
        {error && <InlineAlert tone="error">{error}</InlineAlert>}
        {sheets && mapping && phase !== "done" && (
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
              {importFields
                .filter((field) => showStock || field.key !== "opening_stock")
                .map((field) => (
                  <FormField
                    key={field.key}
                    label={field.label}
                    required={field.required}
                  >
                    <Select
                      value={
                        mapping[field.key] === null
                          ? ""
                          : String(mapping[field.key])
                      }
                      disabled={busy}
                      onChange={(event) =>
                        mapField(field.key, event.target.value)
                      }
                    >
                      <option value="">Not in my file</option>
                      {headers.map((heading, column) => (
                        <option key={column} value={column}>
                          {heading.trim() || `Column ${column + 1}`}
                        </option>
                      ))}
                    </Select>
                  </FormField>
                ))}
            </fieldset>
            <FormField
              label="When an item already exists"
              hint="Items match by SKU, or by name when the row has no SKU."
            >
              <Select
                value={onDuplicate}
                disabled={busy}
                onChange={(event) => {
                  setOnDuplicate(event.target.value as DuplicateRule);
                  resetCheck();
                }}
              >
                <option value="update">Update the existing item</option>
                <option value="skip">Skip the row</option>
              </Select>
            </FormField>
            <RHFCheckbox
              control={skuForm.control}
              name="createSkus"
              label="Create a SKU for rows that have none"
              hint="New items get a code such as GRO-0001, based on their category (ITM-0001 without one). Items that already exist are not changed."
              disabled={busy}
              onValueChange={(next) => {
                setCreateSkus(next);
                resetCheck();
              }}
            />
            {requiredMissing && (
              <InlineAlert tone="warning">
                Match the Name and Price columns to continue.
              </InlineAlert>
            )}
            {!requiredMissing && (
              <>
                <p aria-live="polite">
                  {checked
                    ? `Checked ${count(rows.length)} rows: ${count(checked.merged.created)} new, ${count(checked.merged.updated)} updated, ${count(checked.merged.skipped)} already there, ${count(problemRows)} with problems.${checked.merged.openingStockSet > 0 ? ` Opening stock will be recorded for ${count(checked.merged.openingStockSet)} ${checked.merged.openingStockSet === 1 ? "item" : "items"}.` : ""}`
                    : `${count(rows.length)} rows found, ${count(localErrors)} with problems. Check the file to see what will happen to each row.`}
                </p>
                <DataTable
                  mode="client"
                  variant="embedded"
                  label="Import preview"
                  itemLabel={["row", "rows"]}
                  data={preview}
                  columns={columns}
                  getRowId={(row) => String(row.rowNumber)}
                  pageSize={10}
                  mobileCards={false}
                  emptyTitle="No rows to import"
                  emptyDescription="The file has no item rows under the headings."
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
                        Leave those rows out and import the rest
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
          <p role="status">
            Importing items ({progress ?? 0}% done). Keep this window open.
          </p>
        )}
        {phase === "done" && outcome && (
          <section aria-label="Import report" className="field-stack">
            <InlineAlert tone={outcome.failure ? "error" : "success"}>
              {outcome.failure
                ? `The import stopped. So far ${plural(outcome.created, "item", "items")} added, ${count(outcome.updated)} updated and ${count(outcome.skipped)} already there.`
                : `Import finished: ${plural(outcome.created, "item", "items")} added, ${count(outcome.updated)} updated, ${count(outcome.skipped)} already there.${outcome.openingStockSet > 0 ? ` Opening stock recorded for ${count(outcome.openingStockSet)} ${outcome.openingStockSet === 1 ? "item" : "items"}.` : ""}`}
            </InlineAlert>
            {outcome.failure && (
              <>
                <p>
                  {outcome.failure.refused
                    ? `Batch ${outcome.failure.batch} of ${outcome.batchesTotal} (rows ${count(outcome.failure.firstRow)} to ${count(outcome.failure.lastRow)}) was not imported and nothing from it was saved. ${outcome.failure.message}`
                    : `Batch ${outcome.failure.batch} of ${outcome.batchesTotal} (rows ${count(outcome.failure.firstRow)} to ${count(outcome.failure.lastRow)}) may have been saved. Check the item list before importing again. ${outcome.failure.message}`}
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
                  {`Batches before it (${count(outcome.batchesDone)}) are saved. Fix the file and import it again; existing items are matched, so nothing is duplicated.`}
                </p>
              </>
            )}
          </section>
        )}
      </div>
    </Dialog>
  );
}
