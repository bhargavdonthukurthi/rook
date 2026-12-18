import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  Button,
  Checkbox,
  ConfirmDialog,
  FormField,
  InlineAlert,
  Input,
  Select,
  Textarea,
} from "../../design-system";
import { FormPage } from "../../layouts";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import {
  communicationsApi,
  type EmailTemplateInstance,
  type EmailTemplatePreview,
} from "../../api/communications";
import { documentsApi } from "../../api/documents";
import { useAnyDocument } from "./hooks";
import { createDocumentPdf } from "./pdf";
import { toDraft, type DocumentRow } from "./model";

function supportsDocumentType(instance: EmailTemplateInstance, documentType: string): boolean {
  const compatibleTypes = Array.isArray(instance.compatible_document_types_json)
    ? instance.compatible_document_types_json
    : [];
  return compatibleTypes.length === 0 || compatibleTypes.includes(documentType);
}

export default function EmailComposerPage() {
  const { documentId } = useParams();
  const id = Number(documentId);
  const navigate = useNavigate();
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const documentQuery = useAnyDocument(Number.isSafeInteger(id) ? id : null);

  const templatesQuery = useQuery({
    queryKey: ["email-composer-templates", context.orgId],
    queryFn: ({ signal }) =>
      communicationsApi.listEmailTemplates(store.api, context, signal),
  });
  const instancesQuery = useQuery({
    queryKey: ["email-composer-template-instances", context.orgId],
    queryFn: () =>
      communicationsApi.listEmailTemplateInstances(store.api, context),
  });

  const row = documentQuery.data;
  const kind = row?.kind === "quote"
    ? "quote"
    : row?.kind === "credit_note"
      ? "credit_note"
      : "invoice";
  const label =
    kind === "quote" ? "Quotation" : kind === "credit_note" ? "Credit note" : "Invoice";

  const defaultTemplate = kind === "quote"
    ? "quotation_issued"
    : kind === "credit_note"
      ? "credit_note"
      : "invoice_issued";
  const fixedTemplates = (templatesQuery.data ?? [])
    .filter((template) => template.supported && !template.centrally_controlled)
    .map((template) => ({
      ...template,
      label: template.label ?? template.template_key.replaceAll("_", " "),
    }));
  const documentType = kind === "invoice" ? "invoice" : kind === "quote" ? "quote" : "credit_note";
  const compatibleInstances = useMemo(
    () =>
      (instancesQuery.data ?? []).filter((instance) =>
        instance.status === "active" &&
        !instance.is_system &&
        instance.purpose ===
          (kind === "invoice" ? "billing" : kind === "quote" ? "quotation" : "billing") &&
        supportsDocumentType(instance, documentType),
      ),
    [instancesQuery.data, kind, documentType],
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
  const [recipient, setRecipient] = useState("");
  const [senderIdentity, setSenderIdentity] = useState("");
  const [replyTo, setReplyTo] = useState("");
  const [templateKey, setTemplateKey] = useState(defaultTemplate);
  const [subject, setSubject] = useState("");
  const [preheader, setPreheader] = useState("");
  const [message, setMessage] = useState("");
  const [includePortal, setIncludePortal] = useState(true);
  const [allowPayment, setAllowPayment] = useState(kind === "invoice");
  const [previewMode, setPreviewMode] = useState<"desktop" | "mobile" | "dark" | "text">("desktop");
  const [preview, setPreview] = useState<EmailTemplatePreview | null>(null);
  const [dirty, setDirty] = useState(false);
  const [cancelConfirm, setCancelConfirm] = useState(false);
  const [sendConfirm, setSendConfirm] = useState(false);
  const selectedTemplateInstance = templateKey.startsWith("instance:")
    ? instancesQuery.data?.find(
        (instance) =>
          instance.id === Number(templateKey.slice("instance:".length)),
      )
    : undefined;
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!row) return;
    // Initialize the form once when document data becomes available.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRecipient(row.client_email ?? "");
    setReplyTo(typeof organization.email === "string" ? organization.email : "");
    setSenderIdentity(kind === "quote" ? "Quotation" : kind === "credit_note" ? "Billing" : "Billing");
    setSubject(`${label} ${row.reference} from ${organization.name}`);
    setMessage(
      `Dear ${row.recipient || "Customer"},\n\nPlease review ${label.toLowerCase()}${row.reference ? ` ${row.reference}` : ""}.`,
    );
  }, [row, kind, label, organization.email, organization.name]);

  useEffect(() => {
    if (!templatesQuery.data) return;
    const selectedTemplate = templatesQuery.data.find(
      (template) => template.template_key === templateKey,
    );
    if (selectedTemplate) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSubject(selectedTemplate.subject_template);
      setPreheader(selectedTemplate.preheader_template);
      setMessage(selectedTemplate.message_template);
      return;
    }
    const instanceId = templateKey.startsWith("instance:")
      ? Number(templateKey.slice("instance:".length))
      : null;
    const selectedInstance = instancesQuery.data?.find(
      (instance) => instance.id === instanceId,
    );
    if (!selectedInstance) return;
    setSubject(selectedInstance.subject ?? "");
    setPreheader(selectedInstance.preheader ?? "");
    setMessage(selectedInstance.message ?? "");
  }, [templateKey, templatesQuery.data, instancesQuery.data]);

  useEffect(() => {
    if (!instancesQuery.data) return;
    const defaultInstance = compatibleInstances
      .filter((instance) => instance.is_default === 1)
      .sort((a, b) => a.is_system - b.is_system)[0];
    if (defaultInstance) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setTemplateKey(`instance:${defaultInstance.id}`);
    }
  }, [instancesQuery.data, kind, compatibleInstances]);

  useEffect(() => {
    if (!dirty) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);

  const previewMutation = useMutation({
    mutationFn: () =>
      communicationsApi.previewEmailTemplate(store.api, context, templateKey, {
        variables: {
          contact_name: row?.recipient ?? "",
          organization_name: organization.name,
          product_name: "SoloHQ",
          document_type: label,
          document_reference: row?.reference ?? "",
          revision_number: row?.revision_number ?? undefined,
          amount: typeof row?.total_minor === "number"
            ? String(row.total_minor)
            : undefined,
          currency: row?.currency ?? organization.currency,
          date: row?.issue_date ?? undefined,
          due_date: row?.due_date ?? undefined,
          message,
          action_label: kind === "invoice" ? "View invoice" : "Open document",
        },
        subject_template: subject,
        preheader_template: preheader,
        message_template: message,
      }),
    onSuccess: setPreview,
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
          selectedTemplateInstance?.current_version_id ?? undefined,
        include_portal_link: includePortal,
        allow_payment: kind === "invoice" ? allowPayment : false,
      });
    },
    onSuccess: () => {
      setDirty(false);
      navigate(backPath);
    },
    onError: (err) => {
      console.error("[COMPOSER SEND ERROR]", err);
      setError(err instanceof Error ? err.message : String(err));
    },
  });

  const section = kind === "quote"
    ? "quotes"
    : kind === "credit_note"
      ? "credit-notes"
      : "invoices";
  const backPath = `/org/${context.orgId}/${section}/${id}`;

  function markDirty() {
    setDirty(true);
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (!recipient.trim() || !subject.trim()) {
      setError("Recipient and subject are required.");
      return;
    }
    setSendConfirm(true);
  }

  if (documentQuery.isPending) {
    return (
      <FormPage title="Compose email" onSubmit={(event) => event.preventDefault()} saveActions={null}>
        Loading document…
      </FormPage>
    );
  }

  if (documentQuery.isError || !row) {
    return (
      <FormPage title="Compose email" onSubmit={(event) => event.preventDefault()} saveActions={null}>
        <InlineAlert tone="error">Could not load this document.</InlineAlert>
      </FormPage>
    );
  }

  return (
    <>
      <FormPage
        title={`Email ${label} ${row.reference}`}
        description="Compose and preview the customer communication."
        wide
        onSubmit={onSubmit}
        saveActions={null}
        actions={
          <>
            <Button type="button" variant="secondary" onClick={() => dirty ? setCancelConfirm(true) : navigate(backPath)}>
              Cancel
            </Button>
            <Button type="submit" pending={sendMutation.isPending} onClick={onSubmit}>
              Send email
            </Button>
          </>
        }
      >
        {error && <InlineAlert tone="error">{error}</InlineAlert>}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
          <div className="space-y-4">
            <FormField label="Recipient" required>
              <Input
                type="email"
                aria-label="Recipient"
                value={recipient}
                onChange={(event) => { setRecipient(event.target.value); markDirty(); }}
              />
            </FormField>
            <FormField label="Authorized sender identity">
              <Input
                value={senderIdentity}
                readOnly
              />
            </FormField>
            <FormField label="Reply-To">
              <Input
                type="email"
                value={replyTo}
                readOnly
              />
            </FormField>
            <FormField label="Template">
              <Select
                value={templateKey}
                onChange={(event) => { setTemplateKey(event.target.value); markDirty(); }}
                aria-label="Email template"
              >
                {templateOptions.map((template) => (
                  <option key={template.template_key} value={template.template_key}>
                    {template.label}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField label="Subject" required>
              <Input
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
            <Button type="button" variant="secondary" onClick={() => previewMutation.mutate()} pending={previewMutation.isPending}>
              Generate preview
            </Button>
          </div>

          <div className="space-y-4">
            <div className="flex flex-wrap gap-2">
              {(["desktop", "mobile", "dark", "text"] as const).map((mode) => (
                <Button
                  key={mode}
                  type="button"
                  variant={previewMode === mode ? "primary" : "secondary"}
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
                className="block w-full border bg-surface min-h-96"
              />
            ) : (
              <InlineAlert tone="info">Generate a preview before sending.</InlineAlert>
            )}
          </div>
        </div>
      </FormPage>

      <ConfirmDialog
        open={cancelConfirm}
        title="Discard unsent email?"
        description="This message has unsaved changes."
        confirmLabel="Discard"
        onConfirm={() => { setCancelConfirm(false); navigate(backPath); }}
        onOpenChange={setCancelConfirm}
      />
      <ConfirmDialog
        open={sendConfirm}
        title={`Send ${label.toLowerCase()} email?`}
        description={`The email will be sent to ${recipient || "the selected recipient"}.`}
        confirmLabel="Send email"
        onConfirm={() => { setSendConfirm(false); sendMutation.mutate(); }}
        onOpenChange={setSendConfirm}
      />
    </>
  );
}
