import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Link } from "react-router-dom";
import {
  Download,
  Eye,
  FilePen,
  FileText,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import {
  Button,
  buttonVariants,
  DataTable,
  InlineAlert,
  ConfirmDialog,
  Dialog,
  RHFField,
  RHFTextarea,
  RHFSelect,
  Input,
  Select,
  DateText,
  ListHeader,
  RowActions,
  StatusBadge,
  statusLabel,
  tableTextColumn,
  tableTokenColumn,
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
import { lettersApi, type LetterRow } from "../../api/letters";
import { employeesApi } from "../../api/employees";
import { withStyleText } from "../../api/org-pdf-branding";
import { useDocumentStyle } from "../documents/document-style";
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
import { useDocumentTemplates } from "../../api/document-templates";
import { defaultIdFor } from "../documents/templates/template-model";
import {
  letterCategoryForType,
  letterTemplateDraftAndContext,
  savedTemplateIdFromChoice,
  schemaHasRosterTable,
  TEMPLATE_PREFIX,
  templateLetterSpec,
  templateNeedsWorkerPii,
} from "./template-bridge";
import { LetterWorkflow, describeLetterError } from "./workflow";
import { LetterPreviewDialog } from "./letter-preview";
const VIEWS = ["generator", "history"] as const;
/** A letter saved from the composer carries its text (`has_body`) and the template it was written on. */
const composed = (letter: LetterRow) =>
  letter.has_body === true || letter.has_body === 1 || !!letter.body_html;
export default function LettersPage() {
  const { context } = useWorkspace();
  return (
    <LettersOwner
      key={`${context.sessionKey}:${context.generation}:${context.orgId}`}
    />
  );
}
function LettersOwner() {
  const { role, context } = useWorkspace();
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
      actions={
        <Link
          to={`/org/${context.orgId}/letters/compose`}
          className={buttonVariants({ variant: "secondary" })}
        >
          <FilePen aria-hidden="true" />
          Compose a letter
        </Link>
      }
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
  const [removing, setRemoving] = useState<LetterRow | null>(null);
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
      <DataTable<LetterRow>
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
          tableTextColumn({ accessorKey: "candidate_name", header: "Recipient" }),
          tableTextColumn({ accessorKey: "subject", header: "Subject" }),
          tableTokenColumn({
            accessorKey: "letter_type",
            header: "Type",
            cell: ({ row }) => (
              <StatusBadge
                domain="letter_type"
                value={row.original.letter_type}
              />
            ),
          }),
          tableTokenColumn({
            accessorKey: "issue_date",
            header: "Issued",
            cell: ({ row }) => <DateText value={row.original.issue_date} />,
          }),
          tableTextColumn({ accessorKey: "signatory_name", header: "Signatory" }),
          tableTokenColumn(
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
                  items={[
                    // A letter written in the composer can be opened there again.
                    ...(composed(letter)
                      ? [
                          {
                            label: "Open in composer",
                            icon: <FilePen />,
                            href: `/org/${context.orgId}/letters/compose?letter=${letter.id}`,
                          },
                        ]
                      : []),
                    ...(canManage(role)
                      ? [
                          {
                            label: "Delete",
                            icon: <Trash2 />,
                            destructive: true,
                            onSelect: () => setRemoving(letter),
                          },
                        ]
                      : []),
                  ]}
                />
              );
            },
            },
            "actions",
          ),
        ]}
      />
      {download.error && (
        <InlineAlert tone="error">{download.error}</InlineAlert>
      )}
      {removing && (
        <ConfirmDialog
          open
          title="Delete letter?"
          description={
            composed(removing)
              ? "Deleting a saved letter also deletes its PDF. This cannot be undone."
              : "Deletes the archived letter and its stored PDF."
          }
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
    templates = useDocumentTemplates(),
    recovery = useWriteRecovery("letters:archive");
  const form = useForm<LetterForm>({
      resolver: zodResolver(letterFormSchema),
      defaultValues: {
        ...letterDefaults(organization.name),
        undertaking_template: "inline_table",
        pdf_layout:
          organization.default_pdf_template === "modern"
            ? "modern"
            : "letterhead",
      },
    }),
    v = form.watch();
  const savedUndertakingTemplates = useMemo(
    () =>
      templates.library.items.filter(
        (item) =>
          item.kind === "letter" &&
          (item.category === "undertaking" ||
            schemaHasRosterTable(item.layoutSchemaV2)),
      ),
    [templates.library.items],
  );
  const defaultUndertakingId = defaultIdFor(
    templates.library,
    "letter",
    "undertaking",
  );
  const currentLetterCategory = letterCategoryForType(v.type);
  const savedTypeTemplates = useMemo(
    () =>
      templates.library.items.filter(
        (item) =>
          item.kind === "letter" &&
          (!item.category || item.category === currentLetterCategory),
      ),
    [templates.library.items, currentLetterCategory],
  );
  const resolveSelectedTemplate = (values: LetterForm) => {
    const choice =
      values.type === "undertaking"
        ? values.undertaking_template
        : values.letter_template_id;
    const id = savedTemplateIdFromChoice(choice);
    if (!id) return undefined;
    return templates.library.items.find(
      (item) => item.id === id && item.kind === "letter",
    );
  };
  const selectedTemplate = resolveSelectedTemplate(v);
  useEffect(() => {
    if (!defaultUndertakingId) return;
    if (form.getFieldState("undertaking_template").isDirty) return;
    const exists = savedUndertakingTemplates.some(
      (item) => item.id === defaultUndertakingId,
    );
    if (exists && form.getValues("undertaking_template") === "inline_table") {
      form.setValue(
        "undertaking_template",
        `${TEMPLATE_PREFIX}${defaultUndertakingId}`,
        { shouldDirty: false },
      );
    }
  }, [defaultUndertakingId, savedUndertakingTemplates, form]);
  const selectedWorkers = (employees.data ?? []).filter((e) =>
    v.worker_ids.includes(e.id),
  );
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [brandingWarning, setBrandingWarning] = useState(""),
    [hidden, setHidden] = useState(0),
    [stage, setStage] = useState("editing"),
    [receipt, setReceipt] = useState<number>(),
    [batchDesignation, setBatchDesignation] = useState(""),
    [workerSearch, setWorkerSearch] = useState(""),
    [selectedRole, setSelectedRole] = useState("all"),
    [viewMode, setViewMode] = useState<"all" | "selected">("all"),
    [displayLimit, setDisplayLimit] = useState(60),
    [tableSearch, setTableSearch] = useState(""),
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
      // Auto-select by default for small rosters (<=25). For large enterprise rosters (e.g. 1000 employees),
      // leave unselected so users can choose trades/teams without freezing the browser.
      if (employees.data.length <= 25) {
        form.setValue(
          "worker_ids",
          employees.data.map((e) => e.id),
        );
      }
    }
  }, [employees.data, form]);
  const defaultHrLayout =
    organization.default_pdf_template === "modern" ? "modern" : "letterhead";
  const documentStyle = useDocumentStyle();
  const current = () => owner.current.active && store.isCurrent(context);
  const finish = async (values: LetterForm) => {
    const token = owner.current;
    const fresh = () =>
      token.active && owner.current === token && store.isCurrent(context);
    const request = controller.current!;
    const f = new LetterWorkflow({
      current: fresh,
      render: async () => {
        const chosenTemplate = resolveSelectedTemplate(values);
        setBrandingWarning("");
        try {
          if (chosenTemplate) {
            const { createDocumentPdf } = await import("../documents/pdf");
            const { draft, extraContext, runtimeData } =
              letterTemplateDraftAndContext(
                organization,
                values,
                chosenTemplate,
                printable.current,
              );
            return await createDocumentPdf(
              organization,
              draft,
              context,
              () => fresh(),
              request.signal,
              undefined,
              extraContext,
              (message) => {
                if (fresh()) setBrandingWarning(message);
              },
              runtimeData,
            );
          }
          const { renderBrandedPdf } = await import("../../api/render-branded");
          return await renderBrandedPdf(
            organization,
            // The header look and footer line of the organization's default invoice template fill what the letter
            // leaves empty; the letterhead stays the "PDF page layout" choice.
            withStyleText(
              values.type === "undertaking"
                ? undertakingSpec(organization, values, printable.current)
                : letterSpec(organization, values),
              documentStyle,
            ),
            values.pdf_layout,
            context,
            () => fresh(),
            request.signal,
            (message) => {
              if (fresh()) setBrandingWarning(message);
            },
          );
        } finally {
          printable.current = [];
        }
      },
      archive: async (pdf) => {
        const chosenTemplate = resolveSelectedTemplate(values);
        const templateMeta = chosenTemplate
          ? {
              id: chosenTemplate.id,
              name: chosenTemplate.name,
              version: templates.versions.get(chosenTemplate.id) ?? null,
            }
          : undefined;
        recovery.recovery.begin();
        try {
          const row = await lettersApi.archive(
            store.api,
            context,
            letterMetadata(values, templateMeta),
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
      const chosenTemplate = resolveSelectedTemplate(values);
      setError("");
      setPreview({
        spec: chosenTemplate
          ? templateLetterSpec(organization, values, chosenTemplate, selected)
          : values.type === "undertaking"
            ? undertakingSpec(organization, values, selected)
            : letterSpec(organization, values),
        values: structuredClone(values),
      });
    } catch (e) {
      console.error("[letters] Preview failed:", e);
      setError(describeLetterError(e));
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
      const chosenTemplate = resolveSelectedTemplate(values);
      const needsWorkerRoster =
        values.type === "undertaking" ||
        (chosenTemplate ? schemaHasRosterTable(chosenTemplate.layoutSchemaV2) : false);
      const needsPiiReveal =
        values.type === "undertaking" || templateNeedsWorkerPii(chosenTemplate);
      if (needsWorkerRoster) {
        const selected = (employees.data ?? []).filter((e) =>
          values.worker_ids.includes(e.id),
        );
        if (selected.length !== values.worker_ids.length)
          throw Error("Selected workers are unavailable.");
        const rows: Employee[] = [];
        for (const e of selected) {
          let row = e;
          if (needsPiiReveal && canManage(role) && piiHidden(e)) {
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
        const count = needsPiiReveal ? rows.filter(piiHidden).length : 0;
        if (count) {
          setHidden(count);
          setBusy(false);
          return;
        }
      } else if (needsPiiReveal && values.employee_id) {
        const emp = (employees.data ?? []).find(
          (e) => String(e.id) === String(values.employee_id),
        );
        if (emp) {
          let row = emp;
          if (canManage(role) && piiHidden(emp)) {
            try {
              row = await employeesApi.reveal(
                store.api,
                context,
                emp.id,
                controller.current.signal,
              );
            } catch (ex) {
              if (!(ex instanceof ApiError && ex.status === 403)) throw ex;
              row = { ...emp, pii_unavailable: true };
            }
          }
          if (!current()) return;
          printable.current = [row];
          if (piiHidden(row)) {
            setHidden(1);
            setBusy(false);
            return;
          }
        }
      }
      await finish(values);
    } catch (e) {
      console.error("[letters] Generate failed:", e);
      printable.current = [];
      submitted.current = undefined;
      if (current()) {
        setBusy(false);
        setError(describeLetterError(e));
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

  const overridesMap = useMemo(
    () => v.worker_overrides ?? {},
    [v.worker_overrides],
  );
  const hasCustomOverrides = useMemo(
    () =>
      Object.keys(overridesMap).some(
        (id) =>
          v.worker_ids.includes(Number(id)) &&
          Object.values(overridesMap[id] ?? {}).some(
            (val) => typeof val === "string" && val.trim().length > 0,
          ),
      ),
    [overridesMap, v.worker_ids],
  );

  const roleCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const e of employees.data ?? []) {
      const roleName = e.role?.trim() || "Unassigned";
      counts[roleName] = (counts[roleName] || 0) + 1;
    }
    return counts;
  }, [employees.data]);

  const uniqueRoles = useMemo(() => {
    return Object.keys(roleCounts).sort((a, b) => a.localeCompare(b));
  }, [roleCounts]);

  const filteredEmployees = useMemo(() => {
    const all = employees.data ?? [];
    return all.filter((e) => {
      if (viewMode === "selected" && !v.worker_ids.includes(e.id)) {
        return false;
      }
      if (selectedRole !== "all") {
        const eRole = e.role?.trim() || "Unassigned";
        if (eRole !== selectedRole) return false;
      }
      if (workerSearch.trim()) {
        const q = workerSearch.toLowerCase().trim();
        const matchesName = e.name.toLowerCase().includes(q);
        const matchesRole = (e.role ?? "").toLowerCase().includes(q);
        const matchesNat = (e.nationality ?? "").toLowerCase().includes(q);
        if (!matchesName && !matchesRole && !matchesNat) return false;
      }
      return true;
    });
  }, [employees.data, viewMode, v.worker_ids, selectedRole, workerSearch]);

  const visibleEmployees = useMemo(() => {
    return filteredEmployees.slice(0, displayLimit);
  }, [filteredEmployees, displayLimit]);

  const filteredIds = useMemo(
    () => new Set(filteredEmployees.map((e) => e.id)),
    [filteredEmployees],
  );

  const isAllFilteredSelected =
    filteredEmployees.length > 0 &&
    filteredEmployees.every((e) => v.worker_ids.includes(e.id));

  const toggleAllFiltered = () => {
    if (isAllFilteredSelected) {
      form.setValue(
        "worker_ids",
        v.worker_ids.filter((id) => !filteredIds.has(id)),
        { shouldDirty: true, shouldValidate: true },
      );
    } else {
      const combined = Array.from(
        new Set([...v.worker_ids, ...filteredEmployees.map((e) => e.id)]),
      );
      form.setValue("worker_ids", combined, {
        shouldDirty: true,
        shouldValidate: true,
      });
    }
  };

  const visibleTableWorkers = useMemo(() => {
    return selectedWorkers.filter((e) => {
      if (!tableSearch.trim()) return true;
      const q = tableSearch.toLowerCase().trim();
      const overrides = overridesMap[String(e.id)] ?? {};
      const name = overrides.name ?? e.name;
      const desig = overrides.designation ?? e.role ?? "";
      const eid = overrides.national_id ?? e.national_id ?? e.passport_number ?? "";
      const nat = overrides.nationality ?? e.nationality ?? "";
      return (
        name.toLowerCase().includes(q) ||
        desig.toLowerCase().includes(q) ||
        eid.toLowerCase().includes(q) ||
        nat.toLowerCase().includes(q)
      );
    });
  }, [selectedWorkers, tableSearch, overridesMap]);

  const applyBatchDesignation = (designation: string) => {
    if (!designation.trim()) return;
    const currentOverrides = form.getValues("worker_overrides") ?? {};
    const next = { ...currentOverrides };
    const targetIds = tableSearch.trim()
      ? visibleTableWorkers.map((w) => w.id)
      : v.worker_ids;
    for (const id of targetIds) {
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
                    undertaking_template: "inline_table",
                    pdf_layout: defaultHrLayout,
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
              onValueChange={() => {
                form.setValue("letter_template_id", "", { shouldDirty: false });
              }}
            />
            <RHFSelect
              control={form.control}
              name="pdf_layout"
              label="PDF layout & branding"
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
            {v.type === "undertaking" && (
              <>
                <RHFSelect
                  control={form.control}
                  name="undertaking_template"
                  label="Undertaking template"
                  options={[
                    ...savedUndertakingTemplates.map((item) => ({
                      value: `${TEMPLATE_PREFIX}${item.id}`,
                      label:
                        item.id === defaultUndertakingId
                          ? `${item.name} (saved default)`
                          : `${item.name} (saved template)`,
                    })),
                    {
                      value: "inline_table",
                      label: "Site Undertaking (Table in Body — HSE Format)",
                    },
                    {
                      value: "standard",
                      label: "Standard 2-Page Undertaking (Workers on Page 2)",
                    },
                  ]}
                />
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    to={
                      selectedTemplate
                        ? `/org/${context.orgId}/documents/templates/${selectedTemplate.id}`
                        : `/org/${context.orgId}/documents/templates?kind=letter&letterType=undertaking`
                    }
                    className={buttonVariants({ variant: "ghost", size: "sm" })}
                  >
                    {selectedTemplate
                      ? `Edit "${selectedTemplate.name}" in Templates`
                      : "Customize undertaking templates"}
                  </Link>
                </div>
              </>
            )}
            {v.type !== "undertaking" && savedTypeTemplates.length > 0 && (
              <>
                <RHFSelect
                  control={form.control}
                  name="letter_template_id"
                  label="Saved template (optional)"
                  options={[
                    { value: "", label: "Built-in layout" },
                    ...savedTypeTemplates.map((item) => ({
                      value: `${TEMPLATE_PREFIX}${item.id}`,
                      label: item.name,
                    })),
                  ]}
                />
                {selectedTemplate && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      to={`/org/${context.orgId}/documents/templates/${selectedTemplate.id}`}
                      className={buttonVariants({ variant: "ghost", size: "sm" })}
                    >
                      {`Edit "${selectedTemplate.name}" in Templates`}
                    </Link>
                  </div>
                )}
              </>
            )}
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
              <RHFTextarea
                control={form.control}
                name="client_address"
                label="Client address"
                inputProps={{
                  rows: 3,
                  autoComplete: "street-address",
                  placeholder: "e.g. Plot 42, Dubai South\nDubai, AE",
                }}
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
              <div className="worker-picker-container">
                <div className="worker-picker-top-bar">
                  <div className="worker-picker-search-group">
                    <Input
                      className="worker-picker-search"
                      placeholder="Search workers (name, role, nat)..."
                      value={workerSearch}
                      onChange={(e) => {
                        setWorkerSearch(e.target.value);
                        setDisplayLimit(60);
                      }}
                      aria-label="Search workers"
                    />
                    <Select
                      className="worker-picker-role-select"
                      value={selectedRole}
                      onChange={(e) => {
                        setSelectedRole(e.target.value);
                        setDisplayLimit(60);
                      }}
                      aria-label="Filter by role"
                    >
                      <option value="all">
                        All trades / roles ({employees.data?.length ?? 0})
                      </option>
                      {uniqueRoles.map((role) => (
                        <option key={role} value={role}>
                          {role} ({roleCounts[role] ?? 0})
                        </option>
                      ))}
                    </Select>
                  </div>

                  <div
                    className="worker-picker-view-toggle"
                    role="tablist"
                    aria-label="Worker filter mode"
                  >
                    <Button
                      variant="ghost"
                      size="sm"
                      type="button"
                      role="tab"
                      aria-selected={viewMode === "all"}
                      className={cn(
                        "worker-toggle-btn",
                        viewMode === "all" && "worker-toggle-btn--active",
                      )}
                      onClick={() => {
                        setViewMode("all");
                        setDisplayLimit(60);
                      }}
                    >
                      All employees ({employees.data?.length ?? 0})
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      type="button"
                      role="tab"
                      aria-selected={viewMode === "selected"}
                      className={cn(
                        "worker-toggle-btn",
                        viewMode === "selected" && "worker-toggle-btn--active",
                      )}
                      onClick={() => {
                        setViewMode("selected");
                        setDisplayLimit(60);
                      }}
                    >
                      Selected on Letter ({selectedWorkers.length})
                    </Button>
                  </div>
                </div>

                <div className="worker-picker-actions-bar">
                  <div className="worker-picker-stats">
                    <span className="worker-selected-badge">
                      {selectedWorkers.length} selected for letter
                    </span>
                    {filteredEmployees.length !==
                      (employees.data?.length ?? 0) && (
                      <span>(showing {filteredEmployees.length} matching)</span>
                    )}
                  </div>

                  <div className="worker-picker-actions">
                    <Button
                      variant="secondary"
                      size="sm"
                      type="button"
                      onClick={toggleAllFiltered}
                      disabled={filteredEmployees.length === 0}
                    >
                      {isAllFilteredSelected
                        ? selectedRole !== "all"
                          ? `Deselect all ${selectedRole}s`
                          : "Deselect matching"
                        : selectedRole !== "all"
                          ? `Select all ${selectedRole}s`
                          : "Select matching"}
                    </Button>
                    {selectedWorkers.length > 0 && (
                      <Button
                        variant="ghost"
                        size="sm"
                        type="button"
                        onClick={() =>
                          form.setValue("worker_ids", [], {
                            shouldDirty: true,
                            shouldValidate: true,
                          })
                        }
                      >
                        Clear workers
                      </Button>
                    )}
                  </div>
                </div>

                <div
                  className="worker-checklist-grid"
                  role="group"
                  aria-label="Workers selection"
                >
                  {visibleEmployees.length === 0 ? (
                    <div className="worker-empty-state">
                      {viewMode === "selected"
                        ? "No workers currently selected for this letter. Switch to 'All employees' to pick workers."
                        : "No workers match the selected trade or search criteria."}
                    </div>
                  ) : (
                    visibleEmployees.map((e) => {
                      const isSelected = v.worker_ids.includes(e.id);
                      const overrides = v.worker_overrides?.[String(e.id)];
                      const hasOverride =
                        overrides &&
                        Object.values(overrides).some(
                          (val) =>
                            typeof val === "string" && val.trim().length > 0,
                        );
                      return (
                        <label
                          key={e.id}
                          htmlFor={`worker-select-${e.id}`}
                          className={cn(
                            "worker-check-item",
                            isSelected && "worker-check-item--selected",
                          )}
                        >
                          <Input
                            id={`worker-select-${e.id}`}
                            type="checkbox"
                            className="worker-check-box"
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
                          <span className="worker-check-name">{e.name}</span>
                          {e.role && (
                            <span className="worker-check-role">
                              ({e.role})
                            </span>
                          )}
                          {hasOverride && (
                            <span
                              className="worker-check-edited"
                              title="Has customized details for this letter"
                            >
                              *
                            </span>
                          )}
                        </label>
                      );
                    })
                  )}
                </div>

                {filteredEmployees.length > displayLimit && (
                  <div className="worker-picker-pagination">
                    <span>
                      Showing {visibleEmployees.length} of{" "}
                      {filteredEmployees.length} employees
                    </span>
                    <Button
                      variant="secondary"
                      size="sm"
                      type="button"
                      onClick={() => setDisplayLimit((prev) => prev + 60)}
                    >
                      Load more (
                      {filteredEmployees.length - displayLimit} remaining)
                    </Button>
                  </div>
                )}
              </div>

              {form.formState.errors.worker_ids?.message && (
                <InlineAlert tone="error">
                  {form.formState.errors.worker_ids.message}
                </InlineAlert>
              )}

              {selectedWorkers.length > 0 && (
                <div
                  className="worker-overrides-section"
                  aria-label="Worker details customization"
                >
                  <div className="worker-overrides-header">
                    <div className="worker-overrides-title-group">
                      <h4 className="worker-overrides-title">
                        Customize Worker Details
                        <span className="worker-overrides-count-badge">
                          {selectedWorkers.length} selected
                        </span>
                      </h4>
                      <p className="worker-overrides-subtitle">
                        Edit Designation (e.g. ELE, FORMEAN), Nationality, Emirates ID (EID), Expiry Date, or Company Name for this letter.
                      </p>
                    </div>

                    <div className="worker-overrides-toolbar">
                      <Input
                        className="worker-table-filter-input"
                        placeholder="Filter table rows..."
                        value={tableSearch}
                        onChange={(ev) => setTableSearch(ev.target.value)}
                        aria-label="Filter customization table"
                      />

                      <div className="worker-overrides-batch-group">
                        <span className="worker-batch-label">
                          Quick apply designation:
                        </span>
                        <Input
                          className="worker-batch-input"
                          placeholder="e.g. ELE, FORMEAN"
                          value={batchDesignation}
                          onChange={(ev) => setBatchDesignation(ev.target.value)}
                          aria-label="Batch designation"
                        />
                        <Button
                          variant="secondary"
                          size="sm"
                          type="button"
                          onClick={() => applyBatchDesignation(batchDesignation)}
                          disabled={!batchDesignation.trim()}
                        >
                          Apply to all
                        </Button>
                      </div>

                      {hasCustomOverrides && (
                        <Button
                          variant="ghost"
                          size="sm"
                          type="button"
                          onClick={resetWorkerOverrides}
                        >
                          Reset to defaults
                        </Button>
                      )}
                    </div>
                  </div>

                  <div className="worker-table-container">
                    {/* eslint-disable-next-line local/feature-policy */}
                    <table className="worker-details-table">
                      <thead>
                        <tr>
                          <th className="th-num">#</th>
                          <th className="th-name">Worker Name</th>
                          <th className="th-desig">Designation</th>
                          <th className="th-nat">Nationality</th>
                          <th className="th-eid">Emirates ID (EID)</th>
                          <th className="th-expiry">EID Expiry</th>
                          <th className="th-company">Company</th>
                          <th
                            className="th-action"
                            title="Remove worker from letter"
                          >
                            ✕
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {visibleTableWorkers.map((e, idx) => {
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
                              <td className="worker-row-index">{idx + 1}</td>
                              <td>
                                <Input
                                  className="worker-table-input"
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
                                    "worker-table-input",
                                    overrides.designation &&
                                      "worker-table-input--modified",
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
                                  className="worker-table-input"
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
                                  className="worker-table-input"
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
                                  className="worker-table-input"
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
                                  className="worker-table-input"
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
                              <td className="worker-row-action">
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  className="worker-action-remove-btn"
                                  title={`Remove ${e.name} from letter`}
                                  aria-label={`Remove ${e.name} from letter`}
                                  onClick={() =>
                                    form.setValue(
                                      "worker_ids",
                                      v.worker_ids.filter((id) => id !== e.id),
                                      {
                                        shouldDirty: true,
                                        shouldValidate: true,
                                      },
                                    )
                                  }
                                >
                                  <X size={14} aria-hidden="true" />
                                </Button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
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
        {brandingWarning && (
          <InlineAlert tone="warning" title="Company logo skipped">
            {brandingWarning}
          </InlineAlert>
        )}
        {error && <InlineAlert tone="error">{error}</InlineAlert>}
      </FormPage>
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
