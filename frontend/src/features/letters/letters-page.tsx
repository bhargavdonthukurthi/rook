import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Link } from "react-router-dom";
import {
  ArrowDown,
  ArrowUp,
  Download,
  Eye,
  FilePen,
  FileText,
  RefreshCw,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import {
  Button,
  buttonVariants,
  Checkbox,
  DataTable,
  FilterField,
  InlineAlert,
  ConfirmDialog,
  Dialog,
  IconButton,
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
import { matchesCapability } from "../../app/capabilities";
import { canManage } from "../../auth/permissions";
import { queryKey } from "../../auth/session";
import { letterDraftsApi, lettersApi, type LetterRow } from "../../api/letters";
import { employeesApi } from "../../api/employees";
import { withStyleText } from "../../api/org-pdf-branding";
import { useDocumentStyle } from "../documents/public";
import { useResourceAction } from "../../api/resource-hooks";
import { useEmployees } from "../employees/public";
import { piiHidden, type Employee } from "../employees/public";
import { useOwnedAction } from "../../api/owned-action";
import { useWriteRecovery } from "../../api/write-recovery";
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
  defaultUndertakingColumns,
  documentId,
  UNDERTAKING_OPTIONAL_FIELDS,
  type LetterForm,
  type LetterRecord,
  type UndertakingColumnConfig,
  type UndertakingOptionalFieldKey,
  type UndertakingTableColumnKey,
} from "./model";
import { useDocumentTemplates } from "../../api/document-templates";
import { defaultIdFor, LETTER_TYPE_CAPABILITIES } from "../documents/public";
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
type WorkerOverrideField =
  | "name"
  | "designation"
  | "nationality"
  | "national_id"
  | "eid_expiry"
  | "company_name";
type WorkerTableRow = {
  employee: Employee;
  overrides: NonNullable<LetterForm["worker_overrides"]>[string];
  defaultCompany: string;
  onOverride: (
    workerId: number | string,
    field: WorkerOverrideField,
    val: string,
  ) => void;
  onRemove: (workerId: number) => void;
};

function buildWorkerColumnDef(
  key: UndertakingTableColumnKey,
  headerLabel: string,
): ColumnDef<WorkerTableRow> {
  switch (key) {
    case "row_number":
      return {
        id: "index",
        header: headerLabel,
        enableSorting: false,
        meta: {
          align: "center",
          headerClassName: "th-num",
          cellClassName: "worker-row-index",
        },
        cell: ({ row }) => row.index + 1,
      };
    case "name":
      return {
        id: "name",
        header: headerLabel,
        enableSorting: false,
        meta: { headerClassName: "th-name" },
        cell: ({ row }) => {
          const { employee: e, overrides, onOverride } = row.original;
          return (
            <Input
              className="worker-table-input"
              aria-label={`Worker ${e.name} name`}
              value={overrides.name ?? e.name}
              placeholder={e.name}
              onChange={(ev) => onOverride(e.id, "name", ev.target.value)}
            />
          );
        },
      };
    case "designation":
      return {
        id: "designation",
        header: headerLabel,
        enableSorting: false,
        meta: { headerClassName: "th-desig" },
        cell: ({ row }) => {
          const { employee: e, overrides, onOverride } = row.original;
          const defaultRole = e.role || "";
          return (
            <Input
              className={cn(
                "worker-table-input",
                overrides.designation && "worker-table-input--modified",
              )}
              aria-label={`Worker ${e.name} designation`}
              value={overrides.designation ?? defaultRole}
              placeholder={defaultRole || "Designation"}
              onChange={(ev) => onOverride(e.id, "designation", ev.target.value)}
            />
          );
        },
      };
    case "nationality":
      return {
        id: "nationality",
        header: headerLabel,
        enableSorting: false,
        meta: { headerClassName: "th-nat" },
        cell: ({ row }) => {
          const { employee: e, overrides, onOverride } = row.original;
          const defaultNat = e.nationality || "INDIAN";
          return (
            <Input
              className="worker-table-input"
              aria-label={`Worker ${e.name} nationality`}
              value={overrides.nationality ?? defaultNat}
              placeholder={defaultNat}
              onChange={(ev) => onOverride(e.id, "nationality", ev.target.value)}
            />
          );
        },
      };
    case "document_id":
      return {
        id: "national_id",
        header: headerLabel,
        enableSorting: false,
        meta: { headerClassName: "th-eid" },
        cell: ({ row }) => {
          const { employee: e, overrides, onOverride } = row.original;
          const defaultDoc =
            documentId(e) || e.national_id || e.passport_number || "";
          return (
            <Input
              className="worker-table-input"
              aria-label={`Worker ${e.name} Emirates ID`}
              value={overrides.national_id ?? defaultDoc}
              placeholder="Emirates ID"
              onChange={(ev) => onOverride(e.id, "national_id", ev.target.value)}
            />
          );
        },
      };
    case "eid_expiry":
      return {
        id: "eid_expiry",
        header: headerLabel,
        enableSorting: false,
        meta: { headerClassName: "th-expiry" },
        cell: ({ row }) => {
          const { employee: e, overrides, onOverride } = row.original;
          const defaultExpiry = e.passport_expiry
            ? e.passport_expiry.includes("-")
              ? e.passport_expiry.split("-").reverse().join("/")
              : e.passport_expiry
            : "";
          return (
            <Input
              className="worker-table-input"
              aria-label={`Worker ${e.name} EID expiry`}
              value={overrides.eid_expiry ?? defaultExpiry}
              placeholder="DD/MM/YYYY"
              onChange={(ev) => onOverride(e.id, "eid_expiry", ev.target.value)}
            />
          );
        },
      };
    case "department":
      return {
        id: "department",
        header: headerLabel,
        enableSorting: false,
        cell: ({ row }) => row.original.employee.department || "—",
      };
    case "joining_date":
      return {
        id: "joining_date",
        header: headerLabel,
        enableSorting: false,
        cell: ({ row }) => row.original.employee.joining_date || "—",
      };
    case "company_code":
      return {
        id: "company_name",
        header: headerLabel,
        enableSorting: false,
        meta: { headerClassName: "th-company" },
        cell: ({ row }) => {
          const {
            employee: e,
            overrides,
            defaultCompany,
            onOverride,
          } = row.original;
          return (
            <Input
              className="worker-table-input"
              aria-label={`Worker ${e.name} company name`}
              value={overrides.company_name ?? defaultCompany}
              placeholder={defaultCompany}
              onChange={(ev) => onOverride(e.id, "company_name", ev.target.value)}
            />
          );
        },
      };
  }
}

const WORKER_ACTION_COLUMN: ColumnDef<WorkerTableRow> = {
  id: "actions",
  header: () => <span title="Remove worker from letter">✕</span>,
  enableSorting: false,
  meta: {
    align: "center",
    headerClassName: "th-action",
    cellClassName: "worker-row-action",
  },
  cell: ({ row }) => {
    const { employee: e, onRemove } = row.original;
    return (
      <Button
        variant="ghost"
        size="icon-sm"
        className="worker-action-remove-btn"
        title={`Remove ${e.name} from letter`}
        aria-label={`Remove ${e.name} from letter`}
        onClick={() => onRemove(e.id)}
      >
        <X size={14} aria-hidden="true" />
      </Button>
    );
  },
};

const UNDERTAKING_KEY_SET = new Set<string>([
  "row_number",
  "name",
  "designation",
  "nationality",
  "document_id",
  "eid_expiry",
  "department",
  "joining_date",
  "company_code",
]);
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
  // Saved documents are the starting point. Older generator links still work.
  const [requested, setRequested] = useTabParam(VIEWS, "history");
  const view = viewer ? "history" : requested;
  return (
    <ListPage
      operational={view === "history"}
      title="Business Documents"
      description="Create, reuse and keep your business documents in one place."
      actions={
        <>
          <Link
            to={`/org/${context.orgId}/documents/templates?kind=letter`}
            className={buttonVariants({ variant: "secondary" })}
          >
            Templates
          </Link>
          {!viewer && <Link
            to={`/org/${context.orgId}/letters/compose?template=starter-letter-other`}
            className={buttonVariants({ variant: "primary" })}
          >
            <FilePen aria-hidden="true" />
            New document
          </Link>}
        </>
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
        <TabsList label="Business Documents views">
          <TabsTrigger value="history">Documents</TabsTrigger>
          <TabsTrigger value="generator" disabled={viewer}>
            Letter generator
          </TabsTrigger>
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
  const [lifecycle, setLifecycle] = useState<{ letter: LetterRow; kind: "archive" | "restore" } | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [draftToArchive, setDraftToArchive] = useState<{ id: number; title: string } | null>(null);
  const [draftSearch, setDraftSearch] = useState("");
  const [draftQuery, setDraftQuery] = useState("");
  const [draftPage, setDraftPage] = useState(0);
  useEffect(() => {
    const timer = window.setTimeout(() => { setDraftQuery(draftSearch.trim()); setDraftPage(0); }, 250);
    return () => window.clearTimeout(timer);
  }, [draftSearch]);
  const draftAction = useResourceAction();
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
  const drafts = useQuery({
    queryKey: queryKey(context, "letter-drafts", draftQuery, draftPage),
    queryFn: ({ signal }) => letterDraftsApi.list(store.api, context, signal, false, { q: draftQuery, limit: 21, offset: draftPage * 20 }),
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
      <section aria-label="Draft documents" className="space-y-2">
        <h2>Drafts</h2>
        <Input aria-label="Search drafts" value={draftSearch} onChange={(event) => setDraftSearch(event.target.value)} placeholder="Search drafts" />
        {drafts.isPending && <p>Loading drafts…</p>}
        {drafts.isError && <InlineAlert tone="error">Drafts could not be loaded. <Button type="button" variant="secondary" onClick={() => void drafts.refetch()}>Try again</Button></InlineAlert>}
        {drafts.data?.length === 0 && <p>{draftQuery ? "No drafts match your search." : "No drafts yet."}</p>}
        {drafts.data && drafts.data.length > 0 && <ul>{drafts.data.slice(0, 20).map((draft) => <li key={draft.id} className="flex flex-wrap items-center gap-2"><Link to={`/org/${context.orgId}/letters/compose?draft=${draft.id}`}>{draft.title || "Untitled document"}</Link>{canManage(role) && <Button type="button" variant="ghost" aria-label={`Archive draft ${draft.title || "Untitled document"}`} onClick={() => setDraftToArchive(draft)}>Archive</Button>}</li>)}</ul>}
        {(draftPage > 0 || (drafts.data?.length ?? 0) > 20) && <div className="flex gap-2"><Button type="button" variant="secondary" disabled={draftPage === 0} onClick={() => setDraftPage((page) => page - 1)}>Previous drafts</Button><Button type="button" variant="secondary" disabled={(drafts.data?.length ?? 0) <= 20} onClick={() => setDraftPage((page) => page + 1)}>Next drafts</Button></div>}
      </section>
      {draftToArchive && <ConfirmDialog open title="Archive draft?" description={`Archive ${draftToArchive.title || "this untitled document"}? You can restore it from Cleanup.`} confirmLabel="Archive draft" onOpenChange={(open) => { if (!open) setDraftToArchive(null); }} onConfirm={async () => { const ok = await draftAction.run(() => letterDraftsApi.archive(store.api, context, draftToArchive.id), ["letter-drafts"], "Draft archived."); if (!ok) throw new Error("The draft could not be archived."); setDraftToArchive(null); }} />}
      <ListHeader
        icon={<FileText />}
        objectLabel="Documents"
        title="Saved documents"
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
            : `${(q.data ?? []).filter((letter) => Boolean(letter.archived_at) === showArchived).length} letters`
        }
      />
      {recovery.state.required && (
        <InlineAlert tone="warning">
          Review persisted letter records before starting another letter.
          Refresh history after the current archive settles.
        </InlineAlert>
      )}
      <DataTable<LetterRow>
        operational={{ userId: context.userId, orgId: context.orgId, tableId: "letters.history" }}
        mode="client"
        label="Saved documents"
        data={(q.data ?? []).filter((letter) => Boolean(letter.archived_at) === showArchived)}
        filters={<FilterField label="View"><Select value={showArchived ? "archived" : "active"} onChange={(event) => setShowArchived(event.target.value === "archived")}><option value="active">Active letters</option><option value="archived">Archived letters</option></Select></FilterField>}
        getRowId={(r) => String(r.id)}
        loading={q.isLoading}
        error={q.isError ? safeMessage(q.error) : undefined}
        onRetry={() => void q.refetch()}
        emptyTitle={showArchived ? "No archived letters" : "No saved letters"}
        emptyDescription={showArchived ? "Archived letters will appear here." : "Saved letters appear here with their PDFs."}
        columns={[
          tableTextColumn({ accessorKey: "candidate_name", header: "Recipient", enableHiding: false }),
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
                    ...(composed(letter) && !letter.archived_at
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
                          { label: letter.archived_at ? "Restore" : "Archive", onSelect: () => setLifecycle({ letter, kind: letter.archived_at ? "restore" : "archive" }) },
                          ...(letter.archived_at ? [
                          {
                            label: "Delete",
                            icon: <Trash2 />,
                            destructive: true,
                            onSelect: () => setRemoving(letter),
                          }] : []),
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
      {lifecycle && <ConfirmDialog open title={`${lifecycle.kind === "archive" ? "Archive" : "Restore"} letter?`} description={`${lifecycle.kind === "archive" ? "Archive" : "Restore"} the letter for ${lifecycle.letter.candidate_name || "this recipient"}? Its PDF and history remain available.`} confirmLabel={lifecycle.kind === "archive" ? "Confirm archive" : "Confirm restore"} onOpenChange={(open) => { if (!open) setLifecycle(null); }} onConfirm={async () => { const ok = await removal.run(() => lifecycle.kind === "archive" ? lettersApi.archiveRecord(store.api, context, lifecycle.letter.id) : lettersApi.restoreRecord(store.api, context, lifecycle.letter.id), ["letters"], "Letter updated."); if (!ok) throw failure.current instanceof Error ? failure.current : new Error("The letter could not be updated."); setLifecycle(null); }} />}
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
  const availableLetterTypes = useMemo(
    () =>
      letterTypes.filter((type) => {
        if (type === "undertaking") {
          return (
            matchesCapability(
              LETTER_TYPE_CAPABILITIES.undertaking,
              modules,
              organization,
              role,
            ) && modules.includes("employees")
          );
        }
        const capKey = type === "salaryRevision" ? "salary_revision" : type;
        return matchesCapability(
          LETTER_TYPE_CAPABILITIES[capKey],
          modules,
          organization,
          role,
        );
      }),
    [modules, organization, role],
  );
  useEffect(() => {
    if (
      availableLetterTypes.length > 0 &&
      !availableLetterTypes.includes(v.type)
    ) {
      form.setValue("type", availableLetterTypes[0]!, { shouldDirty: false });
      form.setValue("letter_template_id", "", { shouldDirty: false });
    }
  }, [availableLetterTypes, v.type, form]);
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
    [undertakingControlsOpen, setUndertakingControlsOpen] = useState(false),
    [preview, setPreview] = useState<{
      spec: PdfDocumentSpec;
      values: LetterForm;
    }>();

  const templateBaseColumns = useMemo<UndertakingColumnConfig[]>(() => {
    if (selectedTemplate) {
      for (const row of selectedTemplate.layoutSchemaV2.rows) {
        if (row.visible === false) continue;
        for (const col of row.columns) {
          if (col.block.type === "roster_table") {
            const seen = new Set<string>();
            const mapped: UndertakingColumnConfig[] = [];
            for (const rc of col.block.columns) {
              if (UNDERTAKING_KEY_SET.has(rc.key) && !seen.has(rc.key)) {
                seen.add(rc.key);
                mapped.push({
                  key: rc.key as UndertakingTableColumnKey,
                  label: rc.label,
                  visible: rc.visible !== false,
                });
              }
            }
            for (const def of defaultUndertakingColumns("standard")) {
              if (!seen.has(def.key)) {
                mapped.push({ ...def, visible: false });
              }
            }
            if (mapped.length > 0) return mapped;
          }
        }
      }
    }
    return defaultUndertakingColumns(
      v.undertaking_template === "inline_table" ? "inline_table" : "standard",
    );
  }, [selectedTemplate, v.undertaking_template]);

  const activeUndertakingColumns = useMemo<UndertakingColumnConfig[]>(
    () =>
      v.undertaking_columns?.length
        ? v.undertaking_columns
        : templateBaseColumns,
    [v.undertaking_columns, templateBaseColumns],
  );

  const showUndertakingField = useCallback(
    (key: UndertakingOptionalFieldKey) =>
      v.undertaking_visible_fields?.[key] !== false,
    [v.undertaking_visible_fields],
  );

  const workerTableColumns = useMemo<ColumnDef<WorkerTableRow>[]>(() => {
    const visible = activeUndertakingColumns.filter((c) => c.visible !== false);
    const cols = visible.length > 0 ? visible : [activeUndertakingColumns[0]!];
    return [
      ...cols.map((c) => buildWorkerColumnDef(c.key, c.label)),
      WORKER_ACTION_COLUMN,
    ];
  }, [activeUndertakingColumns]);
  const dirty = form.formState.isDirty && stage === "editing";
  const owner = useRef({ active: true }),
    controller = useRef<AbortController | undefined>(undefined),
    printable = useRef<Employee[]>([]),
    workflow = useRef<LetterWorkflow | undefined>(undefined),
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

  const updateWorkerOverride = useCallback(
    (
      workerId: number | string,
      field: WorkerOverrideField,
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
    },
    [form],
  );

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

  const workerTableRows = useMemo<WorkerTableRow[]>(
    () =>
      visibleTableWorkers.map((e) => ({
        employee: e,
        overrides: overridesMap[String(e.id)] ?? {},
        defaultCompany: defaultCompanyCode(organization.name),
        onOverride: updateWorkerOverride,
        onRemove: (workerId: number) =>
          form.setValue(
            "worker_ids",
            v.worker_ids.filter((id) => id !== workerId),
            { shouldDirty: true, shouldValidate: true },
          ),
      })),
    [
      visibleTableWorkers,
      overridesMap,
      organization.name,
      updateWorkerOverride,
      form,
      v.worker_ids,
    ],
  );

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
            {availableLetterTypes.length === 0 && (
              <InlineAlert tone="warning" title="Employee & Project modules required">
                Enable <strong>Employees</strong> (for HR letters) or{" "}
                <strong>Employees + Projects</strong> (for Undertaking letters) in{" "}
                Settings → Apps &amp; Features to generate letters.
              </InlineAlert>
            )}
            <RHFSelect
              control={form.control}
              name="type"
              label="Letter type"
              disabled={availableLetterTypes.length === 0}
              options={(availableLetterTypes.length > 0
                ? availableLetterTypes
                : [v.type]
              ).map((value) => ({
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
              <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-expanded={undertakingControlsOpen}
                  onClick={() => setUndertakingControlsOpen((prev) => !prev)}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Fields &amp; table columns</span>
                </Button>
                {(v.undertaking_visible_fields || v.undertaking_columns) && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      form.setValue("undertaking_visible_fields", undefined, {
                        shouldDirty: true,
                      });
                      form.setValue("undertaking_columns", undefined, {
                        shouldDirty: true,
                      });
                    }}
                  >
                    Reset defaults
                  </Button>
                )}
              </div>
              {undertakingControlsOpen && (
                <div
                  className="border border-border bg-surface-subtle/50 p-3 space-y-4"
                  role="region"
                  aria-label="Undertaking field and table column controls"
                >
                  <div className="space-y-2">
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      Include fields in letter &amp; PDF
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-2">
                      {UNDERTAKING_OPTIONAL_FIELDS.map((field) => (
                        <Checkbox
                          key={field.key}
                          label={field.label}
                          checked={showUndertakingField(field.key)}
                          onCheckedChange={(checked) =>
                            form.setValue(
                              "undertaking_visible_fields",
                              {
                                ...(form.getValues("undertaking_visible_fields") ?? {}),
                                [field.key]: checked,
                              },
                              { shouldDirty: true },
                            )
                          }
                        />
                      ))}
                    </div>
                  </div>
                  <div className="space-y-2 border-t border-border pt-3">
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      Worker table columns (order, heading &amp; visibility)
                    </p>
                    <div className="space-y-1.5">
                      {activeUndertakingColumns.map((col, idx) => {
                        const visibleCount = activeUndertakingColumns.filter(
                          (c) => c.visible !== false,
                        ).length;
                        const updateColumns = (next: UndertakingColumnConfig[]) =>
                          form.setValue("undertaking_columns", next, {
                            shouldDirty: true,
                          });
                        return (
                          <div
                            key={col.key}
                            className="flex flex-wrap items-center gap-2 border border-border/70 bg-surface p-2"
                          >
                            <Checkbox
                              label={col.key.replace(/_/g, " ")}
                              checked={col.visible !== false}
                              disabled={col.visible !== false && visibleCount <= 1}
                              onCheckedChange={(checked) =>
                                updateColumns(
                                  activeUndertakingColumns.map((c, j) =>
                                    j === idx ? { ...c, visible: checked } : c,
                                  ),
                                )
                              }
                            />
                            <Input
                              value={col.label}
                              aria-label={`${col.key} column heading`}
                              onChange={(e) =>
                                updateColumns(
                                  activeUndertakingColumns.map((c, j) =>
                                    j === idx
                                      ? { ...c, label: e.target.value }
                                      : c,
                                  ),
                                )
                              }
                              className="flex-1 min-w-32 text-xs"
                            />
                            <div className="flex items-center gap-1">
                              <IconButton
                                label={`Move ${col.label} column up`}
                                size="sm"
                                disabled={idx === 0}
                                onClick={() => {
                                  const next = [...activeUndertakingColumns];
                                  const [moved] = next.splice(idx, 1);
                                  next.splice(idx - 1, 0, moved!);
                                  updateColumns(next);
                                }}
                              >
                                <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                              </IconButton>
                              <IconButton
                                label={`Move ${col.label} column down`}
                                size="sm"
                                disabled={idx === activeUndertakingColumns.length - 1}
                                onClick={() => {
                                  const next = [...activeUndertakingColumns];
                                  const [moved] = next.splice(idx, 1);
                                  next.splice(idx + 1, 0, moved!);
                                  updateColumns(next);
                                }}
                              >
                                <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                              </IconButton>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
              <RHFField
                control={form.control}
                name="client_name"
                label="Contractor / Client name"
                required
              />
              {showUndertakingField("client_short_name") && (
                <RHFField
                  control={form.control}
                  name="client_short_name"
                  label="Client short name (e.g. AGEPC)"
                />
              )}
              {showUndertakingField("client_address") && (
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
              )}
              {showUndertakingField("project") && (
                <RHFField
                  control={form.control}
                  name="project"
                  label="Project name"
                />
              )}
              {showUndertakingField("project_site") && (
                <RHFField
                  control={form.control}
                  name="project_site"
                  label="Project site location (e.g. AZIZI DCP DUBAI SOUTH)"
                />
              )}
              {showUndertakingField("po_box") && (
                <RHFField
                  control={form.control}
                  name="po_box"
                  label="P.O. Box No"
                />
              )}
              {showUndertakingField("attn") && (
                <RHFField control={form.control} name="attn" label="Attention" />
              )}
              {showUndertakingField("details") && (
                <RHFTextarea
                  control={form.control}
                  name="details"
                  label="Scope / additional notes (optional)"
                  inputProps={{ rows: 2 }}
                />
              )}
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

                  <DataTable<WorkerTableRow>
                    mode="client"
                    variant="embedded"
                    label="Worker details"
                    data={workerTableRows}
                    getRowId={(row) => String(row.employee.id)}
                    pageSize={100}
                    stickyHeader
                    maxBodyHeight={400}
                    mobileCards={false}
                    isFiltered={Boolean(tableSearch.trim())}
                    onResetFilters={() => setTableSearch("")}
                    columns={workerTableColumns}
                  />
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
            {(v.type !== "undertaking" || showUndertakingField("hr_name")) && (
              <RHFField
                control={form.control}
                name="hr_name"
                label="HR / signatory name"
              />
            )}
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
