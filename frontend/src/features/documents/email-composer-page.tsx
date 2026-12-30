import { useEffect, useRef, useState, type FormEvent } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Button,
  Checkbox,
  ConfirmDialog,
  EmailCopyFields,
  FormField,
  InlineAlert,
  Input,
  LoadingState,
  MoneyText,
  Select,
  Textarea,
} from "../../design-system";
import { FormPage, useBreadcrumbLabel } from "../../layouts";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import {
  communicationsApi,
  type EmailTemplate,
  type EmailTemplateInstance,
  type EmailTemplatePreview,
} from "../../api/communications";
import { documentsApi } from "../../api/documents";
import { ApiError, safeMessage } from "../../api/errors";
import { issueQuoteWithPdf } from "./issue-quote";
import { useAnyDocument, useInvalidateDocuments } from "./hooks";
import { effectiveCurrency, savedMinor, type AnyDocumentRow } from "./model";
import { canEditNonRetail, canManage } from "../../auth/permissions";
import { queryKey } from "../../auth/session";
import { isRatesOnly } from "../../domain/quote-pricing";
import { formatQuoteRevision } from "../../domain/quote-revision";
import { parseEmailCopies } from "../../domain/email-recipients";

const LOCAL_SEND_MESSAGES = new Set([
  "Sending is already in progress.",
  "Workspace changed. Open the composer again.",
  "The document changed. Reopen the email to load its current details before sending.",
]);

function supportsDocumentType(instance: EmailTemplateInstance, documentType: string): boolean {
  const compatibleTypes = Array.isArray(instance.compatible_document_types_json)
    ? instance.compatible_document_types_json
    : [];
  return compatibleTypes.length === 0 || compatibleTypes.includes(documentType);
}

export default function EmailComposerPage() {
  const { documentId } = useParams();
  const { pathname } = useLocation();
  const id = Number(documentId);
  const { store } = useAuth();
  const { context, role } = useWorkspace();
  const documentQuery = useAnyDocument(Number.isSafeInteger(id) ? id : null);
  const expectedKind = pathname.includes("/credit-notes/") ? "credit_note" : pathname.includes("/quotes/") ? "quote" : "invoice";
  useBreadcrumbLabel(documentQuery.data?.kind === expectedKind ? documentQuery.data.reference : null);

  const templatesQuery = useQuery({
    queryKey: queryKey(context, "email-composer-templates"),
    enabled: canManage(role),
    queryFn: ({ signal }) =>
      communicationsApi.listEmailTemplates(store.api, context, signal),
  });
  const instancesQuery = useQuery({
    queryKey: queryKey(context, "email-composer-template-instances"),
    enabled: canManage(role),
    queryFn: () =>
      communicationsApi.listEmailTemplateInstances(store.api, context),
  });

  const bootstrapQuery = useQuery({
    queryKey: queryKey(context, "email-composer-initial", id),
    enabled: Number.isSafeInteger(id) && id > 0 && Boolean(documentQuery.data) && canEditNonRetail(role),
    queryFn: ({ signal }) => communicationsApi.previewEmailTemplate(store.api, context, "default", { document_id: id }, signal),
    gcTime: 0,
    retry: false,
  });

  if (!Number.isSafeInteger(id) || id <= 0 || documentQuery.isError || documentQuery.isLoading || !documentQuery.data || templatesQuery.isLoading || instancesQuery.isLoading || bootstrapQuery.isLoading) {
    return (
      <FormPage className="email-composer-page" title="Compose email" saveActions={null} onSubmit={(event) => event.preventDefault()}>
        {documentQuery.isLoading || templatesQuery.isLoading || instancesQuery.isLoading || bootstrapQuery.isLoading ? (
          <LoadingState label="Opening composer" />
        ) : (
          <InlineAlert tone="error">Could not load this document.</InlineAlert>
        )}
      </FormPage>
    );
  }
  if (
    documentQuery.data.kind !== expectedKind ||
    documentQuery.data.archived_at ||
    !canEditNonRetail(role) ||
    (documentQuery.data.kind === "quote" && (!documentQuery.data.is_latest_revision || ["withdrawn", "superseded"].includes(documentQuery.data.status)))
  ) {
    return (
      <FormPage className="email-composer-page" title="Email unavailable" saveActions={null} onSubmit={(event) => event.preventDefault()}>
        <InlineAlert tone="error">This document is not available to send from this workspace.</InlineAlert>
      </FormPage>
    );
  }
  if (bootstrapQuery.isError) {
    return (
      <FormPage className="email-composer-page" title="Compose email" saveActions={null} onSubmit={(event) => event.preventDefault()}>
        <InlineAlert tone="error" action={<Button type="button" variant="secondary" onClick={() => void bootstrapQuery.refetch()}>Try again</Button>}>
          {safeMessage(bootstrapQuery.error)}
        </InlineAlert>
      </FormPage>
    );
  }
  return (
    <Composer
      key={JSON.stringify([context.sessionKey, context.generation, context.orgId, id])}
      row={documentQuery.data}
      initialPreview={bootstrapQuery.data}
      templates={templatesQuery.data ?? []}
      instances={instancesQuery.data ?? []}
      templateLoadError={templatesQuery.isError || instancesQuery.isError}
    />
  );
}

function Composer({
  row,
  templates,
  instances,
  templateLoadError,
  initialPreview,
}: {
  row: AnyDocumentRow;
  initialPreview?: EmailTemplatePreview;
  templates: EmailTemplate[];
  instances: EmailTemplateInstance[];
  templateLoadError: boolean;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const retry = useLocation().state as { recipientEmail?: unknown; subject?: unknown; message?: unknown } | null;
  const { store } = useAuth();
  const { context, organization, role } = useWorkspace();
  const { id, kind } = row;
  const invalidateDocuments = useInvalidateDocuments();
  const label = row.debit_note_source_id ? "Debit note" : kind === "quote" ? "Quotation" : kind === "credit_note" ? "Credit note" : "Invoice";

  const defaultTemplate =
    row.debit_note_source_id ? "generic_document" : kind === "quote"
      ? row.revision_number > 1
        ? "revised_quotation"
        : "quotation_issued"
      : kind === "credit_note"
        ? "credit_note"
        : "invoice_issued";
  const currency = effectiveCurrency(row, organization.currency);
  const total = savedMinor(row.total_minor, row.total, currency);
  const ratesOnly = isRatesOnly(kind, row.meta_json);
  const fixedTemplates = templates
    .filter(
      (template) =>
        template.supported &&
        !template.centrally_controlled &&
        [defaultTemplate, "generic_document", ...(kind === "quote" ? ["quotation_issued", "revised_quotation"] : [])].includes(
          template.template_key,
        ),
    )
    .map((template) => ({
      ...template,
      label: template.label ?? template.template_key.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase()),
    }));
  const documentType = kind === "invoice" ? "invoice" : kind === "quote" ? "quote" : "credit_note";
  const compatibleInstances = instances.filter(
    (instance) =>
      instance.status === "active" &&
      !instance.is_system &&
      [kind === "quote" ? "quotation" : "billing", "general"].includes(instance.purpose) &&
      supportsDocumentType(instance, documentType),
  );
  const templateOptions = [
    ...fixedTemplates,
    ...compatibleInstances.map((instance) => ({
      template_key: `instance:${instance.id}`,
      label: instance.name,
    })),
  ];
  const defaultInstance = compatibleInstances.find((entry) => entry.is_default === 1);
  const initialKey = initialPreview?.effective_template ?? (defaultInstance ? `instance:${defaultInstance.id}` : defaultTemplate);

  const [recipient, setRecipient] = useState(typeof retry?.recipientEmail === "string" ? retry.recipientEmail : row.client_email ?? "");
  const [cc, setCc] = useState("");
  const [bcc, setBcc] = useState("");
  const [templateKey, setTemplateKey] = useState(initialKey);
  const [subject, setSubject] = useState(() => (typeof retry?.subject === "string" ? retry.subject : initialPreview?.editor_content?.subject ?? ""));
  const [preheader, setPreheader] = useState(() => initialPreview?.editor_content?.preheader ?? "");
  const [message, setMessage] = useState(() => (typeof retry?.message === "string" ? retry.message : initialPreview?.editor_content?.message ?? ""));
  const [includePortal, setIncludePortal] = useState(false);
  const [attachPdf, setAttachPdf] = useState(true);
  const [pendingTemplate, setPendingTemplate] = useState<string | null>(null);
  const [messageEdited, setMessageEdited] = useState(false);
  const [dirty, setDirty] = useState(false);
  const sendLock = useRef(false);
  const dispatchStarted = useRef(false);
  const uncertainKey = `rook:email-uncertain:${context.userId}:${context.orgId}:${id}`;
  const [sendUncertain, setSendUncertain] = useState(() => {
    try { return sessionStorage.getItem(uncertainKey) === "1"; } catch { return false; }
  });
  const sendAttempt = useRef(crypto.randomUUID());
  const issuedDuringSend = useRef(false);
  const [issuedForDispatch, setIssuedForDispatch] = useState(false);
  const documentVersion = useRef(row.updated_at);
  const [sender, setSender] = useState(initialPreview?.sender);
  const [sendConfirm, setSendConfirm] = useState(false);
  const [selectedVersion, setSelectedVersion] = useState(initialPreview?.template_version ?? defaultInstance?.current_version_id);
  const [error, setError] = useState<string | null>(null);
  const [toError, setToError] = useState<string | undefined>(undefined);
  const [ccError, setCcError] = useState<string | undefined>(undefined);
  const [bccError, setBccError] = useState<string | undefined>(undefined);

  const instanceKey = templateKey.startsWith("instance:");
  const selectedInstance = instanceKey
    ? compatibleInstances.find((entry) => templateKey === `instance:${entry.id}`)
    : undefined;
  const staleTemplate = canManage(role) && instanceKey && (!selectedInstance || selectedInstance.current_version_id !== selectedVersion);

  const templateMutation = useMutation({
    mutationFn: (key: string) => communicationsApi.previewEmailTemplate(store.api, context, key, { document_id: id }),
    onSuccess: (content, key) => {
      if (!store.isCurrent(context)) return;
      setTemplateKey(key);
      setSelectedVersion(content.template_version);
      setSubject(content.editor_content?.subject ?? content.subject);
      setPreheader(content.editor_content?.preheader ?? content.preheader);
      setMessage(content.editor_content?.message ?? "");
      setSender(content.sender);
      setMessageEdited(false);
      setError(null);
      markDirty();
      void queryClient.invalidateQueries({ queryKey: queryKey(context, "email-composer-template-instances") });
    },
    onError: (err) => {
      if (store.isCurrent(context)) setError(safeMessage(err));
    },
  });

  function chooseTemplate(key: string) {
    templateMutation.mutate(key);
  }

  function requestTemplate(key: string) {
    if (messageEdited) setPendingTemplate(key);
    else chooseTemplate(key);
  }

  const canSend = !staleTemplate && !templateMutation.isPending && !sendUncertain;

  const sendMutation = useMutation({
    mutationFn: async () => {
      if (sendLock.current) throw new Error("Sending is already in progress.");
      const copies = parseEmailCopies(cc, bcc);
      dispatchStarted.current = false;
      sendLock.current = true;
      if (!store.isCurrent(context)) throw new Error("Workspace changed. Open the composer again.");
      const latest = await documentsApi.getAny(store.api, context, id);
      if (documentVersion.current && latest.updated_at !== documentVersion.current)
        throw new Error("The document changed. Reopen the email to load its current details before sending.");
      let current = await documentsApi.prepareReference(store.api, context, id);
      if (current.kind === "quote" && current.issued_at) setIssuedForDispatch(true);
      documentVersion.current = current.updated_at;
      if (current.kind === "quote" && !current.issued_at && ["draft", "pending_approval", "changes_requested"].includes(current.status)) {
        current = await issueQuoteWithPdf(store.api, context, organization, (captured) => store.isCurrent(captured), current.id);
        issuedDuringSend.current = true;
        setIssuedForDispatch(true);
        documentVersion.current = current.updated_at;
      }
      if (!store.isCurrent(context)) throw new Error("Workspace changed. Open the composer again.");
      documentVersion.current = current.updated_at;
      dispatchStarted.current = true;
      // Mark the attempt before dispatch so navigating away while it is in flight
      // cannot silently turn an unknown outcome into a new send in this tab.
      try { sessionStorage.setItem(uncertainKey, "1"); } catch { /* The current page can still warn on failure. */ }
      return communicationsApi.sendDocumentEmail(
        store.api,
        context,
        id,
        {
          recipient_email: recipient.trim(),
          ...copies,
          subject: subject.trim(),
          preheader: preheader.trim(),
          message: message.trim(),
          template_id: templateKey,
          expected_template_version: selectedVersion ?? undefined,
          expected_sender_version: sender?.config_version,
          expected_document_version: current.updated_at ?? undefined,
          include_portal_link: includePortal,
          attach_pdf: attachPdf,
          allow_payment: false,
        },
        sendAttempt.current,
      );
    },
    retry: false,
    onSuccess: () => {
      try { sessionStorage.removeItem(uncertainKey); } catch { /* Storage is optional. */ }
      if (store.isCurrent(context)) {
        // A refresh failure must not turn a successfully queued email into a failed send.
        void Promise.allSettled([
          invalidateDocuments(context),
          queryClient.invalidateQueries({ queryKey: queryKey(context, "share-links", "document") }),
          queryClient.invalidateQueries({ queryKey: queryKey(context, "doc-timeline", String(id)) }),
        ]);
      }
    },
    onError: (err) => {
      const uncertain = dispatchStarted.current && (!(err instanceof ApiError) || err.status === 0 || err.status >= 500);
      if (uncertain) {
        try { sessionStorage.setItem(uncertainKey, "1"); } catch { /* The on-screen warning remains available. */ }
      } else if (dispatchStarted.current) {
        try { sessionStorage.removeItem(uncertainKey); } catch { /* Storage is optional. */ }
      }
      if (store.isCurrent(context)) {
        if (uncertain) setSendUncertain(true);
        setError(
          `${issuedDuringSend.current ? "The quotation was issued, but email sending did not finish. Your message is preserved. " : ""}${err instanceof Error && LOCAL_SEND_MESSAGES.has(err.message) ? err.message : safeMessage(err)}`,
        );
      }
    },
    onSettled: () => {
      sendLock.current = false;
    },
  });

  const section = kind === "quote" ? "quotes" : kind === "credit_note" ? "credit-notes" : "invoices";
  const backPath = `/org/${context.orgId}/${section}/${id}`;
  useEffect(() => {
    if (sendMutation.isSuccess && store.isCurrent(context)) void navigate(backPath);
  }, [sendMutation.isSuccess, store, context, navigate, backPath]);

  function markDirty() {
    sendAttempt.current = crypto.randomUUID();
    setDirty(true);
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setToError(undefined);
    setCcError(undefined);
    setBccError(undefined);
    if (!canSend || sendMutation.isPending || sendLock.current) return;

    const toInput = event.currentTarget.querySelector("#email-to-input") as HTMLInputElement | null;
    if (!recipient.trim() || (toInput && !toInput.checkValidity())) {
      setToError("Enter a valid recipient email address.");
      toInput?.focus();
      return;
    }
    try {
      parseEmailCopies(cc, bcc);
    } catch (err) {
      const msg = safeMessage(err);
      if (/bcc/i.test(msg)) setBccError(msg);
      else setCcError(msg);
      return;
    }
    if (!subject.trim()) {
      setError("Enter a subject before sending.");
      return;
    }
    setSendConfirm(true);
  }

  const showRevision = kind === "quote" && (row.revision_number > 1 || !row.is_latest_revision);
  const pdfName = row.reference ? `${row.reference}.pdf` : `${label}.pdf`;
  const willIssueQuote = kind === "quote" && !row.issued_at && !issuedForDispatch &&
    ["draft", "pending_approval", "changes_requested"].includes(row.status);
  const sendLabel = willIssueQuote ? "Issue and send" : "Send";
  const missingSendDetails = !recipient.trim()
    ? "Enter a recipient email address to send."
    : !subject.trim() ? "Add a subject to send." : undefined;

  return (
    <>
      <FormPage
        className="email-composer-page"
        title="Compose email"
        breadcrumbs={
          <Button type="button" variant="ghost" size="sm" onClick={() => navigate(backPath)}>
            Back to {label.toLowerCase()}
          </Button>
        }
        unsaved={dirty && !sendMutation.isSuccess}
        noValidate
        onSubmit={onSubmit}
        saveActions={
          <div className="flex w-full flex-wrap items-center gap-2">
            <Button type="submit" pending={sendMutation.isPending} disabled={!canSend || Boolean(missingSendDetails)} aria-describedby={missingSendDetails ? "email-send-hint" : undefined}>
              {sendLabel}
            </Button>
            <Button type="button" variant="secondary" disabled={sendMutation.isPending} onClick={() => navigate(backPath)}>
              Cancel
            </Button>
            {missingSendDetails && <p id="email-send-hint" className="text-xs text-secondary">{missingSendDetails}</p>}
          </div>
        }
      >
        <div className="email-compose-context" aria-label="Document being sent">
          <strong>{row.reference || label}</strong>
          {showRevision && <span>{formatQuoteRevision(row.revision_number)}</span>}
          {row.recipient && <span>{row.recipient}</span>}
          <span>{ratesOnly ? "Rates only" : <MoneyText minor={total} currency={currency} />}</span>
          {!row.reference && <span>Reference assigned on send</span>}
        </div>
        {willIssueQuote && (
          <p className="text-xs text-secondary">Sending will issue this quotation first. Internal approval requirements still apply.</p>
        )}

        {sendUncertain && (
          <InlineAlert tone="warning" action={<Button type="button" variant="secondary" size="sm" onClick={() => {
            try { sessionStorage.removeItem(uncertainKey); } catch { /* The current page can still continue. */ }
            sendAttempt.current = crypto.randomUUID();
            setSendUncertain(false);
            setError(null);
          }}>I checked the history and provider</Button>}>
            The previous email may have been sent. Review this document’s delivery history and your email provider before sending again. The warning stays in this browser tab when available.{" "}
            <a className="underline" href={`${backPath}?tab=follow_ups`} target="_blank" rel="noopener noreferrer">Open delivery history</a>
          </InlineAlert>
        )}

        {staleTemplate && (
          <InlineAlert
            tone="warning"
            action={
              selectedInstance ? (
                <Button type="button" size="sm" variant="secondary" onClick={() => requestTemplate(templateKey)}>
                  Load current version
                </Button>
              ) : undefined
            }
          >
            The selected template changed or is no longer available. Review its current version or choose another template before sending.
          </InlineAlert>
        )}
        {templateLoadError && (
          <InlineAlert tone="warning">
            Template settings could not be loaded. Review the message before sending.
          </InlineAlert>
        )}

        <fieldset
          className="email-compose-surface"
          disabled={sendMutation.isPending || templateMutation.isPending}
        >
          <legend className="sr-only">Email content</legend>

          <div className="email-compose-envelope">
            <div className="email-compose-row">
              <span className="email-compose-label">From</span>
              <div className="email-compose-control">
                <p className="email-compose-readonly">
                  {sender ? `${sender.from_name} <${sender.from_email}>` : "Loading sender…"}
                </p>
              </div>
            </div>
            {sender?.reply_to && sender.reply_to.toLowerCase() !== sender.from_email.toLowerCase() && (
              <div className="email-compose-row">
                <span className="email-compose-label">Reply-to</span>
                <div className="email-compose-control">
                  <p className="email-compose-readonly">{sender.reply_to}</p>
                </div>
              </div>
            )}
            <EmailCopyFields
              compactRow
              to={recipient}
              onToChange={(value) => {
                setRecipient(value);
                setToError(undefined);
                markDirty();
              }}
              cc={cc}
              bcc={bcc}
              onCcChange={(value) => {
                setCc(value);
                setCcError(undefined);
                markDirty();
              }}
              onBccChange={(value) => {
                setBcc(value);
                setBccError(undefined);
                markDirty();
              }}
              toError={toError}
              ccError={ccError}
              bccError={bccError}
            />
            <div className="email-compose-row">
              <label className="email-compose-label" htmlFor="email-subject-input">
                Subject <span aria-hidden="true">*</span>
              </label>
              <div className="email-compose-control">
                <Input
                  id="email-subject-input"
                  required
                  value={subject}
                  onChange={(event) => {
                    setSubject(event.target.value);
                    setMessageEdited(true);
                    markDirty();
                  }}
                />
              </div>
            </div>
          </div>

          {canManage(role) && (
            <div className="email-compose-template-bar">
              <div className="email-compose-template-control">
                <label className="email-compose-label" htmlFor="email-template-select">
                  Template
                </label>
                <Select
                  id="email-template-select"
                  value={templateKey}
                  onChange={(event) => requestTemplate(event.target.value)}
                  aria-label="Email template"
                >
                  {!templateOptions.some((entry) => entry.template_key === defaultTemplate) && (
                    <option value={defaultTemplate}>{label} email</option>
                  )}
                  {templateOptions.map((template) => (
                    <option key={template.template_key} value={template.template_key}>
                      {template.label}
                    </option>
                  ))}
                </Select>
              </div>
              {selectedInstance && (
                <span className="text-xs text-secondary">
                  Version {selectedInstance.version_number ?? 1}
                  {selectedInstance.is_default ? " · Organization default" : ""}
                </span>
              )}
            </div>
          )}

          <div className="email-compose-message">
            <label className="email-compose-label" htmlFor="email-message-input">
              Message
            </label>
            <Textarea
              id="email-message-input"
              rows={6}
              placeholder="Write your message…"
              value={message}
              onChange={(event) => {
                setMessage(event.target.value);
                setMessageEdited(true);
                markDirty();
              }}
            />
          </div>

          <section className="email-compose-attachments" aria-label="Attachments and delivery options">
            <div className="email-compose-attachment-row">
              <Checkbox
                checked={attachPdf}
                onCheckedChange={(value) => {
                  setAttachPdf(value);
                  markDirty();
                }}
                label="Attach PDF"
              />
              <span className="email-attachment-name">{pdfName}</span>
            </div>
            <div className="email-compose-link-option">
              <Checkbox
                checked={includePortal}
                onCheckedChange={(value) => {
                  setIncludePortal(value);
                  markDirty();
                }}
                label="Include portal link"
              />
              {includePortal && (
                <div className="email-compose-option-hint text-xs text-secondary">
                  <span>Uses existing sharing settings. New links are public.</span>
                  {willIssueQuote ? (
                    <span>Issue the quotation first to change sharing settings.</span>
                  ) : (
                    <Button type="button" variant="ghost" size="xs" onClick={() => navigate(backPath, { state: { openShare: true } })}>
                      Sharing settings
                    </Button>
                  )}
                </div>
              )}
            </div>
          </section>

          <details className="email-compose-options">
            <summary>Message options</summary>
            <div className="space-y-3">
              <FormField label="Preheader" hint="A short summary shown beside the subject in the inbox.">
                <Input
                  value={preheader}
                  onChange={(event) => {
                    setPreheader(event.target.value);
                    setMessageEdited(true);
                    markDirty();
                  }}
                />
              </FormField>
            </div>
          </details>
        </fieldset>

        {error && (
          <div className="email-compose-send-error">
            <InlineAlert tone="error">{error}</InlineAlert>
          </div>
        )}
      </FormPage>

      <ConfirmDialog
        open={pendingTemplate !== null}
        title="Replace your message?"
        description="Switching templates replaces the subject, preheader and message. Your recipient and delivery options stay the same."
        confirmLabel="Replace message"
        onConfirm={() => {
          if (pendingTemplate) chooseTemplate(pendingTemplate);
          setPendingTemplate(null);
        }}
        onOpenChange={(open) => {
          if (!open) setPendingTemplate(null);
        }}
      />
      <ConfirmDialog
        open={sendConfirm}
        title={willIssueQuote ? "Issue quotation and send email?" : `Send ${label.toLowerCase()} email?`}
        description={`${willIssueQuote ? "The quotation will be issued using the current approval policy, then sent. " : ""}Send to ${recipient || "the selected recipient"}${cc.trim() || bcc.trim() ? " and the selected copy recipients" : ""}? Delivery options: ${attachPdf ? `PDF attached (${pdfName})` : "no PDF attached"}; ${includePortal ? "portal link included" : "no portal link"}. Successful sending means the provider accepted the message, not confirmed delivery.`}
        confirmLabel={sendLabel}
        onConfirm={() => {
          setSendConfirm(false);
          if (canSend && !sendLock.current && !sendMutation.isPending) sendMutation.mutate();
        }}
        onOpenChange={setSendConfirm}
      />
    </>
  );
}
