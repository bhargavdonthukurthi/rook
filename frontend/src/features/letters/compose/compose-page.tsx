import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, MessageCircle, Share2 } from "lucide-react";
import {
  Badge,
  Button,
  ButtonGroup,
  ConfirmDialog,
  FormDialog,
  FormField,
  Input,
  Textarea,
  RichTextEditor,
  ErrorState,
  InlineAlert,
  SkeletonCard,
  buttonVariants,
  useOptionalToast,
} from "../../../design-system";
import { FormPage, ListPage } from "../../../layouts";
import { useAuth } from "../../../auth/provider";
import { useWorkspace } from "../../../app/workspace-context";
import { can, canManage } from "../../../auth/permissions";
import { queryKey } from "../../../auth/session";
import { safeMessage } from "../../../api/errors";
import { useResourceAction } from "../../../api/resource-hooks";
import { useClientSearch } from "../../../api/record-search";
import type { Client } from "../../../api/resource-schemas";
import {
  TEMPLATES_RESOURCE,
  documentTemplatesApi,
  useDocumentTemplates,
} from "../../../api/document-templates";
import {
  lettersApi,
  letterDraftsApi,
  useLetter,
  useLetters,
  useUpdateLetter,
  type LetterRow,
  type LetterDraft,
} from "../../../api/letters";
import { useEmployees } from "../../employees/public";
import type { Employee } from "../../employees/public";
import { documentId } from "../model";
import { downloadBlob, sharePdf, type ShareOutcome } from "../../customer-accounts/public";
import { whatsappLink } from "../../customer-accounts/public";
import { DocumentPageLayout, headerLeftOutOnCanvas } from "../../documents/public";
import { addTemplate, createTemplate, introspectTemplateInputs, knownVariablesForTemplate, variablesForSchemaKind, templateBody, templateLayoutSchemaValidator } from "../../documents/public";
import type { TemplateLibrary } from "../../documents/public";
import { useMediaQuery } from "../../documents/public";
import {
  BLANK_STARTER_KEY,
  buildPayload,
  composeExtraContext,
  composeRuntimeData,
  defaultTemplateKey,
  effectiveSchema,
  emptyForm,
  formFromSaved,
  formSnapshot,
  letterDraft,
  resolveTemplate,
  savedTemplate,
  templateChoices,
  templateKeyFromToken,
  toLetterValues,
  unfilledFields,
  withTemplate,
  wordingEdited,
  type ComposeForm,
  type RecipientKind,
} from "./compose-model";
import { ComposeFormPane } from "./compose-form";
import { bodyBlockOf, salutationBlockOf } from "./apply-overrides";
import { renderLetterPdf, useLetterPreview } from "./use-letter-preview";
import "./compose.css";

const PHONE_QUERY = "(max-width: 768px)";
export const TEMPLATE_DELETED_NOTICE =
  "The template used was deleted; your saved text is shown with the default layout";

type Frozen = {
  template: string | null;
  employeeId: string | null;
  clientId: string | null;
  letter: string | null;
  draft: string | null;
};

/** The query values that decide what the composer starts from. */
const startOf = (params: URLSearchParams) =>
  JSON.stringify([
    params.get("template"),
    params.get("employeeId"),
    params.get("clientId"),
    params.get("letter"),
    params.get("draft"),
  ]);

/** `/org/:id/letters/compose`: write one letter on a template, preview the real PDF, download, share or save it. */
export default function ComposePage() {
  const { context } = useWorkspace();
  const [params] = useSearchParams();
  const location = useLocation();
  // A new `template`, `employeeId`, `clientId` or `letter` in the address starts the composer again (the unsaved-changes
  // guard has already asked before any edits were left behind). The address the composer writes itself after a save
  // (`letter=<id>`, marked in the location state) does not: it keeps the work on screen.
  const start = startOf(params);
  const [seen, setSeen] = useState({ start, restarts: 0 });
  if (seen.start !== start) {
    const own =
      (location.state as { composeSaved?: string } | null)?.composeSaved ===
      params.get("letter");
    setSeen({ start, restarts: seen.restarts + (own ? 0 : 1) });
  }
  return (
    <ComposeOwner
      key={`${context.sessionKey}:${context.generation}:${context.orgId}:${seen.restarts}`}
    />
  );
}

function ComposeOwner() {
  const { context, modules } = useWorkspace();
  const cache = useQueryClient();
  const [params] = useSearchParams();
  // The query string seeds the first draw only; saving rewrites `letter` without restarting the composer.
  const [frozen] = useState<Frozen>(() => ({
    template: params.get("template"),
    employeeId: params.get("employeeId"),
    clientId: params.get("clientId"),
    letter: params.get("letter"),
    draft: params.get("draft"),
  }));
  const letterId =
    frozen.letter && /^\d+$/.test(frozen.letter) ? Number(frozen.letter) : null;
  const badLetter = frozen.letter !== null && letterId === null;
  const draftId = frozen.draft && /^\d+$/.test(frozen.draft) ? Number(frozen.draft) : null;
  const { store } = useAuth();
  const savedDraft = useQuery({
    queryKey: queryKey(context, "letter-draft", draftId),
    queryFn: ({ signal }) => letterDraftsApi.get(store.api, context, draftId!, signal),
    enabled: draftId !== null,
    retry: false,
  });
  const templates = useDocumentTemplates();
  const letter = useLetter(letterId);
  const employeesOn = modules.includes("employees");
  const clientsOn = modules.includes("clients");
  const employees = useEmployees(employeesOn);
  const clients = useClientSearch(clientsOn, Number(frozen.clientId) || undefined);
  const last = useLetters({ limit: 1 }, letterId === null && !badLetter);
  const header = {
    title: "New document",
    description:
      "Write a letter on a template, check the PDF as you type, then download, share or save it.",
  };
  const retryTemplates = () =>
    void cache.invalidateQueries({
      queryKey: queryKey(context, TEMPLATES_RESOURCE),
    });
  if (badLetter || (frozen.draft !== null && draftId === null))
    return (
      <ListPage {...header}>
        <ErrorState
          title="This letter link is not valid"
          description="Open a saved letter from the Letters page."
        />
      </ListPage>
    );
  if (templates.loadError)
    return (
      <ListPage {...header}>
        <ErrorState
          title="The templates could not be loaded"
          description="Your letter templates are needed to compose a letter."
          details={safeMessage(templates.loadError)}
          onRetry={retryTemplates}
        />
      </ListPage>
    );
  if (letterId !== null && letter.isError)
    return (
      <ListPage {...header}>
        <ErrorState
          title="This letter could not be opened"
          description="It may have been deleted, or the connection failed."
          details={safeMessage(letter.error)}
          onRetry={() => void letter.refetch()}
          action={
            <Link
              to={`/org/${context.orgId}/letters?tab=history`}
              className={buttonVariants({ variant: "secondary" })}
            >
              Back to saved letters
            </Link>
          }
        />
      </ListPage>
    );
  if (draftId !== null && savedDraft.isError)
    return <ListPage {...header}><ErrorState title="This draft could not be opened" details={safeMessage(savedDraft.error)} onRetry={() => void savedDraft.refetch()} /></ListPage>;
  const needsEmployees =
    employeesOn && (letterId !== null || draftId !== null || frozen.employeeId !== null);
  const needsClients =
    clientsOn && (letterId !== null || frozen.clientId !== null);
  const loading =
    templates.loading ||
    (letterId !== null && letter.isPending) ||
    (draftId !== null && savedDraft.isPending) ||
    (letterId === null && last.isPending) ||
    (needsEmployees && employees.isPending) ||
    (needsClients && clients.isPending);
  if (loading)
    return (
      <ListPage {...header}>
        <SkeletonCard label="Loading the letter composer" lines={8} />
      </ListPage>
    );
  return (
    <Composer
      library={templates.library}
      versions={templates.versions}
      row={letterId !== null ? (letter.data ?? null) : null}
      savedDraft={savedDraft.data ?? null}
      employees={employees}
      initialClients={clients}
      lastLetter={last.data?.[0] ?? null}
      frozen={frozen}
      employeesEnabled={employeesOn}
      clientsEnabled={clientsOn}
    />
  );
}

function applyEmployee(form: ComposeForm, e: Employee): ComposeForm {
  return {
    ...form,
    recipientKind: "employee",
    employeeId: String(e.id),
    clientId: "",
    recipientName: e.name,
    designation: e.role ?? "",
    department: e.department ?? "",
    documentId: documentId(e),
    joiningDate: e.joining_date ?? "",
    recipientAddress: "",
  };
}

function applyClient(form: ComposeForm, c: Client): ComposeForm {
  return {
    ...form,
    recipientKind: "customer",
    clientId: String(c.id),
    employeeId: "",
    recipientName: c.name,
    recipientAddress: c.address ?? "",
    designation: "",
    department: "",
    documentId: "",
    joiningDate: "",
  };
}

const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");

function Composer({
  library,
  versions,
  row,
  savedDraft,
  employees,
  initialClients,
  lastLetter,
  frozen,
  employeesEnabled,
  clientsEnabled,
}: {
  library: TemplateLibrary;
  versions: ReadonlyMap<string, number>;
  row: LetterRow | null;
  savedDraft: LetterDraft | null;
  employees: ReturnType<typeof useEmployees>;
  initialClients: ReturnType<typeof useClientSearch>;
  lastLetter: LetterRow | null;
  frozen: Frozen;
  employeesEnabled: boolean;
  clientsEnabled: boolean;
}) {
  const { store } = useAuth();
  const { context, organization, modules, role } = useWorkspace();
  const cache = useQueryClient();
  const [params, setSearchParams] = useSearchParams();
  const narrow = useMediaQuery(PHONE_QUERY);
  const [pane, setPane] = useState<"compose" | "layout" | "preview">("compose");
  const [editTarget, setEditTarget] = useState<string | null>(null);
  const [pageBlockId, setPageBlockId] = useState<string | null>(null);

  const [init] = useState(() => {
    if (row) {
      const saved = savedTemplate(row, library, versions);
      let form = formFromSaved(row, saved.template, saved.key, organization);
      if (form.recipientKind === "employee" && form.employeeId) {
        const e = employees.data?.find((x) => String(x.id) === form.employeeId);
        if (e) form = { ...form, documentId: documentId(e) };
      }
      return { form, deleted: saved.deleted, savedTemplate: saved.template };
    }
    const savedForm = savedDraft?.document_json.form;
    const draftForm = savedForm && typeof savedForm === "object" && !Array.isArray(savedForm) ? savedForm as Partial<ComposeForm> : null;
    const key =
      (typeof draftForm?.templateKey === "string" ? draftForm.templateKey : null) ??
      templateKeyFromToken(frozen.template, library) ??
      defaultTemplateKey(library);
    let template =
      resolveTemplate(key, library, versions) ??
      resolveTemplate(BLANK_STARTER_KEY, library, versions)!;
    const savedSchema = templateLayoutSchemaValidator.safeParse(savedDraft?.document_json.template_schema);
    if (draftForm && savedSchema.success) {
      const meta = savedDraft?.document_json.template_meta;
      const savedMeta = meta && typeof meta === "object" && !Array.isArray(meta) ? meta as Record<string, unknown> : {};
      template = {
        ...template,
        key,
        id: typeof savedMeta.id === "string" ? savedMeta.id : template.id,
        name: typeof savedMeta.name === "string" ? savedMeta.name : template.name,
        own: typeof savedMeta.own === "boolean" ? savedMeta.own : template.own,
        type: typeof savedMeta.type === "string" || savedMeta.type === null ? savedMeta.type : template.type,
        version: typeof savedMeta.version === "number" || savedMeta.version === null ? savedMeta.version : template.version,
        pdfLayout: typeof savedMeta.pdfLayout === "string" || savedMeta.pdfLayout === null ? savedMeta.pdfLayout : template.pdfLayout,
        schema: savedSchema.data,
      };
    }
    let form = emptyForm(template.key, template, organization);
    if (draftForm) form = { ...form, ...draftForm, documentId: "" };
    if (draftForm && form.recipientKind === "employee" && form.employeeId) {
      const employee = employees.data?.find((entry) => String(entry.id) === form.employeeId);
      if (employee) form = { ...form, documentId: documentId(employee) };
    }
    if (!draftForm) form = {
      ...form,
      signatoryName: lastLetter?.signatory_name ?? "",
      signatoryTitle: lastLetter?.signatory_title ?? "",
    };
    const e = frozen.employeeId
      ? employees.data?.find((x) => String(x.id) === frozen.employeeId)
      : undefined;
    const c = frozen.clientId
      ? initialClients.data?.find((x) => String(x.id) === frozen.clientId)
      : undefined;
    if (e) form = applyEmployee(form, e);
    else if (c) form = applyClient(form, c);
    return { form, deleted: false, savedTemplate: draftForm && savedSchema.success ? template : null };
  });
  const [form, setForm] = useState<ComposeForm>(init.form);
  const [savedDesign, setSavedDesign] = useState(init.savedTemplate);
  const clients = useClientSearch(clientsEnabled, Number(form.clientId) || undefined);
  const [baseline, setBaseline] = useState(() => formSnapshot(init.form));
  const [savedId, setSavedId] = useState<number | null>(row?.id ?? null);
  const initialDraftState = savedDraft
    ? { id: savedDraft.id, revision: savedDraft.revision }
    : null;
  const [draftState, setDraftState] = useState<{ id: number; revision: number } | null>(initialDraftState);
  const draftStateRef = useRef<{ id: number; revision: number } | null>(initialDraftState);
  const draftSavePromiseRef = useRef<Promise<{ ok: boolean; error?: unknown }> | null>(null);
  const draftEpochRef = useRef(0);
  const finalizingRef = useRef(false);
  const commitDraftState = (next: { id: number; revision: number } | null) => {
    draftStateRef.current = next;
    setDraftState(next);
  };
  const [autoSaving, setAutoSaving] = useState(false);
  const [draftError, setDraftError] = useState("");
  const mounted = useRef(true);
  const draftCreateKey = useRef(crypto.randomUUID());
  const saveAttempt = useRef<{ snapshot: string; key: string; pdf?: Blob } | null>(null);
  const [savedRow, setSavedRow] = useState<LetterRow | null>(row);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [busy, setBusy] = useState<"download" | "share" | "save" | null>(null);
  const toast = useOptionalToast();
  const reasonId = useId();
  const [actionError, setActionError] = useState("");
  const [shared, setShared] = useState<ShareOutcome | null>(null);
  const [templateDialog, setTemplateDialog] = useState(false);
  const [updateTemplateDialog, setUpdateTemplateDialog] = useState(false);
  const [templateName, setTemplateName] = useState("");
  const templateSaver = useResourceAction();
  const create = useResourceAction();
  const saveDraftAction = useResourceAction();
  const update = useUpdateLetter();

  const patch = (change: Partial<ComposeForm>) =>
    setForm((current) => ({ ...current, ...change }));

  const template = useMemo(
    () =>
      (savedDesign?.key === form.templateKey ? savedDesign : null) ??
      resolveTemplate(form.templateKey, library, versions) ??
      resolveTemplate(BLANK_STARTER_KEY, library, versions)!,
    [form.templateKey, library, versions, savedDesign],
  );
  const schema = useMemo(() => effectiveSchema(template, form), [template, form]);
  useEffect(() => {
    if (pane !== "compose" || !editTarget) return;
    const frame = window.requestAnimationFrame(() => {
      const element = document.getElementById(editTarget);
      element?.scrollIntoView({ behavior: "smooth", block: "center" });
      element?.querySelector<HTMLElement>("input, textarea, select, [contenteditable=true], button, a")?.focus({ preventScroll: true });
      setEditTarget(null);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [pane, editTarget]);
  useEffect(() => {
    if (pane !== "layout" || !pageBlockId) return;
    const frame = window.requestAnimationFrame(() => {
      document.getElementById("compose-selected-section")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [pane, pageBlockId]);
  const introspection = useMemo(
    () => introspectTemplateInputs(schema),
    [schema],
  );
  const pageBlock = pageBlockId ? schema.rows.flatMap((row) => row.columns).find((column) => column.block.id === pageBlockId)?.block : undefined;
  const pageVariables = useMemo(() => [
    ...variablesForSchemaKind(schema.kind, { modules, organization, role }),
    ...introspection.customFields.map((field) => ({ key: `custom.${field.key}`, label: field.label, group: "Custom fields" as const })),
  ], [schema.kind, modules, organization, role, introspection.customFields]);
  const pageKnownVariables = useMemo(() => knownVariablesForTemplate(schema), [schema]);
  const values = useMemo(
    () => toLetterValues(form, organization),
    [form, organization],
  );
  const extraContext = useMemo(
    () => composeExtraContext(form, organization),
    [form, organization],
  );
  const runtimeData = useMemo(
    () => composeRuntimeData(form, employees.data ?? [], organization.name),
    [form, employees.data, organization.name],
  );
  const draft = useMemo(
    () => letterDraft(organization, form, template, schema),
    [organization, form, template, schema],
  );
  const unfilled = useMemo(
    () => unfilledFields(schema, values, form.customValues),
    [schema, values, form.customValues],
  );
  const preview = useLetterPreview(
    { org: organization, draft, extraContext, runtimeData },
    pane === "preview",
  );
  const choices = useMemo(
    () => templateChoices(library, { modules, organization, role }),
    [library, modules, organization, role],
  );
  const dirty = formSnapshot(form) !== baseline;
  const manage = canManage(role);
  const savedComposer = savedRow?.meta_json?.composer;
  const finalized = !!savedComposer && typeof savedComposer === "object" && "template_snapshot" in savedComposer;
  const canUpdate = manage && !finalized;
  const canSave = can(role, "saveLetters");
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (!canSave || savedId !== null || !dirty || autoSaving || busy || finalizingRef.current || saveDraftAction.pending || draftError) return;
    const timer = window.setTimeout(() => {
      if (!mounted.current || finalizingRef.current || draftSavePromiseRef.current) return;
      const epoch = draftEpochRef.current;
      const currentDraft = draftStateRef.current;
      const { documentId: _documentId, ...safeForm } = form;
      void _documentId;
      const snapshot = formSnapshot(form);
      setAutoSaving(true);
      const { schema: templateSchema, ...templateMeta } = template;
      const document = { form: safeForm, template_schema: templateSchema, template_meta: templateMeta };
      const request = currentDraft
        ? letterDraftsApi.update(store.api, context, currentDraft.id, currentDraft.revision, form.subject, document)
        : letterDraftsApi.create(store.api, context, form.subject, document, draftCreateKey.current);
      const tracked = request.then((result) => {
        if (mounted.current && store.isCurrent(context) && epoch === draftEpochRef.current) {
          commitDraftState(result);
          setBaseline(snapshot);
          void cache.invalidateQueries({ queryKey: queryKey(context, "letter-drafts") });
        }
        return { ok: true as const };
      }).catch((error: unknown) => {
        if (mounted.current && store.isCurrent(context) && epoch === draftEpochRef.current) {
          setDraftError(`Draft could not be saved. ${safeMessage(error)}`);
        }
        return { ok: false as const, error };
      }).finally(() => {
        if (draftSavePromiseRef.current === tracked) {
          draftSavePromiseRef.current = null;
        }
        if (mounted.current && store.isCurrent(context)) setAutoSaving(false);
      });
      draftSavePromiseRef.current = tracked;
      void tracked;
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [canSave, savedId, dirty, autoSaving, busy, saveDraftAction.pending, draftError, form, template, draftState, store, context, cache]);
  const letterheadNote = headerLeftOutOnCanvas(
    schema.pageConfig,
    organization,
    draft.pdfLayout,
  );

  // Saving rewrites the address to the saved letter, after the guard has seen the clean state.
  useEffect(() => {
    if (savedId !== null && params.get("letter") !== String(savedId))
      setSearchParams(
        { letter: String(savedId) },
        { replace: true, state: { composeSaved: String(savedId) } },
      );
  }, [savedId, params, setSearchParams]);

  const pickTemplate = (key: string) => {
    if (key === form.templateKey) return;
    const next = resolveTemplate(key, library, versions);
    if (!next) return;
    if (wordingEdited(form, template)) setPendingKey(key);
    else {
      setSavedDesign(null);
      setForm(withTemplate(form, key, next));
    }
  };
  const pickKind = (kind: RecipientKind) =>
    setForm((current) =>
      current.recipientKind === kind
        ? current
        : {
            ...current,
            recipientKind: kind,
            employeeId: "",
            clientId: "",
            recipientName: "",
            recipientAddress: "",
            designation: "",
            department: "",
            documentId: "",
            joiningDate: "",
          },
    );
  const pickEmployee = (id: string | null) => {
    const e = id ? employees.data?.find((x) => String(x.id) === id) : undefined;
    setForm((current) =>
      e
        ? applyEmployee(current, e)
        : {
            ...current,
            employeeId: "",
            recipientName: "",
            designation: "",
            department: "",
            documentId: "",
            joiningDate: "",
          },
    );
  };
  const pickClient = (id: string | null) => {
    const c = id ? clients.data?.find((x) => String(x.id) === id) : undefined;
    setForm((current) =>
      c
        ? applyClient(current, c)
        : { ...current, clientId: "", recipientName: "", recipientAddress: "" },
    );
  };

  const filename = `${slug(form.subject) || template.type || "letter"}${
    form.recipientName ? `_${slug(form.recipientName)}` : ""
  }.pdf`;
  const draw = () =>
    renderLetterPdf(
      { org: organization, draft, extraContext, runtimeData },
      context,
      (c) => store.isCurrent(c),
    );

  async function download() {
    setBusy("download");
    setActionError("");
    try {
      downloadBlob(await draw(), filename);
      toast?.notify({ tone: "success", title: "PDF downloaded" });
    } catch (error) {
      setActionError(`The PDF could not be made. ${safeMessage(error)}`);
    } finally {
      setBusy(null);
    }
  }
  async function share() {
    setBusy("share");
    setActionError("");
    setShared(null);
    try {
      setShared(
        await sharePdf({
          blob: await draw(),
          filename,
          title: form.subject || template.name,
          text: `${form.subject || template.name} from ${organization.name}`,
          download: downloadBlob,
        }),
      );
    } catch (error) {
      setActionError(`The PDF could not be shared. ${safeMessage(error)}`);
    } finally {
      setBusy(null);
    }
  }
  async function save(mode: "new" | "update") {
    if (!canSave || busy || finalizingRef.current) return;
    setActionError("");
    const missing = introspection.customFields.filter((field) => field.required && !(form.customValues[field.key] ?? "").trim());
    if (missing.length) return setActionError(`Fill in the required details before saving: ${missing.map((field) => field.label).join(", ")}.`);
    if (form.recipientKind === "employee" && !form.employeeId)
      return setActionError("Choose an employee before saving.");
    if (form.recipientKind === "customer" && !form.clientId)
      return setActionError("Choose a customer before saving.");
    const built = buildPayload(form, template, organization);
    if (!built.ok) return setActionError(built.message);
    finalizingRef.current = true;
    setBusy("save");
    try {
      if (mode === "new" && draftSavePromiseRef.current) {
        const pendingDraftSave = await draftSavePromiseRef.current;
        if (!pendingDraftSave.ok) {
          setActionError(
            `Your latest draft changes could not be confirmed saved. Save the draft or reload before saving to records. ${safeMessage(pendingDraftSave.error)}`,
          );
          return;
        }
      }
      if (!mounted.current || !store.isCurrent(context)) return;
      draftEpochRef.current += 1;
      const draftBinding =
        mode === "new" ? (draftStateRef.current ?? undefined) : undefined;
      const snapshot = formSnapshot(form);
      const renderedSnapshot = JSON.stringify({
        form,
        schema,
        extraContext,
        runtimeData,
        organization,
        draftBinding,
      });
      if (!saveAttempt.current || saveAttempt.current.snapshot !== renderedSnapshot)
        saveAttempt.current = { snapshot: renderedSnapshot, key: crypto.randomUUID() };
      const pdf = saveAttempt.current.pdf ?? await draw();
      saveAttempt.current.pdf = pdf;
      let saved: LetterRow | null = null;
      if (mode === "update" && savedId !== null) {
        saved = await update.run(savedId, built.payload, pdf, filename);
        if (!saved)
          setActionError(
            `The letter could not be saved. Your work is still here. ${safeMessage(update.lastError.current)}`,
          );
      } else {
        let createError: unknown = null;
        const ok = await create.run(
          async () => {
            try {
              saved = await lettersApi.archive(
                store.api,
                context,
                built.payload,
                pdf,
                filename,
                saveAttempt.current!.key,
                draftBinding,
              );
            } catch (error) {
              createError = error;
              throw error;
            }
          },
          draftBinding
            ? ["letters", "attachments", "letter-drafts"]
            : ["letters", "attachments"],
          "Letter saved to records.",
        );
        if (!ok) {
          const detail = createError ? safeMessage(createError) : "";
          setActionError(
            detail
              ? `The letter could not be saved. Your work is still here. ${detail}`
              : "The letter could not be saved. Your work is still here; try again.",
          );
        }
      }
      if (saved) {
        saveAttempt.current = null;
        if (mode === "new") {
          commitDraftState(null);
          setDraftError("");
        }
        setBaseline(snapshot);
        setSavedId(saved.id);
        setSavedRow(saved);
      }
    } catch (error) {
      setActionError(
        `The letter could not be saved. Your work is still here. ${safeMessage(error)}`,
      );
    } finally {
      finalizingRef.current = false;
      setBusy(null);
    }
  }

  const writtenOn = savedRow?.template_name
    ? `Saved on the template "${savedRow.template_name}"${
        savedRow.template_version ? `, version ${savedRow.template_version}` : ""
      }.`
    : "";
  const reason = !canSave
    ? "Your role can download and share this letter but cannot save it to the records."
    : savedId !== null && !canUpdate && !finalized
      ? "Only an owner or admin can update a saved letter; you can save this as a new letter."
      : "";
  const saveLabel =
    savedId !== null && canUpdate
      ? "Update saved letter"
      : savedId !== null
        ? "Save as new"
        : "Save to records";

  const reusableTemplateSchema = () => {
    const reusable = structuredClone(schema);
    for (const row of reusable.rows) {
      for (const column of row.columns) {
        if (column.block.type === "custom_table" && column.block.fillMode === "per_document") column.block.rows = [];
      }
    }
    return reusable;
  };

  const secondaryActions = (
    <>
      {canSave && savedId === null && <Button type="button" variant="secondary" disabled={autoSaving || busy !== null} pending={saveDraftAction.pending} onClick={() => {
        if (finalizingRef.current || busy !== null || draftSavePromiseRef.current) return;
        setDraftError("");
        const epoch = draftEpochRef.current;
        const currentDraft = draftStateRef.current;
        const { documentId: _documentId, ...safeForm } = form;
        void _documentId;
        const { schema: templateSchema, ...templateMeta } = template;
        const document = { form: safeForm, template_schema: templateSchema, template_meta: templateMeta };
        const snapshot = formSnapshot(form);
        let result: { id: number; revision: number } | null = null;
        let draftSaveError: unknown = null;
        const tracked = saveDraftAction.run(async () => {
          try {
            result = currentDraft
              ? await letterDraftsApi.update(store.api, context, currentDraft.id, currentDraft.revision, form.subject, document)
              : await letterDraftsApi.create(store.api, context, form.subject, document, draftCreateKey.current);
          } catch (error) {
            draftSaveError = error;
            throw error;
          }
        }, ["letter-drafts"], "Draft saved.").then((ok) => {
          if (ok && result && mounted.current && store.isCurrent(context) && epoch === draftEpochRef.current) {
            commitDraftState(result);
            setBaseline(snapshot);
            return { ok: true as const };
          }
          return ok ? { ok: true as const } : { ok: false as const, error: draftSaveError };
        }).finally(() => {
          if (draftSavePromiseRef.current === tracked) {
            draftSavePromiseRef.current = null;
          }
        });
        draftSavePromiseRef.current = tracked;
        void tracked;
      }}>Save draft</Button>}
      <Button
        type="button"
        variant="secondary"
        pending={busy === "download"}
        disabled={busy !== null}
        onClick={() => void download()}
      >
        <Download aria-hidden="true" />
        Download PDF
      </Button>
      <Button
        type="button"
        variant="secondary"
        pending={busy === "share"}
        disabled={busy !== null}
        onClick={() => void share()}
      >
        <Share2 aria-hidden="true" />
        Share
      </Button>
      {can(role, "editTemplates") && (
        <Button type="button" variant="secondary" onClick={() => setTemplateDialog(true)}>
          Save as template
        </Button>
      )}
      {can(role, "editTemplates") && template.own && template.version !== null && (
        <Button type="button" variant="secondary" onClick={() => setUpdateTemplateDialog(true)}>
          Update template
        </Button>
      )}
      {savedId !== null && canUpdate && (
        <Button
          type="button"
          variant="secondary"
          disabled={!canSave || busy !== null}
          onClick={() => void save("new")}
        >
          Save as new
        </Button>
      )}
    </>
  );

  const saveActions = (
    <>
      <span role="status" className="compose-status">
        {autoSaving ? "Saving draft…" : dirty ? "Unsaved changes" : savedId !== null ? "Saved" : draftState ? "Draft saved" : "Not saved yet"}
      </span>
      {narrow ? (
        <details className="compose-more">
          <summary>More actions</summary>
          <div className="compose-more-menu">{secondaryActions}</div>
        </details>
      ) : secondaryActions}
      <Button
        type="submit"
        pending={busy === "save"}
        disabled={!canSave || autoSaving || (busy !== null && busy !== "save")}
        aria-describedby={reason ? reasonId : undefined}
      >
        {saveLabel}
      </Button>
      {reason && (
        <p id={reasonId} className="compose-reason">
          {reason}
        </p>
      )}
    </>
  );

  const previewPane = (
    <section className="compose-preview" aria-label="Preview">
      <div className="compose-preview-bar">
        <span role="status">
          {preview.rendering && preview.url ? "Updating..." : ""}
        </span>
        {preview.pages !== null && (
          <Badge tone="neutral">
            {preview.pages === 1 ? "1 page" : `${preview.pages} pages`}
          </Badge>
        )}
        {letterheadNote && (
          <Badge tone="neutral">Not printed: your letterhead provides these</Badge>
        )}
      </div>
      {preview.error && (
        <InlineAlert
          tone="error"
          title="The preview could not be drawn"
          action={
            <Button type="button" variant="secondary" size="sm" onClick={preview.retry}>
              Try again
            </Button>
          }
        >
          {preview.error}
        </InlineAlert>
      )}
      {preview.url ? (
        <object
          data={preview.url}
          type="application/pdf"
          aria-label="Letter preview"
          className="compose-frame"
          data-updating={preview.rendering ? "true" : undefined}
        >
          <iframe
            title="Letter preview"
            src={preview.url}
            className="compose-frame"
            data-updating={preview.rendering ? "true" : undefined}
          />
        </object>
      ) : (
        !preview.error && <SkeletonCard label="Preparing the preview" lines={6} />
      )}
    </section>
  );

  return (
    <FormPage
      title={savedId === null ? "New document" : "Edit document"}
      description="Write your document, preview the PDF, and save it or create a reusable template."
      wide
      noValidate
      unsaved={dirty}
      onSubmit={(event) => {
        event.preventDefault();
        void save(savedId !== null && canUpdate ? "update" : "new");
      }}
      saveActions={saveActions}
    >
      {init.deleted && (
        <InlineAlert tone="warning">{TEMPLATE_DELETED_NOTICE}</InlineAlert>
      )}
      {actionError && <InlineAlert tone="error">{actionError}</InlineAlert>}
      {draftError && <InlineAlert tone="error" action={<Button type="button" variant="secondary" onClick={() => { draftCreateKey.current = crypto.randomUUID(); setDraftState(null); setDraftError(""); }}>Save as new draft</Button>}>{draftError} Use Save draft to retry, or save a new copy if this draft changed elsewhere.</InlineAlert>}
      {shared === "downloaded" && (
        <InlineAlert
          tone="info"
          title="PDF downloaded"
          action={
            <a
              href={whatsappLink("", `${form.subject || template.name} from ${organization.name}`)}
              target="_blank"
              rel="noreferrer"
              className={buttonVariants({ variant: "secondary", size: "sm" })}
            >
              <MessageCircle aria-hidden="true" />
              Open WhatsApp
            </a>
          }
        >
          This browser cannot share files directly. Attach the downloaded PDF in WhatsApp or any other app.
        </InlineAlert>
      )}
        <ButtonGroup label="Document view" className="compose-switch">
          <Button
            type="button"
            variant="secondary"
            aria-pressed={pane === "compose"}
            onClick={() => setPane("compose")}
          >
            Write
          </Button>
          <Button
            type="button"
            variant="secondary"
            aria-pressed={pane === "layout"}
            onClick={() => setPane("layout")}
          >
            Page layout
          </Button>
          <Button
            type="button"
            variant="secondary"
            aria-pressed={pane === "preview"}
            onClick={() => setPane("preview")}
          >
            Preview
          </Button>
        </ButtonGroup>
      <div className="compose-grid">
        {pane === "compose" && (
          <ComposeFormPane
            form={form}
            patch={patch}
            template={template}
            introspection={introspection}
            choices={choices}
            writtenOn={writtenOn}
            employees={employees}
            clients={clients}
            employeesEnabled={employeesEnabled}
            clientsEnabled={clientsEnabled}
            onPickTemplate={pickTemplate}
            onPickRecipientKind={pickKind}
            onPickEmployee={pickEmployee}
            onPickClient={pickClient}
            capabilityContext={{ modules, organization, role }}
            unfilled={unfilled}
            galleryHref={`/org/${context.orgId}/documents/templates?kind=letter`}
            organizationName={organization.name}
          />
        )}
        {pane === "layout" && <>
          {pageBlock && <section id="compose-selected-section" className="compose-section" aria-label="Edit selected section">
            <div className="compose-inline-table-heading"><h2>Edit selected section</h2><Button type="button" variant="ghost" onClick={() => setPageBlockId(null)}>Done</Button></div>
            {pageBlock.type === "document_title" && <FormField label="Title"><Input value={form.subject} onChange={(event) => patch({ subject: event.target.value })} /></FormField>}
            {pageBlock.type === "text" && <FormField label="Text"><Textarea rows={3} value={form.textOverrides[pageBlock.id] ?? pageBlock.text} onChange={(event) => patch({ textOverrides: { ...form.textOverrides, [pageBlock.id]: event.target.value } })} /></FormField>}
            {pageBlock.type === "rich_text_section" && <RichTextEditor ariaLabel="Text" value={pageBlock.contentHtml} variables={pageVariables} knownVariables={pageKnownVariables} variablePickerLabel="Insert field" minHeight="8rem" onChange={(html) => {
              if (form.addedSections.some((section) => section.id === pageBlock.id)) patch({ addedSections: form.addedSections.map((section) => section.id === pageBlock.id ? { ...section, html } : section) });
              else if (pageBlock.id === salutationBlockOf(template.schema)?.id) patch({ salutationHtml: html });
              else if (pageBlock.id === (bodyBlockOf(template.schema)?.id ?? "rich_text_body")) patch({ bodyHtml: html });
              else patch({ additionalWording: { ...form.additionalWording, [pageBlock.id]: html } });
            }} />}
            {pageBlock.type === "callout_box" && <>
              <FormField label="Box heading"><Input value={pageBlock.title ?? ""} onChange={(event) => patch({ calloutOverrides: { ...form.calloutOverrides, [pageBlock.id]: { title: event.target.value, contentHtml: pageBlock.contentHtml } } })} /></FormField>
              <RichTextEditor ariaLabel="Box text" value={pageBlock.contentHtml} variables={pageVariables} knownVariables={pageKnownVariables} variablePickerLabel="Insert field" minHeight="5rem" onChange={(contentHtml) => patch({ calloutOverrides: { ...form.calloutOverrides, [pageBlock.id]: { title: pageBlock.title ?? "", contentHtml } } })} />
            </>}
          </section>}
          <DocumentPageLayout org={organization} draft={draft} schema={schema} extraContext={extraContext} runtimeData={runtimeData} onEdit={(blockId) => {
          const block = schema.rows.flatMap((row) => row.columns).find((column) => column.block.id === blockId)?.block;
          if (block && ["document_title", "text", "rich_text_section", "callout_box"].includes(block.type)) {
            setPageBlockId(blockId);
            return;
          }
          const target = block?.type === "roster_table" ? "compose-roster-title"
            : block?.type === "signature_matrix" ? "compose-letter-title"
            : block?.type === "company_header" || block?.type === "image" ? "compose-body-title"
            : `compose-block-${blockId}`;
          setEditTarget(target);
          setPane("compose");
        }} /></>}
        {pane === "preview" && previewPane}
      </div>
      <ConfirmDialog
        open={pendingKey !== null}
        title="Replace your wording?"
        description="This template brings its own subject, salutation and text. Your edits to the wording will be replaced; the recipient and details stay."
        confirmLabel="Use this template"
        destructive={false}
        onOpenChange={(open) => {
          if (!open) setPendingKey(null);
        }}
        onConfirm={() => {
          const next = pendingKey
            ? resolveTemplate(pendingKey, library, versions)
            : null;
          if (pendingKey && next) {
            setSavedDesign(null);
            setForm((current) => withTemplate(current, pendingKey, next));
          }
          setPendingKey(null);
        }}
      />
      <FormDialog
        open={templateDialog}
        onOpenChange={setTemplateDialog}
        title="Save as template"
        description="Review the wording and fixed tables before saving. Names or private details typed there will be included. Selected customers, employees and per-document table entries are cleared."
        submitLabel="Save template"
        pending={templateSaver.pending}
        onSubmit={async () => {
          const item = createTemplate(templateName, "letter", "", {
            layoutSchemaV2: reusableTemplateSchema(),
            pdfLayout: template.pdfLayout,
            category: template.type,
          });
          const result = addTemplate(library, item);
          if (!result.ok) throw new Error(result.message);
          if (!(await templateSaver.run(
            () => documentTemplatesApi.create(store.api, context, {
              id: item.id,
              kind: item.kind,
              name: item.name,
              ...templateBody(item),
              ...(item.category ? { category: item.category } : {}),
            }),
            [TEMPLATES_RESOURCE],
            "Template saved.",
          )))
            throw new Error("The template could not be saved. Try again.");
          setTemplateDialog(false);
          setTemplateName("");
        }}
      >
        <FormField label="Template name" required>
          <Input value={templateName} onChange={(event) => setTemplateName(event.target.value)} />
        </FormField>
      </FormDialog>
      <ConfirmDialog
        open={updateTemplateDialog}
        title={`Update ${template.name}?`}
        description="Future documents will use this wording and layout. Review typed names and fixed table content before saving. Selected people and per-document table rows are cleared."
        confirmLabel="Update template"
        destructive={false}
        onOpenChange={setUpdateTemplateDialog}
        onConfirm={async () => {
          if (template.version === null) throw new Error("The template version is unavailable. Reload and try again.");
          const item = createTemplate(template.name, "letter", "", { layoutSchemaV2: reusableTemplateSchema(), pdfLayout: template.pdfLayout, category: template.type });
          const ok = await templateSaver.run(
            () => documentTemplatesApi.update(store.api, context, template.id, { version: template.version!, ...templateBody(item) }),
            [TEMPLATES_RESOURCE],
            "Template updated.",
          );
          if (!ok) throw new Error("The template could not be updated. It may have changed elsewhere. Reload and try again.");
          setUpdateTemplateDialog(false);
        }}
      />
    </FormPage>
  );
}
