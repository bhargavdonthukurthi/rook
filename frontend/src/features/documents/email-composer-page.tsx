import { useEffect, useRef, useState, type FormEvent } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  Button,
  Checkbox,
  ConfirmDialog,
  FormField,
  InlineAlert,
  Input,
  LoadingState,
  MoneyText,
  Select,
  Textarea,
} from "../../design-system";
import { FormPage } from "../../layouts";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import {
  communicationsApi,
  type EmailTemplate,
  type EmailTemplateInstance,
  type EmailTemplatePreview,
} from "../../api/communications";
import { documentsApi } from "../../api/documents";
import { useAnyDocument } from "./hooks";
import { createDocumentPdf } from "./pdf";
import { effectiveCurrency, savedMinor, toDraft, type AnyDocumentRow, type DocumentRow } from "./model";
import { canEditNonRetail, canManage } from "../../auth/permissions";
import { queryKey } from "../../auth/session";
import { decimalMoney, exponentForCurrency } from "../../domain/money";
import { isRatesOnly } from "../../domain/quote-pricing";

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

  if (!Number.isSafeInteger(id) || id <= 0 || documentQuery.isError || documentQuery.isLoading || !documentQuery.data || templatesQuery.isLoading || instancesQuery.isLoading) {
    return <FormPage title="Compose email" saveActions={null} onSubmit={(event) => event.preventDefault()}>
      {documentQuery.isLoading || templatesQuery.isLoading || instancesQuery.isLoading ? <LoadingState label="Opening composer" /> : <InlineAlert tone="error">Could not load this document.</InlineAlert>}
    </FormPage>;
  }
  const expectedKind = pathname.includes("/credit-notes/") ? "credit_note" : pathname.includes("/quotes/") ? "quote" : "invoice";
  if (documentQuery.data.kind !== expectedKind || documentQuery.data.archived_at || !canEditNonRetail(role)) {
    return <FormPage title="Email unavailable" saveActions={null} onSubmit={(event) => event.preventDefault()}>
      <InlineAlert tone="error">This document is not available to send from this workspace.</InlineAlert>
    </FormPage>;
  }
  return <Composer key={JSON.stringify([context.sessionKey, context.generation, context.orgId, id])} row={documentQuery.data} templates={templatesQuery.data ?? []} instances={instancesQuery.data ?? []} templateLoadError={templatesQuery.isError || instancesQuery.isError} />;
}

function Composer({row, templates, instances, templateLoadError}: {
  row: AnyDocumentRow; templates: EmailTemplate[]; instances: EmailTemplateInstance[]; templateLoadError: boolean;
}) {
  const navigate = useNavigate();
  const { store } = useAuth();
  const { context, organization, role } = useWorkspace();
  const {id, kind} = row;
  const label =
    kind === "quote" ? "Quotation" : kind === "credit_note" ? "Credit note" : "Invoice";

  const defaultTemplate = kind === "quote"
    ? "quotation_issued"
    : kind === "credit_note"
      ? "credit_note"
      : "invoice_issued";
  const settings = useQuery({
    queryKey: queryKey(context, "email-settings"),
    queryFn: ({signal}) => communicationsApi.getEmailSettings(store.api, context, signal),
    enabled: canManage(role),
  }).data;
  const purposeSender = settings?.mode === "platform" ? settings.purpose_senders[kind === "quote" ? "quotation" : "billing"] : undefined;
  const sender = purposeSender?.from_email || (settings?.mode === "platform" ? settings.platform_from_email : settings?.from_email);
  const replyTo = purposeSender?.reply_to || settings?.reply_to;
  const currency = effectiveCurrency(row, organization.currency);
  const total = savedMinor(row.total_minor, row.total, currency);
  const ratesOnly = isRatesOnly(kind, row.meta_json);
  const fixedTemplates = templates
    .filter((template) => template.supported && !template.centrally_controlled)
    .map((template) => ({
      ...template,
      label: template.label ?? template.template_key.replaceAll("_", " "),
    }));
  const documentType = kind === "invoice" ? "invoice" : kind === "quote" ? "quote" : "credit_note";
  const compatibleInstances = instances.filter((instance) =>
        instance.status === "active" &&
        !instance.is_system &&
        instance.purpose ===
          (kind === "invoice" ? "billing" : kind === "quote" ? "quotation" : "billing") &&
        supportsDocumentType(instance, documentType),
      );
  const templateOptions = [
    ...fixedTemplates,
    ...compatibleInstances.map((instance) => ({
      template_key: `instance:${instance.id}`,
      label: instance.name,
      subject_template: instance.subject ?? "",
      preheader_template: instance.preheader ?? "",
      message_template: instance.message ?? "",
    })),
  ];
  function contentFor(key: string) {
    const option = templateOptions.find((entry) => entry.template_key === key);
    if (option && (key.startsWith("instance:") || ("has_override" in option && option.has_override))) {
      return {subject: option.subject_template, preheader: option.preheader_template, message: option.message_template};
    }
    // Built-in subject/body examples are rendered with sample data by the settings endpoint.
    const identity = [label, row.reference].filter(Boolean).join(" ");
    const purpose = key !== defaultTemplate ? option?.label : undefined;
    return {
      subject: `${purpose ? `${purpose}: ` : ""}${identity} from ${organization.name}`,
      preheader: option?.preheader_template ?? "",
      message: `Dear ${row.recipient || "Customer"},\n\n${purpose ? `${purpose}: ` : "Please review "}${identity}.`,
    };
  }
  const defaultInstance = compatibleInstances.find((entry) => entry.is_default === 1);
  const initialKey = defaultInstance ? `instance:${defaultInstance.id}` : defaultTemplate;
  const [recipient, setRecipient] = useState(row.client_email ?? "");
  const [templateKey, setTemplateKey] = useState(initialKey);
  const [subject, setSubject] = useState(() => contentFor(initialKey).subject);
  const [preheader, setPreheader] = useState(() => contentFor(initialKey).preheader);
  const [message, setMessage] = useState(() => contentFor(initialKey).message);
  const [includePortal, setIncludePortal] = useState(true);
  const [allowPayment, setAllowPayment] = useState(kind === "invoice");
  const [previewMode, setPreviewMode] = useState<"desktop" | "mobile" | "dark" | "text">("desktop");
  const [preview, setPreview] = useState<EmailTemplatePreview | null>(null);
  const [dirty, setDirty] = useState(false);
  const contentRevision = useRef(0);
  const [sendConfirm, setSendConfirm] = useState(false);
  const [selectedVersion, setSelectedVersion] = useState(defaultInstance?.current_version_id);
  const [error, setError] = useState<string | null>(null);
  const instanceKey = templateKey.startsWith("instance:");
  const selectedInstance = instanceKey
    ? compatibleInstances.find((entry) => templateKey === `instance:${entry.id}`)
    : undefined;
  const staleTemplate = instanceKey && (!selectedInstance || selectedInstance.current_version_id !== selectedVersion);

  function chooseTemplate(key: string) {
    const content = contentFor(key);
    setTemplateKey(key);
    setSelectedVersion(compatibleInstances.find((entry) => key === `instance:${entry.id}`)?.current_version_id);
    setSubject(content.subject);
    setPreheader(content.preheader);
    setMessage(content.message);
    markDirty();
  }

  const previewMutation = useMutation({
    mutationFn: (_revision: number) =>
      communicationsApi.previewEmailTemplate(store.api, context, templateKey, {
        variables: {
          contact_name: row?.recipient ?? "",
          organization_name: organization.name,
          product_name: "SoloHQ",
          document_type: kind.replaceAll("_", " "),
          document_reference: row?.reference ?? "",
          revision_number: row?.revision_number ?? undefined,
          amount: ratesOnly ? undefined : decimalMoney(total, exponentForCurrency(currency)),
          currency,
          date: row?.issue_date ?? undefined,
          due_date: row?.due_date ?? undefined,
          message,
          action_label: kind === "invoice" ? "View invoice" : "Open document",
        },
        subject_template: subject,
        preheader_template: preheader,
        message_template: message,
      }),
    onSuccess: (result, revision) => {
      if (contentRevision.current === revision) setPreview(result);
    },
  });

  const sendMutation = useMutation({
    mutationFn: async () => {
      if (!row) throw new Error("Document is unavailable.");
      const current = await documentsApi.prepareReference(store.api, context, id);
      if (current.storage_key && current.pdf_reference !== current.reference) {
        const pdfRow: DocumentRow = {
          ...current,
          kind: current.kind === "quote" ? "quote" : "invoice",
        };
        const pdf = await createDocumentPdf(
          organization,
          toDraft(current, organization.currency),
          context,
          (captured) => store.isCurrent(captured),
          new AbortController().signal,
          pdfRow,
        );
        await documentsApi.uploadPdf(store.api, context, id, pdf, current.reference);
      }
      return communicationsApi.sendDocumentEmail(store.api, context, id, {
        recipient_email: recipient.trim(),
        subject: subject.trim(),
        preheader: preheader.trim(),
        message: message.trim(),
        template_id: templateKey,
        expected_template_version:
          selectedVersion ?? undefined,
        include_portal_link: includePortal,
        allow_payment: kind === "invoice" ? allowPayment : false,
      });
    },
    onError: (err) => {
      setError(err instanceof Error ? err.message : String(err));
    },
  });

  const section = kind === "quote"
    ? "quotes"
    : kind === "credit_note"
      ? "credit-notes"
      : "invoices";
  const backPath = `/org/${context.orgId}/${section}/${id}`;
  useEffect(() => {
    if (sendMutation.isSuccess && store.isCurrent(context)) void navigate(backPath);
  }, [sendMutation.isSuccess, store, context, navigate, backPath]);

  function markDirty() {
    contentRevision.current += 1;
    setDirty(true);
    setPreview(null);
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (staleTemplate) return;
    if (!recipient.trim() || !subject.trim()) {
      setError("Recipient and subject are required.");
      return;
    }
    setSendConfirm(true);
  }

  return (
    <>
      <FormPage
        title={`Email ${label.toLowerCase()}${row.reference ? ` ${row.reference}` : ""}`}
        unsaved={dirty && !sendMutation.isSuccess}
        wide
        onSubmit={onSubmit}
        saveActions={
          <>
            <Button type="button" variant="secondary" disabled={sendMutation.isPending} onClick={() => navigate(backPath)}>
              Cancel
            </Button>
            <Button type="submit" pending={sendMutation.isPending} disabled={staleTemplate}>
              Send email
            </Button>
          </>
        }
      >
        {error && <InlineAlert tone="error">{error}</InlineAlert>}
        {staleTemplate && <InlineAlert tone="warning" action={selectedInstance ? <Button type="button" size="sm" variant="secondary" onClick={() => chooseTemplate(templateKey)}>Load current version</Button> : undefined}>
          The selected template changed or is no longer available. Review its current version or choose another template before sending.
        </InlineAlert>}
        {templateLoadError && <InlineAlert tone="warning">Template settings could not be loaded. Review the message before sending.</InlineAlert>}
        <p className="text-sm">{row.recipient && <>{row.recipient} · </>}{ratesOnly ? "Rates only" : <MoneyText minor={total} currency={currency} />}{!row.reference && " · Reference assigned on send"}</p>
        {exponentForCurrency(currency) !== exponentForCurrency(organization.currency) && <InlineAlert tone="warning">This document uses a different currency precision than the organization. The delivery service may format the amount differently from this preview.</InlineAlert>}
        <div className={canManage(role) ? "grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6" : "space-y-4"}>
          <div className="space-y-4">
            <FormField label="Recipient" required>
              <Input
                type="email"
                required
                aria-label="Recipient"
                value={recipient}
                onChange={(event) => { setRecipient(event.target.value); markDirty(); }}
              />
            </FormField>
            <div className="text-sm text-secondary">
              <p>From: {sender ? `${settings?.from_name || organization.name} <${sender}>` : "Set by organization email settings"}</p>
              {replyTo && <p>Reply-to: {replyTo}</p>}
              {row.storage_key && <p>Attachment: Document PDF</p>}
            </div>
            <FormField label="Template">
              <Select
                value={templateKey}
                onChange={(event) => chooseTemplate(event.target.value)}
                aria-label="Email template"
              >
                {!templateOptions.some((entry) => entry.template_key === defaultTemplate) && <option value={defaultTemplate}>{label} email</option>}
                {templateOptions.map((template) => (
                  <option key={template.template_key} value={template.template_key}>
                    {template.label}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField label="Subject" required>
              <Input
                required
                value={subject}
                onChange={(event) => { setSubject(event.target.value); markDirty(); }}
              />
            </FormField>
            <FormField label="Preheader">
              <Input
                value={preheader}
                onChange={(event) => { setPreheader(event.target.value); markDirty(); }}
              />
            </FormField>
            <FormField label="Message">
              <Textarea
                rows={7}
                value={message}
                onChange={(event) => { setMessage(event.target.value); markDirty(); }}
              />
            </FormField>
            <div className="space-y-2">
              <Checkbox
                checked={includePortal}
                onCheckedChange={(value) => { setIncludePortal(value === true); markDirty(); }}
                label="Include secure portal link"
              />
              {kind === "invoice" && includePortal && (
                <Checkbox
                  checked={allowPayment}
                  onCheckedChange={(value) => { setAllowPayment(value === true); markDirty(); }}
                  label="Allow online payment"
                />
              )}
            </div>
            {canManage(role) && <Button type="button" variant="secondary" onClick={() => previewMutation.mutate(contentRevision.current)} pending={previewMutation.isPending}>
              Generate preview
            </Button>}
          </div>

          {canManage(role) && <div className="space-y-4 min-w-0">
            {previewMutation.isError && <InlineAlert tone="error">Could not generate the preview. Try again.</InlineAlert>}
            {preview && <div className="space-y-1">
              <h2 className="text-sm font-semibold wrap-anywhere">{preview.subject}</h2>
              {preview.preheader && <p className="text-sm text-secondary wrap-anywhere">{preview.preheader}</p>}
            </div>}
            <div className="flex flex-wrap gap-2">
              {(["desktop", "mobile", "dark", "text"] as const).map((mode) => (
                <Button
                  key={mode}
                  type="button"
                  variant={previewMode === mode ? "primary" : "secondary"}
                  aria-pressed={previewMode === mode}
                  onClick={() => setPreviewMode(mode)}
                >
                  {mode === "text"
                    ? "Plain text"
                    : mode === "desktop"
                      ? "Desktop"
                      : mode === "mobile"
                        ? "Mobile"
                        : "Dark mode"}
                </Button>
              ))}
            </div>
            {previewMode === "text" ? (
              <pre className="whitespace-pre-wrap border p-4 text-sm min-h-96">
                {preview?.text_body ?? "Generate a preview to see the plain-text fallback."}
              </pre>
            ) : preview ? (
              <iframe
                title="Email preview"
                sandbox=""
                srcDoc={
                  previewMode === "dark"
                    ? preview.html_body.replace(
                        "<body style=",
                        '<body data-preview-theme="dark" style=',
                      )
                    : preview.html_body
                }
                className={`block w-full border bg-surface min-h-96 ${previewMode === "mobile" ? "max-w-sm mx-auto" : ""}`}
              />
            ) : (
              <InlineAlert tone="info">Generate a preview before sending.</InlineAlert>
            )}
          </div>}
        </div>
      </FormPage>

      <ConfirmDialog
        open={sendConfirm}
        title={`Send ${label.toLowerCase()} email?`}
        description={`The email will be sent to ${recipient || "the selected recipient"}.`}
        confirmLabel="Send email"
        onConfirm={() => { setSendConfirm(false); if (!staleTemplate) sendMutation.mutate(); }}
        onOpenChange={setSendConfirm}
      />
    </>
  );
}
