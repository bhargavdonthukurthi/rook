import { useEffect, useId, useMemo, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Download, MessageCircle, Share2 } from "lucide-react";
import {
  Badge,
  Button,
  ButtonGroup,
  ConfirmDialog,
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
  useDocumentTemplates,
} from "../../../api/document-templates";
import {
  lettersApi,
  useLetter,
  useLetters,
  useUpdateLetter,
  type LetterRow,
} from "../../../api/letters";
import { useEmployees } from "../../employees/public";
import type { Employee } from "../../employees/public";
import { documentId } from "../model";
import { downloadBlob, sharePdf, type ShareOutcome } from "../../customer-accounts/public";
import { whatsappLink } from "../../customer-accounts/public";
import { headerLeftOutOnCanvas } from "../../documents/public";
import { introspectTemplateInputs } from "../../documents/public";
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
  ownLetterTemplates,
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
};

/** The query values that decide what the composer starts from. */
const startOf = (params: URLSearchParams) =>
  JSON.stringify([
    params.get("template"),
    params.get("employeeId"),
    params.get("clientId"),
    params.get("letter"),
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
  }));
  const letterId =
    frozen.letter && /^\d+$/.test(frozen.letter) ? Number(frozen.letter) : null;
  const badLetter = frozen.letter !== null && letterId === null;
  const templates = useDocumentTemplates();
  const letter = useLetter(letterId);
  const employeesOn = modules.includes("employees");
  const clientsOn = modules.includes("clients");
  const employees = useEmployees(employeesOn);
  const clients = useClientSearch(clientsOn, Number(frozen.clientId) || undefined);
  const last = useLetters({ limit: 1 }, letterId === null && !badLetter);
  const header = {
    title: "Compose a letter",
    description:
      "Write a letter on a template, check the PDF as you type, then download, share or save it.",
  };
  const retryTemplates = () =>
    void cache.invalidateQueries({
      queryKey: queryKey(context, TEMPLATES_RESOURCE),
    });
  if (badLetter)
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
  const needsEmployees =
    employeesOn && (letterId !== null || frozen.employeeId !== null);
  const needsClients =
    clientsOn && (letterId !== null || frozen.clientId !== null);
  const loading =
    templates.loading ||
    (letterId !== null && letter.isPending) ||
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
  employees: ReturnType<typeof useEmployees>;
  initialClients: ReturnType<typeof useClientSearch>;
  lastLetter: LetterRow | null;
  frozen: Frozen;
  employeesEnabled: boolean;
  clientsEnabled: boolean;
}) {
  const { store } = useAuth();
  const { context, organization, modules, role } = useWorkspace();
  const [params, setSearchParams] = useSearchParams();
  const narrow = useMediaQuery(PHONE_QUERY);
  const [pane, setPane] = useState<"compose" | "preview">("compose");

  const [init] = useState(() => {
    if (row) {
      const saved = savedTemplate(row, library, versions);
      let form = formFromSaved(row, saved.template, saved.key, organization);
      if (form.recipientKind === "employee" && form.employeeId) {
        const e = employees.data?.find((x) => String(x.id) === form.employeeId);
        if (e) form = { ...form, documentId: documentId(e) };
      }
      return { form, deleted: saved.deleted };
    }
    const key =
      templateKeyFromToken(frozen.template, library) ??
      defaultTemplateKey(library);
    const template =
      resolveTemplate(key, library, versions) ??
      resolveTemplate(BLANK_STARTER_KEY, library, versions)!;
    let form = emptyForm(template.key, template, organization);
    form = {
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
    return { form, deleted: false };
  });
  const [form, setForm] = useState<ComposeForm>(init.form);
  const clients = useClientSearch(clientsEnabled, Number(form.clientId) || undefined);
  const [baseline, setBaseline] = useState(() => formSnapshot(init.form));
  const [savedId, setSavedId] = useState<number | null>(row?.id ?? null);
  const [savedRow, setSavedRow] = useState<LetterRow | null>(row);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [busy, setBusy] = useState<"download" | "share" | "save" | null>(null);
  const toast = useOptionalToast();
  const reasonId = useId();
  const [actionError, setActionError] = useState("");
  const [shared, setShared] = useState<ShareOutcome | null>(null);
  const create = useResourceAction();
  const update = useUpdateLetter();

  const patch = (change: Partial<ComposeForm>) =>
    setForm((current) => ({ ...current, ...change }));

  const template = useMemo(
    () =>
      resolveTemplate(form.templateKey, library, versions) ??
      resolveTemplate(BLANK_STARTER_KEY, library, versions)!,
    [form.templateKey, library, versions],
  );
  const schema = useMemo(() => effectiveSchema(template, form), [template, form]);
  const introspection = useMemo(
    () => introspectTemplateInputs(schema),
    [schema],
  );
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
    !narrow || pane === "preview",
  );
  const choices = useMemo(
    () => templateChoices(library, { modules, organization, role }),
    [library, modules, organization, role],
  );
  const dirty = formSnapshot(form) !== baseline;
  const manage = canManage(role);
  const canSave = can(role, "saveLetters");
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
    else setForm(withTemplate(form, key, next));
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
    if (!canSave || busy) return;
    setActionError("");
    if (form.recipientKind === "employee" && !form.employeeId)
      return setActionError("Choose an employee before saving.");
    if (form.recipientKind === "customer" && !form.clientId)
      return setActionError("Choose a customer before saving.");
    const built = buildPayload(form, template, organization);
    if (!built.ok) return setActionError(built.message);
    const snapshot = formSnapshot(form);
    setBusy("save");
    try {
      const pdf = await draw();
      let saved: LetterRow | null = null;
      if (mode === "update" && savedId !== null) {
        saved = await update.run(savedId, built.payload, pdf, filename);
        if (!saved)
          setActionError(
            `The letter could not be saved. Your work is still here. ${safeMessage(update.lastError.current)}`,
          );
      } else {
        const ok = await create.run(
          async () => {
            saved = await lettersApi.archive(
              store.api,
              context,
              built.payload,
              pdf,
              filename,
            );
          },
          ["letters", "attachments"],
          "Letter saved to records.",
        );
        if (!ok)
          setActionError(
            "The letter could not be saved. Your work is still here; try again.",
          );
      }
      if (saved) {
        setBaseline(snapshot);
        setSavedId(saved.id);
        setSavedRow(saved);
      }
    } catch (error) {
      setActionError(
        `The letter could not be saved. Your work is still here. ${safeMessage(error)}`,
      );
    } finally {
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
    : savedId !== null && !manage
      ? "Only an owner or admin can update a saved letter; you can save this as a new letter."
      : "";
  const saveLabel =
    savedId !== null && manage
      ? "Update saved letter"
      : savedId !== null
        ? "Save as new"
        : "Save to records";

  const saveActions = (
    <>
      <span role="status" className="compose-status">
        {dirty ? "Unsaved changes" : savedId !== null ? "Saved" : "Not saved yet"}
      </span>
      <Button
        variant="secondary"
        pending={busy === "download"}
        disabled={busy !== null}
        onClick={() => void download()}
      >
        <Download aria-hidden="true" />
        Download PDF
      </Button>
      <Button
        variant="secondary"
        pending={busy === "share"}
        disabled={busy !== null}
        onClick={() => void share()}
      >
        <Share2 aria-hidden="true" />
        Share
      </Button>
      {savedId !== null && manage && (
        <Button
          variant="secondary"
          disabled={!canSave || busy !== null}
          onClick={() => void save("new")}
        >
          Save as new
        </Button>
      )}
      <Button
        type="submit"
        pending={busy === "save"}
        disabled={!canSave || (busy !== null && busy !== "save")}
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
            <Button variant="secondary" size="sm" onClick={preview.retry}>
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
      title="Compose a letter"
      description="Write a letter on a template, check the PDF as you type, then download, share or save it."
      wide
      unsaved={dirty}
      onSubmit={(event) => {
        event.preventDefault();
        void save(savedId !== null && manage ? "update" : "new");
      }}
      saveActions={saveActions}
    >
      {init.deleted && (
        <InlineAlert tone="warning">{TEMPLATE_DELETED_NOTICE}</InlineAlert>
      )}
      {actionError && <InlineAlert tone="error">{actionError}</InlineAlert>}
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
      {narrow && (
        <ButtonGroup label="Letter view" className="compose-switch">
          <Button
            variant="secondary"
            aria-pressed={pane === "compose"}
            onClick={() => setPane("compose")}
          >
            Compose
          </Button>
          <Button
            variant="secondary"
            aria-pressed={pane === "preview"}
            onClick={() => setPane("preview")}
          >
            Preview
          </Button>
        </ButtonGroup>
      )}
      <div className="compose-grid">
        {(!narrow || pane === "compose") && (
          <ComposeFormPane
            form={form}
            patch={patch}
            template={template}
            introspection={introspection}
            choices={choices}
            hasOwnTemplates={ownLetterTemplates(library).length > 0}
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
          />
        )}
        {(!narrow || pane === "preview") && previewPane}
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
          if (pendingKey && next)
            setForm((current) => withTemplate(current, pendingKey, next));
          setPendingKey(null);
        }}
      />
    </FormPage>
  );
}
