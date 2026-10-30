import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Download, Edit3, Eye, FileText, RefreshCw, Trash2 } from "lucide-react";
import {
  Button,
  DataTable,
  InlineAlert,
  ConfirmDialog,
  Dialog,
  RHFField,
  RHFTextarea,
  RHFSelect,
  Input,
  DateText,
  ListHeader,
  RowActions,
  StatusBadge,
  statusLabel,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  useTabParam,
  cn,
} from "../../design-system";
import { ListPage, FormPage, FormSection } from "../../layouts";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { canManage } from "../../auth/permissions";
import { queryKey } from "../../auth/session";
import { lettersApi } from "../../api/letters";
import { employeesApi } from "../../api/employees";
import { useResourceAction } from "../../api/resource-hooks";
import { useEmployees } from "../employees/hooks";
import { piiHidden, type Employee } from "../employees/model";
import { useOwnedAction } from "../employee-finance/hooks";
import { useWriteRecovery } from "../employee-finance/recovery";
import { safeMessage, ApiError } from "../../api/errors";
import type { PdfDocumentSpec } from "../../document-engine";
import {
  letterTypes,
  subjects,
  letterFormSchema,
  letterDefaults,
  letterMetadata,
  letterSpec,
  undertakingSpec,
  defaultCompanyCode,
  documentId,
  type LetterForm,
  type LetterRecord,
} from "./model";
import { LetterWorkflow } from "./workflow";
import { LetterPreviewDialog } from "./letter-preview";
const VIEWS = ["generator", "history"] as const;
export default function LettersPage() {
  const { context } = useWorkspace();
  return (
    <LettersOwner
      key={`${context.sessionKey}:${context.generation}:${context.orgId}`}
    />
  );
}
function LettersOwner() {
  const { role } = useWorkspace();
  const viewer = role === "viewer";
  // Viewers cannot generate, so History is their default and the only reachable tab.
  const [requested, setRequested] = useTabParam(
    VIEWS,
    viewer ? "history" : "generator",
  );
  const view = viewer ? "history" : requested;
  return (
    <ListPage
      title="Letters"
      description="Generate and archive business letters, or retrieve their authenticated PDFs."
    >
      {/* A dirty letter is protected by the generator form's unsaved-changes guard, which blocks the
          tab change like any navigation. Manual activation stops focus returning to the History tab
          after "Stay" from re-triggering that prompt. */}
      <Tabs
        activationMode="manual"
        value={view}
        onValueChange={(next) => setRequested(next as (typeof VIEWS)[number])}
      >
        <TabsList label="Letters views">
          <TabsTrigger value="generator" disabled={viewer}>
            Generator
          </TabsTrigger>
          <TabsTrigger value="history">History</TabsTrigger>
        </TabsList>
        <TabsContent value="generator">
          <Generator />
        </TabsContent>
        <TabsContent value="history">
          {viewer && (
            <InlineAlert>
              Your role can read letter history. Generating letters is not
              available for your role.
            </InlineAlert>
          )}
          <History />
        </TabsContent>
      </Tabs>
    </ListPage>
  );
}
function History() {
  const { store } = useAuth();
  const { context, role } = useWorkspace();
  const download = useOwnedAction("letter-history", []);
  const [removing, setRemoving] = useState<LetterRecord | null>(null);
  const recovery = useWriteRecovery("letters:archive");
  // Failures are re-thrown into the ConfirmDialog so it shows the server message.
  const failure = useRef<unknown>(null);
  const removal = useResourceAction((error) => {
    failure.current = error;
  });
  const q = useQuery({
    queryKey: queryKey(context, "letters"),
    queryFn: async ({ signal }) => {
      const snapshot = recovery.recovery.snapshot();
      const version =
        snapshot.required && !snapshot.pending ? snapshot.version : undefined;
      const rows = await lettersApi.list(store.api, context, signal);
      if (version !== undefined) recovery.recovery.accept(version);
      return rows;
    },
    retry: false,
  });
  async function remove(letter: LetterRecord) {
    failure.current = null;
    const ok = await removal.run(
      () => lettersApi.remove(store.api, context, letter.id),
      ["letters"],
      "Letter deleted.",
    );
    if (!ok)
      throw failure.current instanceof Error
        ? failure.current
        : new Error("The letter could not be deleted. Try again.");
  }
  return (
    <>
      <ListHeader
        icon={<FileText />}
        objectLabel="Letters"
        title="Letter history"
        actions={
          <Button
            variant="secondary"
            disabled={q.isFetching || recovery.state.pending}
            onClick={() => void q.refetch()}
          >
            <RefreshCw aria-hidden="true" />
            Refresh letter history
          </Button>
        }
        resultCount={
          q.isLoading || q.isError
            ? undefined
            : `${q.data?.length ?? 0} archived ${q.data?.length === 1 ? "letter" : "letters"}`
        }
      />
      {recovery.state.required && (
        <InlineAlert tone="warning">
          Review persisted letter records before starting another letter.
          Refresh history after the current archive settles.
        </InlineAlert>
      )}
      <DataTable<LetterRecord>
        mode="client"
        label="Letter history"
        data={q.data ?? []}
        getRowId={(r) => String(r.id)}
        loading={q.isLoading}
        error={q.isError ? safeMessage(q.error) : undefined}
        onRetry={() => void q.refetch()}
        emptyTitle="No letters archived yet"
        emptyDescription="Generated letters are archived here with their PDFs."
        columns={[
          { accessorKey: "candidate_name", header: "Recipient" },
          { accessorKey: "subject", header: "Subject" },
          {
            accessorKey: "letter_type",
            header: "Type",
            cell: ({ row }) => (
              <StatusBadge
                domain="letter_type"
                value={row.original.letter_type}
              />
            ),
          },
          {
            accessorKey: "issue_date",
            header: "Issued",
            cell: ({ row }) => <DateText value={row.original.issue_date} />,
          },
          { accessorKey: "signatory_name", header: "Signatory" },
          {
            id: "actions",
            header: "Actions",
            enableSorting: false,
            cell: ({ row }) => {
              const letter = row.original;
              return (
                <RowActions
                  subject={`${statusLabel("letter_type", letter.letter_type)} for ${letter.candidate_name || "recipient"} (letter ${letter.id})`}
                  primary={
                    letter.storage_key
                      ? {
                          label: "Download PDF",
                          icon: <Download />,
                          disabled: download.pending || removal.pending,
                          onSelect: () =>
                            void download.run(async () => {
                              const blob = await lettersApi.download(
                                store.api,
                                context,
                                letter.id,
                              );
                              if (download.current()) {
                                const { saveLocalPdf } =
                                  await import("../../api/render-branded");
                                if (download.current())
                                  await saveLocalPdf(
                                    blob,
                                    `${letter.letter_type}_${letter.id}.pdf`,
                                  );
                              }
                            }),
                        }
                      : undefined
                  }
                  items={
                    canManage(role)
                      ? [
                          {
                            label: "Delete",
                            icon: <Trash2 />,
                            destructive: true,
                            onSelect: () => setRemoving(letter),
                          },
                        ]
                      : []
                  }
                />
              );
            },
          },
        ]}
      />
      {download.error && (
        <InlineAlert tone="error">{download.error}</InlineAlert>
      )}
      {removing && (
        <ConfirmDialog
          open
          title="Delete letter?"
          description="Deletes the archived letter and its stored PDF."
          confirmLabel="Delete letter"
          onOpenChange={(open) => {
            if (!open) setRemoving(null);
          }}
          onConfirm={() => remove(removing)}
        />
      )}
    </>
  );
}
function Generator() {
  const { store } = useAuth(),
    { context, organization, role, modules } = useWorkspace(),
    cache = useQueryClient(),
    employees = useEmployees(modules.includes("employees")),
    recovery = useWriteRecovery("letters:archive");
  const form = useForm<LetterForm>({
      resolver: zodResolver(letterFormSchema),
      defaultValues: {
        ...letterDefaults(organization.name),
        pdf_layout:
          organization.default_pdf_template === "modern"
            ? "modern"
            : "letterhead",
      },
    }),
    v = form.watch();
  const selectedWorkers = (employees.data ?? []).filter((e) =>
    v.worker_ids.includes(e.id),
  );
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [hidden, setHidden] = useState(0),
    [stage, setStage] = useState("editing"),
    [receipt, setReceipt] = useState<number>(),
    [batchDesignation, setBatchDesignation] = useState(""),
    [customizingOpen, setCustomizingOpen] = useState(false),
    [tableFilter, setTableFilter] = useState(""),
    [preview, setPreview] = useState<{
      spec: PdfDocumentSpec;
      values: LetterForm;
    }>();
  const dirty = form.formState.isDirty && stage === "editing";
  const owner = useRef({ active: true }),
    controller = useRef<AbortController | undefined>(undefined),
    printable = useRef<Employee[]>([]),
    workflow = useRef<LetterWorkflow | undefined>(undefined),
    initialWorkers = useRef(false),
    submitted = useRef<LetterForm | undefined>(undefined);
  useEffect(() => {
    const token = { active: true };
    owner.current = token;
    return () => {
      token.active = false;
      controller.current?.abort();
      printable.current = [];
      submitted.current = undefined;
      workflow.current?.dispose();
      workflow.current = undefined;
    };
  }, []);
  useEffect(() => {
    if (employees.data && !initialWorkers.current) {
      initialWorkers.current = true;
      form.setValue(
        "worker_ids",
        employees.data.map((e) => e.id),
      );
    }
  }, [employees.data, form]);
  const current = () => owner.current.active && store.isCurrent(context);
  const finish = async (values: LetterForm) => {
    const token = owner.current;
    const fresh = () =>
      token.active && owner.current === token && store.isCurrent(context);
    const request = controller.current!;
    const f = new LetterWorkflow({
      current: fresh,
      render: async () => {
        const { renderBrandedPdf } = await import("../../api/render-branded");
        try {
          return await renderBrandedPdf(
            organization,
            values.type === "undertaking"
              ? undertakingSpec(organization, values, printable.current)
              : letterSpec(organization, values),
            values.pdf_layout,
            context,
            () => fresh(),
            request.signal,
          );
        } finally {
          printable.current = [];
        }
      },
      archive: async (pdf) => {
        recovery.recovery.begin();
        try {
          const row = await lettersApi.archive(
            store.api,
            context,
            letterMetadata(values),
            pdf,
            `${values.type}.pdf`,
          );
          recovery.recovery.settled([
            {
              operation: { kind: "save", label: "archive" },
              ok: true,
              id: row.id,
            },
          ]);
          recovery.recovery.accept(recovery.recovery.snapshot().version);
          void cache.invalidateQueries({
            queryKey: queryKey(context, "letters"),
          });
          void cache.invalidateQueries({
            queryKey: queryKey(context, "attachments"),
          });
          return row;
        } catch (e) {
          recovery.recovery.settled([
            { operation: { kind: "save", label: "archive" }, ok: false },
          ]);
          if (
            e instanceof ApiError &&
            e.status >= 400 &&
            e.status < 500 &&
            e.status !== 409
          )
            recovery.recovery.accept(recovery.recovery.snapshot().version);
          throw e;
        }
      },
      download: async (pdf) => {
        const { saveLocalPdf } = await import("../../api/render-branded");
        if (fresh())
          await saveLocalPdf(
            pdf,
            `${values.type}_${values.employee_name || values.client_name}.pdf`,
          );
      },
    });
    workflow.current = f;
    await f.generate();
    if (fresh()) {
      setStage(f.state);
      setReceipt(f.archivedId);
      setError(f.error);
      setBusy(false);
    }
    submitted.current = undefined;
  };
  // Text preview of the same spec the PDF uses. Nothing is rendered to PDF, uploaded or revealed here.
  const openPreview = (values: LetterForm) => {
    try {
      const selected = (employees.data ?? []).filter((e) =>
        values.worker_ids.includes(e.id),
      );
      setError("");
      setPreview({
        spec:
          values.type === "undertaking"
            ? undertakingSpec(organization, values, selected)
            : letterSpec(organization, values),
        values: structuredClone(values),
      });
    } catch (e) {
      setError(safeMessage(e));
    }
  };
  const generate = async (values: LetterForm) => {
    if (busy || recovery.recovery.snapshot().required || stage !== "editing")
      return;
    setBusy(true);
    setError("");
    controller.current = new AbortController();
    submitted.current = structuredClone(values);
    try {
      if (values.type === "undertaking") {
        const selected = (employees.data ?? []).filter((e) =>
          values.worker_ids.includes(e.id),
        );
        if (selected.length !== values.worker_ids.length)
          throw Error("Selected workers are unavailable.");
        const rows: Employee[] = [];
        for (const e of selected) {
          let row = e;
          if (canManage(role) && piiHidden(e)) {
            try {
              row = await employeesApi.reveal(
                store.api,
                context,
                e.id,
                controller.current.signal,
              );
            } catch (ex) {
              if (!(ex instanceof ApiError && ex.status === 403)) throw ex;
              row = { ...e, pii_unavailable: true };
            }
          }
          if (!current()) return;
          rows.push(row);
        }
        printable.current = rows;
        const count = rows.filter(piiHidden).length;
        if (count) {
          setHidden(count);
          setBusy(false);
          return;
        }
      }
      await finish(values);
    } catch (e) {
      printable.current = [];
      submitted.current = undefined;
      if (current()) {
        setBusy(false);
        setError(safeMessage(e));
      }
    }
  };

  const updateWorkerOverride = (
    workerId: number | string,
    field:
      | "name"
      | "designation"
      | "nationality"
      | "national_id"
      | "eid_expiry"
      | "company_name",
    val: string,
  ) => {
    const currentOverrides = form.getValues("worker_overrides") ?? {};
    form.setValue(
      "worker_overrides",
      {
        ...currentOverrides,
        [String(workerId)]: {
          ...(currentOverrides[String(workerId)] ?? {}),
          [field]: val,
        },
      },
      { shouldDirty: true },
    );
  };

  const applyBatchDesignation = (designation: string) => {
    if (!designation.trim()) return;
    const currentOverrides = form.getValues("worker_overrides") ?? {};
    const next = { ...currentOverrides };
    for (const id of v.worker_ids) {
      next[String(id)] = {
        ...(next[String(id)] ?? {}),
        designation: designation.trim(),
      };
    }
    form.setValue("worker_overrides", next, { shouldDirty: true });
  };

  const resetWorkerOverrides = () => {
    form.setValue("worker_overrides", {}, { shouldDirty: true });
  };

  const overridesMap = v.worker_overrides ?? {};
  const hasCustomOverrides = Object.keys(overridesMap).some(
    (id) =>
      v.worker_ids.includes(Number(id)) &&
      Object.values(overridesMap[id] ?? {}).some(
        (val) => typeof val === "string" && val.trim().length > 0,
      ),
  );
  const overridesCount = Object.keys(overridesMap).filter(
    (id) =>
      v.worker_ids.includes(Number(id)) &&
      Object.values(overridesMap[id] ?? {}).some(
        (val) => typeof val === "string" && val.trim().length > 0,
      ),
  ).length;

  const filteredWorkers = selectedWorkers.filter((e) => {
    if (!tableFilter.trim()) return true;
    const q = tableFilter.toLowerCase().trim();
    const overrides = v.worker_overrides?.[String(e.id)] ?? {};
    return (
      (overrides.name ?? e.name).toLowerCase().includes(q) ||
      (overrides.designation ?? e.role ?? "").toLowerCase().includes(q) ||
      (overrides.nationality ?? e.nationality ?? "").toLowerCase().includes(q) ||
      (overrides.national_id ?? documentId(e) ?? "").toLowerCase().includes(q) ||
      (overrides.company_name ?? defaultCompanyCode(organization.name)).toLowerCase().includes(q)
    );
  });

  return (
    <>
      <FormPage
        noValidate
        title="Letter generator"
        headingLevel={2}
        description="All rendered letters are archived before local download."
        unsaved={dirty}
        onSubmit={form.handleSubmit(generate)}
        saveActions={
          <>
            <Button
              variant="secondary"
              disabled={busy || recovery.state.required || stage !== "editing"}
              onClick={() => void form.handleSubmit(openPreview)()}
            >
              <Eye aria-hidden="true" />
              Preview letter
            </Button>
            <Button
              type="submit"
              pending={busy}
              disabled={recovery.state.required || stage !== "editing"}
            >
              Generate and archive PDF
            </Button>
            {stage === "download-failed" && (
              <Button
                onClick={() =>
                  void (async () => {
                    setBusy(true);
                    await workflow.current?.retryDownload();
                    if (current()) {
                      setStage(workflow.current?.state ?? "editing");
                      setError(workflow.current?.error ?? "");
                      setBusy(false);
                    }
                  })()
                }
                pending={busy}
              >
                Retry local download
              </Button>
            )}
            {stage === "complete" && (
              <Button
                variant="secondary"
                onClick={() => {
                  workflow.current?.dispose();
                  workflow.current = undefined;
                  form.reset({
                    ...letterDefaults(organization.name),
                    worker_ids: employees.data?.map((e) => e.id) ?? [],
                  });
                  setStage("editing");
                  setReceipt(undefined);
                  setError("");
                }}
              >
                Start another letter
              </Button>
            )}
          </>
        }
      >
        <fieldset
          className="field-stack"
          disabled={busy || stage !== "editing" || recovery.state.required}
        >
          <FormSection title="Template">
            <RHFSelect
              control={form.control}
              name="type"
              label="Letter type"
              options={letterTypes.map((value) => ({
                value,
                label: subjects[value],
              }))}
            />
            <RHFSelect
              control={form.control}
              name="pdf_layout"
              label="PDF layout & template"
              options={[
                {
                  value: "letterhead",
                  label: "Official letterhead (full background)",
                },
                {
                  value: "modern",
                  label: "Modern clean (executive vector)",
                },
                {
                  value: "formal_seal",
                  label: "Formal legal & official seal",
                },
                {
                  value: "compact",
                  label: "Executive memorandum (dense notice)",
                },
                {
                  value: "compliance_tabular",
                  label: "Compliance schedule (tabular verification)",
                },
              ]}
            />
          </FormSection>
          {v.type === "undertaking" ? (
            <FormSection title="Undertaking details">
              <RHFField
                control={form.control}
                name="client_name"
                label="Contractor / Client name"
                required
              />
              <RHFField
                control={form.control}
                name="client_short_name"
                label="Client short name (e.g. AGEPC)"
              />
              <RHFField
                control={form.control}
                name="client_address"
                label="Client address (e.g. Dubai South, UAE.)"
              />
              <RHFField
                control={form.control}
                name="project"
                label="Project name"
              />
              <RHFField
                control={form.control}
                name="project_site"
                label="Project site location (e.g. AZIZI DCP DUBAI SOUTH)"
              />
              <RHFField
                control={form.control}
                name="po_box"
                label="P.O. Box No"
              />
              <RHFField control={form.control} name="attn" label="Attention" />
              <p>Select workers</p>
              {employees.isError && (
                <InlineAlert tone="error">
                  Unable to load employees.
                  <Button onClick={() => void employees.refetch()}>
                    Retry employees
                  </Button>
                </InlineAlert>
              )}
              {!modules.includes("employees") && (
                <InlineAlert>
                  Enable Employees to select workers for an undertaking.
                </InlineAlert>
              )}
              <div className="page-actions">
                <Button
                  variant="secondary"
                  onClick={() =>
                    form.setValue(
                      "worker_ids",
                      employees.data?.map((e) => e.id) ?? [],
                      { shouldDirty: true, shouldValidate: true },
                    )
                  }
                >
                  Select all workers
                </Button>
                <Button
                  variant="secondary"
                  onClick={() =>
                    form.setValue("worker_ids", [], {
                      shouldDirty: true,
                      shouldValidate: true,
                    })
                  }
                >
                  Clear workers
                </Button>
              </div>
              <div
                className="worker-picker-grid"
                role="group"
                aria-label="Workers selection"
              >
                {(employees.data ?? []).map((e) => {
                  const isSelected = v.worker_ids.includes(e.id);
                  const overrides = v.worker_overrides?.[String(e.id)];
                  const hasOverride =
                    overrides &&
                    Object.values(overrides).some(
                      (val) => typeof val === "string" && val.trim().length > 0,
                    );
                  return (
                    <label
                      key={e.id}
                      htmlFor={`worker-select-${e.id}`}
                      className={cn(
                        "worker-picker-card",
                        isSelected && "worker-picker-card--selected",
                      )}
                    >
                      <Input
                        id={`worker-select-${e.id}`}
                        type="checkbox"
                        className="worker-picker-checkbox"
                        checked={isSelected}
                        onChange={(event) =>
                          form.setValue(
                            "worker_ids",
                            event.target.checked
                              ? [...v.worker_ids, e.id]
                              : v.worker_ids.filter((id) => id !== e.id),
                            { shouldDirty: true, shouldValidate: true },
                          )
                        }
                      />
                      <div className="worker-picker-details">
                        <span
                          className="worker-picker-name"
                          title={overrides?.name || e.name}
                        >
                          {overrides?.name || e.name}
                          {hasOverride && (
                            <span
                              className="worker-picker-edited-tag"
                              title="Has customized details for this letter"
                            >
                              *
                            </span>
                          )}
                        </span>
                        <span
                          className="worker-picker-role"
                          title={overrides?.designation || e.role || "Worker"}
                        >
                          {overrides?.designation || e.role || "Worker"}
                        </span>
                      </div>
                    </label>
                  );
                })}
              </div>
              {form.formState.errors.worker_ids?.message && (
                <InlineAlert tone="error">
                  {form.formState.errors.worker_ids.message}
                </InlineAlert>
              )}

              {selectedWorkers.length > 0 && (
                <div
                  className="worker-summary-panel"
                  aria-label="Worker details summary"
                >
                  <div className="worker-summary-header">
                    <div className="worker-summary-info">
                      <span className="worker-summary-count">
                        <strong>{selectedWorkers.length}</strong>{" "}
                        {selectedWorkers.length === 1
                          ? "worker"
                          : "workers"}{" "}
                        selected
                      </span>
                      {overridesCount > 0 && (
                        <span className="worker-summary-overrides-badge">
                          {overridesCount} customized
                        </span>
                      )}
                    </div>

                    <div className="worker-summary-quick-designation">
                      <Input
                        className="worker-quick-input"
                        placeholder="Batch designation (e.g. ELE)"
                        value={batchDesignation}
                        onChange={(ev) => setBatchDesignation(ev.target.value)}
                      />
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          applyBatchDesignation(batchDesignation);
                        }}
                        disabled={!batchDesignation.trim()}
                      >
                        Apply to all
                      </Button>
                    </div>
                  </div>

                  <div className="worker-summary-actions">
                    <Button
                      variant="secondary"
                      onClick={() => setCustomizingOpen(true)}
                    >
                      <Edit3 aria-hidden="true" />
                      Edit worker details table ({selectedWorkers.length})
                    </Button>
                    {hasCustomOverrides && (
                      <Button variant="ghost" onClick={resetWorkerOverrides}>
                        Reset to defaults
                      </Button>
                    )}
                  </div>
                </div>
              )}
            </FormSection>
          ) : (
            <FormSection title="Recipient">
              <RHFSelect
                control={form.control}
                name="employee_id"
                label="Existing employee (optional)"
                options={[
                  { value: "", label: "Custom recipient" },
                  ...(employees.data ?? []).map((e) => ({
                    value: String(e.id),
                    label: e.name,
                  })),
                ]}
                onValueChange={(id) => {
                  const e = employees.data?.find((e) => String(e.id) === id);
                  if (e) {
                    form.setValue("employee_name", e.name, {
                      shouldDirty: true,
                    });
                    form.setValue("position", e.role, { shouldDirty: true });
                    if (e.joining_date)
                      form.setValue("joining_date", e.joining_date);
                  }
                }}
              />
              <RHFField
                control={form.control}
                name="employee_name"
                label="Employee name"
                required
                onValueChange={() => form.setValue("employee_id", "")}
              />
              <RHFField
                control={form.control}
                name="position"
                label="Position"
                onValueChange={() => form.setValue("employee_id", "")}
              />
              {["experience", "relieving", "termination"].includes(v.type) && (
                <>
                  <RHFField
                    control={form.control}
                    name="joining_date"
                    label="Joining date"
                    inputProps={{ type: "date" }}
                  />
                  <RHFField
                    control={form.control}
                    name="last_working_day"
                    label="Last working day"
                    inputProps={{ type: "date" }}
                  />
                </>
              )}
              {v.type === "promotion" && (
                <RHFField
                  control={form.control}
                  name="new_role"
                  label="New role / title"
                />
              )}
              {v.type === "salaryRevision" && (
                <RHFField
                  control={form.control}
                  name="new_salary"
                  label="New annual salary"
                  inputProps={{ inputMode: "decimal" }}
                />
              )}
              <RHFTextarea
                control={form.control}
                name="details"
                label={
                  {
                    warning: "Reason for warning",
                    termination: "Reason for termination",
                    appreciation: "What they did exceptionally well",
                    recommendation: "Context / strengths to highlight",
                    promotion: "Context / reason for promotion",
                    salaryRevision: "Context / reason for revision",
                    experience: "Additional notes (optional)",
                    relieving: "Additional notes (optional)",
                  }[v.type]
                }
              />
            </FormSection>
          )}
          <FormSection title="Issue details">
            <RHFField
              control={form.control}
              name="issue_date"
              label="Issue date"
              inputProps={{ type: "date" }}
            />
            <RHFField
              control={form.control}
              name="company_name"
              label="Company name"
            />
            <RHFField
              control={form.control}
              name="hr_name"
              label="HR / signatory name"
            />
          </FormSection>
        </fieldset>
        {receipt && (
          <InlineAlert>
            Letter {receipt} archived successfully.
            {stage === "download-failed"
              ? " Local download failed; retry downloads the existing PDF."
              : " Local download requested."}
          </InlineAlert>
        )}
        {(stage === "archive-uncertain" || recovery.state.required) && (
          <InlineAlert tone="warning">
            The archive outcome is uncertain. Review History before taking
            another action; this letter will not be archived again
            automatically.
          </InlineAlert>
        )}
        {error && <InlineAlert tone="error">{error}</InlineAlert>}
      </FormPage>
      <Dialog
        open={customizingOpen}
        onOpenChange={setCustomizingOpen}
        title={`Customize Worker Details (${selectedWorkers.length} selected)`}
        description="Edit Designation (e.g. ELE, FORMEAN), Nationality, Emirates ID (EID), Expiry Date, or Company Name for this letter."
        size="lg"
      >
        <div className="worker-modal-content">
          <div className="worker-modal-toolbar">
            <div className="worker-modal-search">
              <Input
                placeholder="Filter workers by name, role, nationality..."
                value={tableFilter}
                onChange={(e) => setTableFilter(e.target.value)}
              />
            </div>
            <div className="worker-modal-batch">
              <Input
                className="worker-quick-input"
                placeholder="e.g. ELE, FORMEAN"
                value={batchDesignation}
                onChange={(ev) => setBatchDesignation(ev.target.value)}
              />
              <Button
                variant="secondary"
                size="sm"
                onClick={() => applyBatchDesignation(batchDesignation)}
                disabled={!batchDesignation.trim()}
              >
                Apply to all
              </Button>
              {hasCustomOverrides && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={resetWorkerOverrides}
                >
                  Reset all
                </Button>
              )}
            </div>
          </div>

          <div className="worker-modal-table-wrap">
            {/* eslint-disable-next-line local/feature-policy */}
            <table className="worker-customization-table">
              <thead>
                <tr>
                  <th style={{ width: "5%" }}>#</th>
                  <th style={{ width: "22%" }}>Worker Name</th>
                  <th style={{ width: "18%" }}>Designation</th>
                  <th style={{ width: "14%" }}>Nationality</th>
                  <th style={{ width: "18%" }}>Emirates ID (EID)</th>
                  <th style={{ width: "12%" }}>EID Expiry</th>
                  <th style={{ width: "11%" }}>Company</th>
                </tr>
              </thead>
              <tbody>
                {filteredWorkers.map((e, idx) => {
                  const overrides = v.worker_overrides?.[String(e.id)] ?? {};
                  const defaultName = e.name;
                  const defaultRole = e.role || "";
                  const defaultNat = e.nationality || "INDIAN";
                  const defaultDoc =
                    documentId(e) ||
                    e.national_id ||
                    e.passport_number ||
                    "";
                  const defaultExpiry = e.passport_expiry
                    ? e.passport_expiry.includes("-")
                      ? e.passport_expiry.split("-").reverse().join("/")
                      : e.passport_expiry
                    : "";
                  const defaultCo = defaultCompanyCode(organization.name);

                  return (
                    <tr key={e.id}>
                      <td className="worker-cell-num">{idx + 1}</td>
                      <td>
                        <Input
                          className="worker-cell-input"
                          aria-label={`Worker ${e.name} name`}
                          value={overrides.name ?? defaultName}
                          placeholder={defaultName}
                          onChange={(ev) =>
                            updateWorkerOverride(e.id, "name", ev.target.value)
                          }
                        />
                      </td>
                      <td>
                        <Input
                          className={cn(
                            "worker-cell-input",
                            overrides.designation &&
                              "worker-cell-input--highlight",
                          )}
                          aria-label={`Worker ${e.name} designation`}
                          value={overrides.designation ?? defaultRole}
                          placeholder={defaultRole || "Designation"}
                          onChange={(ev) =>
                            updateWorkerOverride(
                              e.id,
                              "designation",
                              ev.target.value,
                            )
                          }
                        />
                      </td>
                      <td>
                        <Input
                          className="worker-cell-input"
                          aria-label={`Worker ${e.name} nationality`}
                          value={overrides.nationality ?? defaultNat}
                          placeholder={defaultNat}
                          onChange={(ev) =>
                            updateWorkerOverride(
                              e.id,
                              "nationality",
                              ev.target.value,
                            )
                          }
                        />
                      </td>
                      <td>
                        <Input
                          className="worker-cell-input"
                          aria-label={`Worker ${e.name} Emirates ID`}
                          value={overrides.national_id ?? defaultDoc}
                          placeholder="Emirates ID"
                          onChange={(ev) =>
                            updateWorkerOverride(
                              e.id,
                              "national_id",
                              ev.target.value,
                            )
                          }
                        />
                      </td>
                      <td>
                        <Input
                          className="worker-cell-input"
                          aria-label={`Worker ${e.name} EID expiry`}
                          value={overrides.eid_expiry ?? defaultExpiry}
                          placeholder="DD/MM/YYYY"
                          onChange={(ev) =>
                            updateWorkerOverride(
                              e.id,
                              "eid_expiry",
                              ev.target.value,
                            )
                          }
                        />
                      </td>
                      <td>
                        <Input
                          className="worker-cell-input"
                          aria-label={`Worker ${e.name} company name`}
                          value={overrides.company_name ?? defaultCo}
                          placeholder={defaultCo}
                          onChange={(ev) =>
                            updateWorkerOverride(
                              e.id,
                              "company_name",
                              ev.target.value,
                            )
                          }
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="worker-modal-footer">
            <Button variant="primary" onClick={() => setCustomizingOpen(false)}>
              Done
            </Button>
          </div>
        </div>
      </Dialog>
      {preview && (
        <LetterPreviewDialog
          spec={preview.spec}
          undertaking={preview.values.type === "undertaking"}
          busy={busy}
          onBack={() => setPreview(undefined)}
          onGenerate={() => {
            const values = preview.values;
            setPreview(undefined);
            void generate(values);
          }}
        />
      )}
      {hidden > 0 && (
        <Dialog
          open
          title="ID numbers are hidden"
          description={`The ID / passport number of ${hidden} worker(s) is hidden and will be left blank on this letter. Ask an owner or admin if the numbers are needed.`}
          onOpenChange={(open) => {
            if (!open) {
              setHidden(0);
              printable.current = [];
              submitted.current = undefined;
            }
          }}
          footer={
            <>
              <Button
                variant="secondary"
                onClick={() => {
                  setHidden(0);
                  printable.current = [];
                  submitted.current = undefined;
                }}
              >
                Cancel
              </Button>
              <Button
                onClick={() => {
                  const values = submitted.current;
                  setHidden(0);
                  setBusy(true);
                  if (values) void finish(values);
                }}
              >
                Generate anyway
              </Button>
            </>
          }
        >
          <p>Hidden identifiers are omitted, including masked placeholders.</p>
        </Dialog>
      )}
    </>
  );
}
