import { useEffect, useMemo, useRef, useState } from "react";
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
  Select,
  type BadgeProps,
} from "../../design-system";
import {
  CUSTOMER_IMPORT_BATCH_SIZE,
  customerImportApi,
  refreshAfterCustomerImport,
  type CustomerDuplicateRule,
  type CustomerImportAction,
  type CustomerImportRow,
} from "../../api/customer-import";
import { ApiError, isAbort, safeMessage } from "../../api/errors";
import { saveBlob } from "../../api/exports";
import { useBatchKeys } from "../../api/idempotency";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { formatNumber } from "../../domain/number-format";
import type { SpreadsheetSheets } from "../../import-engine";
import {
  buildCustomerRows,
  chunkRows,
  customerFields,
  customerTemplateCsv,
  matchCustomerColumns,
  mergeCustomerReports,
  plainServerError,
  plainServerNote,
  type CustomerColumnMapping,
  type CustomerFieldKey,
  type MergedCustomerReport,
} from "./customer-import-model";

/** Same ceiling the spreadsheet reader enforces (10 MB); shown in the file field before reading. */
const MAX_FILE_BYTES = 10 * 1024 * 1024;

type Phase = "idle" | "parsing" | "checking" | "importing" | "done";

type Checked = {
  merged: MergedCustomerReport;
  /** The rows that were sent to the dry run, in order; `merged` indexes refer to this list. */
  sent: { rowNumber: number }[];
};

type Failure = {
  /** The server refused the batch (a 4xx answer), so nothing from it was saved. Otherwise the answer was lost (a dropped connection, a timeout, a 5xx) and the batch may have been saved. */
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
  balances: number;
  balanceTotalMinor: number;
  termsSet: number;
  batchesDone: number;
  batchesTotal: number;
  failure: Failure | null;
};

type PreviewRow = {
  rowNumber: number;
  name: string;
  phone: string;
  balanceMinor: number | null;
  creditDays: number | null;
  creditLimitMinor: number | null;
  action: CustomerImportAction | "pending";
  balanceAdded: boolean;
  issues: string;
  notes: string;
};

const actionBadge: Record<
  PreviewRow["action"],
  { label: string; tone: NonNullable<BadgeProps["tone"]> }
> = {
  create: { label: "New customer", tone: "success" },
  update: { label: "Fill in blank details", tone: "info" },
  skip: { label: "Already a customer", tone: "neutral" },
  error: { label: "Problem", tone: "danger" },
  pending: { label: "Not checked yet", tone: "neutral" },
};

function downloadTemplate() {
  saveBlob(
    new Blob([customerTemplateCsv], { type: "text/csv;charset=utf-8" }),
    "customers-template.csv",
  );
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

function plural(value: number, one: string, many: string) {
  return `${count(value)} ${value === 1 ? one : many}`;
}

export function CustomerImportDialog({ close }: { close: () => void }) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const cache = useQueryClient();
  const currency = organization.currency;
  const [phase, setPhase] = useState<Phase>("idle");
  const [files, setFiles] = useState<File[]>([]);
  const [sheets, setSheets] = useState<SpreadsheetSheets | null>(null);
  const [sheetName, setSheetName] = useState("");
  const [mapping, setMapping] = useState<CustomerColumnMapping | null>(null);
  const [duplicates, setDuplicates] = useState<CustomerDuplicateRule>("skip");
  const [skipInvalid, setSkipInvalid] = useState(false);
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
    () => (mapping ? buildCustomerRows(grid.slice(1), mapping, currency) : []),
    [grid, mapping, currency],
  );
  const sendable = useMemo(
    () => rows.filter((row) => row.payload !== null),
    [rows],
  );
  const localErrors = rows.length - sendable.length;
  const requiredMissing =
    mapping === null ||
    customerFields.some(
      (field) => field.required && mapping[field.key] === null,
    );
  const busy =
    phase === "parsing" || phase === "checking" || phase === "importing";

  const preview = useMemo<PreviewRow[]>(() => {
    const serverErrors = new Map<number, string[]>();
    for (const item of checked?.merged.errors ?? []) {
      const list = serverErrors.get(item.index) ?? [];
      list.push(plainServerError(item.message));
      serverErrors.set(item.index, list);
    }
    const serverNotes = new Map<number, string[]>();
    for (const item of checked?.merged.warnings ?? []) {
      const note = plainServerNote(item.message);
      if (!note) continue;
      const list = serverNotes.get(item.index) ?? [];
      list.push(note);
      serverNotes.set(item.index, list);
    }
    const sentIndex = new Map(
      (checked?.sent ?? []).map((row, index) => [row.rowNumber, index]),
    );
    const list = rows.map((row): PreviewRow => {
      const index = sentIndex.get(row.rowNumber);
      const server = index === undefined ? [] : (serverErrors.get(index) ?? []);
      const issues = [...row.errors.map((e) => e.message), ...server];
      const result =
        index === undefined || !checked
          ? undefined
          : checked.merged.results.get(index);
      const action =
        issues.length > 0 ? "error" : (result?.action ?? "pending");
      const notes = [
        ...(index === undefined ? [] : (serverNotes.get(index) ?? [])),
        ...(action !== "error" && result?.balanceAdded
          ? ["The previous balance will be added"]
          : []),
      ];
      return {
        rowNumber: row.rowNumber,
        name: row.name,
        phone: row.phone,
        balanceMinor: row.balanceMinor,
        creditDays: row.creditDays,
        creditLimitMinor: row.creditLimitMinor,
        action,
        balanceAdded: result?.balanceAdded ?? false,
        issues: issues.join("; "),
        notes: notes.join("; "),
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
          "The file has no rows. Add a heading row and your customers, then choose it again.",
        );
        setPhase("idle");
        return;
      }
      setSheets(result);
      setSheetName(first);
      setMapping(matchCustomerColumns(result[first]?.[0] ?? []));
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
    setMapping(matchCustomerColumns(sheets?.[name]?.[0] ?? []));
    resetCheck();
  }

  function mapField(key: CustomerFieldKey, value: string) {
    setMapping((previous) =>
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
      const reports = [];
      for (const batch of chunkRows(sendable.map((row) => row.payload!))) {
        reports.push(
          await customerImportApi.importBatch(store.api, context, batch, {
            dryRun: true,
            duplicates,
          }),
        );
        if (!store.isCurrent(context)) return;
      }
      setChecked({
        merged: mergeCustomerReports(reports),
        sent: sendable.map((row) => ({ rowNumber: row.rowNumber })),
      });
    } catch (caught) {
      if (store.isCurrent(context) && !isAbort(caught))
        setError(safeMessage(caught));
    } finally {
      if (store.isCurrent(context)) setPhase("idle");
    }
  }

  /**
   * Sends the checked rows in batches. `resume` carries on after an earlier attempt that lost its answer: it starts at the batch
   * that was in doubt (customers already saved are matched, so nothing is added twice) and keeps the counts so far.
   */
  async function commit(resume?: Outcome) {
    if (!checked) return;
    const failedIndexes = new Set(checked.merged.errors.map((e) => e.index));
    const send = sendable.filter((_, index) => !failedIndexes.has(index));
    const batches = chunkRows(send);
    const total = send.length;
    const first = resume?.failure ? resume.failure.batch - 1 : 0;
    const result: Outcome = {
      created: resume?.created ?? 0,
      updated: resume?.updated ?? 0,
      skipped: resume?.skipped ?? 0,
      balances: resume?.balances ?? 0,
      balanceTotalMinor: resume?.balanceTotalMinor ?? 0,
      termsSet: resume?.termsSet ?? 0,
      batchesDone: resume?.batchesDone ?? 0,
      batchesTotal: batches.length,
      failure: null,
    };
    setPhase("importing");
    setOutcome(null);
    setError("");
    let done = batches
      .slice(0, first)
      .reduce((sum, batch) => sum + batch.length, 0);
    setProgress(Math.round((done / total) * 100));
    for (const [number, batch] of batches.entries()) {
      if (number < first) continue;
      const firstRow = send[number * CUSTOMER_IMPORT_BATCH_SIZE]!.rowNumber;
      const lastRow =
        send[number * CUSTOMER_IMPORT_BATCH_SIZE + batch.length - 1]!.rowNumber;
      const payloads: CustomerImportRow[] = batch.map((row) => row.payload!);
      try {
        const report = await customerImportApi.importBatch(
          store.api,
          context,
          payloads,
          {
            dryRun: false,
            duplicates,
            idempotencyKey: batchKeys.keyFor(number),
          },
        );
        if (!store.isCurrent(context)) return;
        batchKeys.done(number);
        result.created += report.created;
        result.updated += report.updated;
        result.skipped += report.skipped;
        result.balances += report.balances;
        result.balanceTotalMinor += report.balance_total_minor;
        result.termsSet += report.terms_set ?? 0;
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
            const dry = await customerImportApi.importBatch(
              store.api,
              context,
              payloads,
              { dryRun: true, duplicates },
            );
            failure.rowErrors = dry.errors.map((item) => ({
              rowNumber: batch[item.index]?.rowNumber ?? firstRow,
              message: plainServerError(item.message),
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
    if (result.batchesDone > 0 || (result.failure && !result.failure.refused))
      await refreshAfterCustomerImport(cache, context);
    setOutcome(result);
    setProgress(null);
    setPhase("done");
  }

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
      id: "phone",
      header: "Phone",
      enableSorting: false,
      cell: ({ row }) => row.original.phone || "—",
    },
    {
      id: "balance",
      header: "Previous balance",
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) =>
        row.original.balanceMinor === null ||
        row.original.balanceMinor === 0 ? (
          "—"
        ) : (
          <MoneyText minor={row.original.balanceMinor} currency={currency} />
        ),
    },
    {
      id: "terms",
      header: "Credit terms",
      enableSorting: false,
      cell: ({ row }) => {
        const { creditDays, creditLimitMinor } = row.original;
        if (creditDays === null && creditLimitMinor === null) return "—";
        return (
          <>
            {creditDays !== null &&
              `${count(creditDays)} ${creditDays === 1 ? "day" : "days"}`}
            {creditDays !== null && creditLimitMinor !== null && ", "}
            {creditLimitMinor !== null &&
              (creditLimitMinor === 0 ? (
                "no credit"
              ) : (
                <>
                  {"limit "}
                  <MoneyText minor={creditLimitMinor} currency={currency} />
                </>
              ))}
          </>
        );
      },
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
      header: "Notes",
      enableSorting: false,
      cell: ({ row }) =>
        [row.original.issues, row.original.notes].filter(Boolean).join("; ") ||
        "—",
    },
  ];

  const merged = checked?.merged;
  // Customers that would change: new ones, ones whose blank details get filled, and existing ones that get a first balance.
  let toImport = 0;
  if (merged)
    for (const result of merged.results.values())
      if (
        result.action === "create" ||
        result.action === "update" ||
        (result.action === "skip" && result.balanceAdded)
      )
        toImport += 1;
  const blocked =
    problemRows > 0 && !skipInvalid
      ? "Fix the rows with problems in your file, or choose to leave them out."
      : "";

  return (
    <Dialog
      open
      size="lg"
      title="Import customers"
      description="Bring your customers, and what each of them owes you today, from a CSV or Excel file. Amounts in the file are in your organization currency."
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
          {phase === "done" && outcome?.failure && !outcome.failure.refused && (
            <Button onClick={() => void commit(outcome)}>
              {`Continue with ${plural(outcome.batchesTotal - outcome.failure.batch + 1, "remaining batch", "remaining batches")}`}
            </Button>
          )}
          {phase !== "done" && checked && (
            <Button
              onClick={() => void commit()}
              pending={phase === "importing"}
              disabled={busy || toImport === 0 || blocked !== ""}
            >
              {`Import ${plural(toImport, "customer", "customers")}`}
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
              <Button variant="ghost" onClick={downloadTemplate}>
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
              {customerFields.map((field) => (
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
              label="If a customer already exists"
              hint="Customers match by phone number first, then by name. A previous balance is still added when the customer does not have one yet."
            >
              <Select
                value={duplicates}
                disabled={busy}
                onChange={(event) => {
                  setDuplicates(event.target.value as CustomerDuplicateRule);
                  resetCheck();
                }}
              >
                <option value="skip">Leave their details as they are</option>
                <option value="update">Fill in blank details only</option>
              </Select>
            </FormField>
            {requiredMissing && (
              <InlineAlert tone="warning">
                Match the Name column to continue.
              </InlineAlert>
            )}
            {!requiredMissing && (
              <>
                <p aria-live="polite">
                  {merged
                    ? `Checked ${plural(rows.length, "row", "rows")}: ${plural(merged.created, "new customer", "new customers")}, ${count(merged.updated + merged.skipped)} already ${merged.updated + merged.skipped === 1 ? "a customer" : "customers"}, ${count(problemRows)} with problems.`
                    : `${plural(rows.length, "row", "rows")} found, ${count(localErrors)} with problems. Check the file to see what will happen to each row.`}
                </p>
                {merged && (
                  <p>
                    {`Previous balances to add: ${count(merged.balances)}`}
                    {merged.balances > 0 && (
                      <>
                        {", "}
                        <MoneyText
                          minor={merged.balanceTotalMinor}
                          currency={currency}
                        />
                        {" in total"}
                      </>
                    )}
                    {"."}
                  </p>
                )}
                {merged && merged.termsSet > 0 && (
                  <p>{`Credit terms to set: ${plural(merged.termsSet, "customer", "customers")}.`}</p>
                )}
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
                  emptyDescription="The file has no customer rows under the headings."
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
            Importing customers ({progress ?? 0}% done). Keep this window open.
          </p>
        )}
        {phase === "done" && outcome && (
          <section aria-label="Import report" className="field-stack">
            <InlineAlert tone={outcome.failure ? "error" : "success"}>
              {outcome.failure
                ? `The import stopped. So far ${plural(outcome.created, "customer", "customers")} added, ${count(outcome.updated)} updated and ${count(outcome.skipped)} already there.`
                : `Import finished: ${plural(outcome.created, "customer", "customers")} added, ${count(outcome.updated)} updated, ${count(outcome.skipped)} already there.`}
            </InlineAlert>
            <p>
              {`Previous balances added: ${count(outcome.balances)}`}
              {outcome.balances > 0 && (
                <>
                  {", "}
                  <MoneyText
                    minor={outcome.balanceTotalMinor}
                    currency={currency}
                  />
                  {" in total"}
                </>
              )}
              {"."}
            </p>
            {outcome.termsSet > 0 && (
              <p>{`Credit terms set: ${plural(outcome.termsSet, "customer", "customers")}.`}</p>
            )}
            {outcome.failure && (
              <>
                <p>
                  {outcome.failure.refused
                    ? `Batch ${outcome.failure.batch} of ${outcome.batchesTotal} (rows ${count(outcome.failure.firstRow)} to ${count(outcome.failure.lastRow)}) was not imported and nothing from it was saved. ${outcome.failure.message}`
                    : `Batch ${outcome.failure.batch} of ${outcome.batchesTotal} (rows ${count(outcome.failure.firstRow)} to ${count(outcome.failure.lastRow)}) may have been saved. Check the customer list before importing again. ${outcome.failure.message}`}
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
                  {outcome.failure.refused
                    ? `Batches before it (${count(outcome.batchesDone)}) are saved. Fix the file and import it again; customers already added are matched, so nothing is duplicated and no balance is added twice.`
                    : `Batches before it (${count(outcome.batchesDone)}) are saved. Continue to send the rest: customers already added are matched, so nothing is duplicated and no balance is added twice.`}
                </p>
              </>
            )}
          </section>
        )}
      </div>
    </Dialog>
  );
}
