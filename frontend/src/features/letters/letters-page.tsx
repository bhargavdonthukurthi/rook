import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  Button,
  DataTable,
  InlineAlert,
  ConfirmDialog,
  Dialog,
  RHFField,
  RHFTextarea,
  RHFSelect,
  FormField,
  Input,
  DateText,
} from "../../design-system";
import { ListPage, FormPage, FormSection } from "../../layouts";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { canManage } from "../../auth/permissions";
import { queryKey } from "../../auth/session";
import { lettersApi } from "../../api/letters";
import { employeesApi } from "../../api/employees";
import { useEmployees } from "../employees/hooks";
import { piiHidden, type Employee } from "../employees/model";
import { useOwnedAction } from "../employee-finance/hooks";
import { useWriteRecovery } from "../employee-finance/recovery";
import { safeMessage, ApiError } from "../../api/errors";
import {
  letterTypes,
  subjects,
  letterFormSchema,
  letterDefaults,
  letterMetadata,
  letterSpec,
  undertakingSpec,
  type LetterForm,
  type LetterRecord,
} from "./model";
import { LetterWorkflow } from "./workflow";
export default function LettersPage() {
  const { context } = useWorkspace();
  return (
    <LettersOwner
      key={`${context.sessionKey}:${context.generation}:${context.orgId}`}
    />
  );
}
function LettersOwner() {
  const [history, setHistory] = useState(false),
    [generatorDirty, setGeneratorDirty] = useState(false),
    [discard, setDiscard] = useState(false);
  const { role } = useWorkspace();
  return (
    <ListPage
      title="Letters"
      description="Generate and archive business letters, or retrieve their authenticated PDFs."
      actions={
        <>
          <Button
            variant={history ? "secondary" : "primary"}
            onClick={() => setHistory(false)}
          >
            Generator
          </Button>
          <Button
            variant={history ? "primary" : "secondary"}
            onClick={() =>
              generatorDirty ? setDiscard(true) : setHistory(true)
            }
          >
            History
          </Button>
        </>
      }
    >
      {history ? (
        <History />
      ) : role === "viewer" ? (
        <InlineAlert>Your role can read letter history.</InlineAlert>
      ) : (
        <Generator onDirtyChange={setGeneratorDirty} />
      )}
      <ConfirmDialog
        open={discard}
        onOpenChange={setDiscard}
        title="Discard unfinished letter?"
        description="Your unfinished inputs and local document state will be discarded when opening History."
        confirmLabel="Discard letter"
        onConfirm={() => {
          setGeneratorDirty(false);
          setHistory(true);
        }}
      />
    </ListPage>
  );
}
function History() {
  const { store } = useAuth(),
    { context, role } = useWorkspace(),
    action = useOwnedAction("letter-history", ["letters"]),
    recovery = useWriteRecovery("letters:archive"),
    q = useQuery({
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
  return (
    <>
      <Button
        variant="secondary"
        disabled={q.isFetching || recovery.state.pending}
        onClick={() => void q.refetch()}
      >
        Refresh letter history
      </Button>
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
        error={q.isError ? "Unable to load letter history." : undefined}
        onRetry={() => void q.refetch()}
        columns={[
          { accessorKey: "candidate_name", header: "Recipient" },
          { accessorKey: "subject", header: "Subject" },
          { accessorKey: "letter_type", header: "Type" },
          {
            accessorKey: "issue_date",
            header: "Issued",
            cell: ({ row }) => <DateText value={row.original.issue_date} />,
          },
          { accessorKey: "signatory_name", header: "Signatory" },
          {
            id: "actions",
            header: "Actions",
            cell: ({ row }) => (
              <>
                {row.original.storage_key && (
                  <Button
                    variant="secondary"
                    disabled={action.pending}
                    aria-label={`Download letter ${row.original.id}`}
                    onClick={() =>
                      void action.run(async () => {
                        const blob = await lettersApi.download(
                          store.api,
                          context,
                          row.original.id,
                        );
                        if (action.current()) {
                          const { saveLocalPdf } =
                            await import("../../api/render-branded");
                          if (action.current())
                            await saveLocalPdf(
                              blob,
                              `${row.original.letter_type}_${row.original.id}.pdf`,
                            );
                        }
                      })
                    }
                  >
                    Download PDF
                  </Button>
                )}
                {canManage(role) && (
                  <ConfirmDialog
                    trigger={
                      <Button
                        variant="destructive"
                        aria-label={`Delete letter ${row.original.id}`}
                      >
                        Delete
                      </Button>
                    }
                    title="Delete letter?"
                    description="Deletes the archived letter and its stored PDF."
                    confirmLabel="Delete letter"
                    onConfirm={async () => {
                      await action.run(() =>
                        lettersApi.remove(store.api, context, row.original.id),
                      );
                    }}
                  />
                )}
              </>
            ),
          },
        ]}
      />
      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
    </>
  );
}
function Generator({
  onDirtyChange,
}: {
  onDirtyChange: (dirty: boolean) => void;
}) {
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
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [hidden, setHidden] = useState(0),
    [stage, setStage] = useState("editing"),
    [receipt, setReceipt] = useState<number>();
  const dirty = form.formState.isDirty && stage === "editing";
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);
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
  return (
    <>
      <FormPage
        noValidate
        title="Letter generator"
        description="All rendered letters are archived before local download."
        unsaved={dirty}
        onSubmit={form.handleSubmit(generate)}
        saveActions={
          <>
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
                name="project"
                label="Project name"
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
              {(employees.data ?? []).map((e) => (
                <FormField key={e.id} label={`${e.name} (${e.role})`}>
                  <Input
                    type="checkbox"
                    checked={v.worker_ids.includes(e.id)}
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
                </FormField>
              ))}
              {form.formState.errors.worker_ids?.message && (
                <InlineAlert tone="error">
                  {form.formState.errors.worker_ids.message}
                </InlineAlert>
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
