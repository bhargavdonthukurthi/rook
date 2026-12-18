import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Badge,
  Button,
  FormField,
  InlineAlert,
  Input,
  SearchBar,
  Select,
  Textarea,
} from "../../design-system";
import { SettingsCard } from "../../layouts";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { canManage } from "../../auth/permissions";
import {
  communicationsApi,
  type EmailTemplate,
  type EmailTemplatePreview,
  type EmailTemplateVersion,
} from "../../api/communications";

const sampleVariables = {
  contact_name: "Maya Customer",
  organization_name: "Example Business",
  product_name: "SoloHQ",
  document_type: "Quotation",
  document_reference: "Q-2026-001",
  revision_number: 2,
  amount: "125,000.00",
  currency: "AED",
  date: "2026-12-18",
  due_date: "2027-01-18",
  reason: "Please revise the delivery schedule.",
  receipt_number: "REC-2026-001",
  otp_code: "123456",
  expiry_description: "10 minutes",
  message: "Please review the document.",
  action_url: "https://app.example.com/portal/sample",
  action_label: "Open document",
};

const variablesByPurpose: Record<string, string[]> = {
  quotation: [
    "contact_name",
    "organization_name",
    "product_name",
    "document_type",
    "document_reference",
    "revision_number",
    "amount",
    "currency",
    "date",
    "message",
    "action_url",
    "action_label",
  ],
  billing: [
    "contact_name",
    "organization_name",
    "product_name",
    "document_type",
    "document_reference",
    "amount",
    "currency",
    "date",
    "due_date",
    "message",
    "action_url",
    "action_label",
  ],
  account_security: ["contact_name", "organization_name", "product_name", "otp_code", "expiry_description", "message"],
  payroll: ["contact_name", "organization_name", "product_name", "amount", "currency", "date", "message"],
  general: [
    "contact_name",
    "organization_name",
    "product_name",
    "document_type",
    "document_reference",
    "amount",
    "currency",
    "date",
    "message",
    "action_url",
    "action_label",
  ],
};

export function EmailTemplatesSection() {
  const { store } = useAuth();
  const { context, role } = useWorkspace();
  const queryClient = useQueryClient();
  const manage = canManage(role);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [subject, setSubject] = useState("");
  const [preheader, setPreheader] = useState("");
  const [message, setMessage] = useState("");
  const [preview, setPreview] = useState<EmailTemplatePreview | null>(null);
  const [previewMode, setPreviewMode] = useState<"desktop" | "mobile" | "dark" | "text">("desktop");
  const [newName, setNewName] = useState("");
  const [newPurpose, setNewPurpose] = useState("quotation");
  const [selectedInstanceId, setSelectedInstanceId] = useState<number | null>(null);
  const [editSubject, setEditSubject] = useState("");
  const [editPreheader, setEditPreheader] = useState("");
  const [editMessage, setEditMessage] = useState("");
  const [editName, setEditName] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editCta, setEditCta] = useState("");
  const [editClosing, setEditClosing] = useState("");
  const [editVariableRefs, setEditVariableRefs] = useState<string[]>([]);
  const [variableToInsert, setVariableToInsert] = useState("message");
  const [versionHistory, setVersionHistory] = useState<EmailTemplateVersion[]>([]);
  const [previewVersion, setPreviewVersion] = useState<EmailTemplateVersion | null>(null);

  const instancesQuery = useQuery({
    queryKey: queryKey(context, "email-template-instances"),
    queryFn: () =>
      communicationsApi.listEmailTemplateInstances(store.api, context),
  });
  const invalidateInstances = async () => {
    await queryClient.invalidateQueries({
      queryKey: queryKey(context, "email-template-instances"),
    });
    await instancesQuery.refetch();
  };
  const selectedInstance = instancesQuery.data?.find(
    (instance) => instance.id === selectedInstanceId,
  );
  const allowedVariables =
    variablesByPurpose[selectedInstance?.purpose ?? newPurpose] ??
    Object.keys(sampleVariables);

  const templatesQuery = useQuery({
    queryKey: queryKey(context, "email-templates"),
    queryFn: ({ signal }) =>
      communicationsApi.listEmailTemplates(store.api, context, signal),
    enabled: manage,
  });

  const templates = useMemo(
    () => templatesQuery.data ?? [],
    [templatesQuery.data],
  );
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return templates.filter((template) => {
      if (category !== "all" && template.category !== category) return false;
      const label = template.label ?? template.template_key.replaceAll("_", " ");
      return (
        !needle ||
        `${label} ${template.category} ${template.purpose}`
          .toLowerCase()
          .includes(needle)
      );
    });
  }, [templates, query, category]);

  const selected = templates.find((template) => template.template_key === selectedKey) ?? null;

  function selectTemplate(template: EmailTemplate) {
    setSelectedKey(template.template_key);
    setSubject(template.subject_template);
    setPreheader(template.preheader_template);
    setMessage(template.message_template);
    setPreview(null);
  }

  const previewMutation = useMutation({
    mutationFn: () =>
      selected
        ? communicationsApi.previewEmailTemplate(store.api, context, selected.template_key, {
            variables: sampleVariables,
            ...(subject ? { subject_template: subject } : {}),
            ...(preheader ? { preheader_template: preheader } : {}),
            ...(message ? { message_template: message } : {}),
          })
        : Promise.reject(new Error("Select a template")),
    onSuccess: setPreview,
  });

  const saveMutation = useMutation({
    mutationFn: () =>
      selected
        ? communicationsApi.updateEmailTemplate(store.api, context, selected.template_key, {
            subject_template: subject,
            preheader_template: preheader,
            message_template: message,
          })
        : Promise.reject(new Error("Select a template")),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: queryKey(context, "email-templates"),
      });
    },
  });

  const restoreMutation = useMutation({
    mutationFn: () =>
      selected
        ? communicationsApi.restoreEmailTemplate(store.api, context, selected.template_key)
        : Promise.reject(new Error("Select a template")),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: queryKey(context, "email-templates"),
      });
    },
  });

  const createInstanceMutation = useMutation({
    mutationFn: () =>
      communicationsApi.createEmailTemplateInstance(store.api, context, {
        name: newName,
        description: "Organization custom template",
        purpose: newPurpose,
        subject: "Custom communication",
        preheader: "A message from your organization",
        message: "Please review this communication.",
        cta_label: "Open document",
        variable_refs: ["contact_name", "organization_name", "message"],
      }),
    onSuccess: async () => {
      setNewName("");
      await invalidateInstances();
    },
  });

  const updateInstanceMutation = useMutation({
    mutationFn: () =>
      selectedInstanceId
        ? communicationsApi.updateEmailTemplateInstance(
            store.api,
            context,
            selectedInstanceId,
            {
              name: editName,
              description: editDescription,
              subject: editSubject,
              preheader: editPreheader,
              message: editMessage,
              cta_label: editCta,
              closing_content: editClosing,
              variable_refs: editVariableRefs,
            },
          )
        : Promise.reject(new Error("Select a template")),
    onSuccess: async () => {
      await invalidateInstances();
    },
  });

  if (!manage) return null;

  return (
    <div className="settings-section-stack">
      <SettingsCard
        settingId="email-templates"
        title="Email Templates"
        description="Searchable customer, portal, account and payroll templates with approved variables and live previews."
      >
        {templatesQuery.isError ? (
          <InlineAlert tone="error">Could not load email templates.</InlineAlert>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <SearchBar
                  label="Search templates"
                  value={query}
                  onValueChange={setQuery}
                />
                <Select
                  value={category}
                  onChange={(event) => setCategory(event.target.value)}
                  aria-label="Template category"
                >
                  <option value="all">All categories</option>
                  <option value="customer">Customer</option>
                  <option value="portal">Portal</option>
                  <option value="account">Account and security</option>
                  <option value="payroll">Payroll</option>
                </Select>
              </div>

              <div className="divide-y border">
                {filtered.map((template) => {
                  const label =
                    template.label ??
                    template.template_key.replaceAll("_", " ").replace(/\b\w/g, (c) =>
                      c.toUpperCase(),
                    );
                  return (
                    <Button
                      type="button"
                      variant="ghost"
                      key={template.template_key}
                      className="w-full min-h-14 px-4 py-3 justify-start text-left"
                      onClick={() => selectTemplate(template)}
                      disabled={!template.supported && template.centrally_controlled}
                    >
                      <div className="flex items-center justify-between gap-3 w-full">
                        <span className="font-medium">{label}</span>
                        <Badge tone={template.supported ? "success" : "neutral"}>
                          {template.supported ? "Available" : "Unavailable"}
                        </Badge>
                      </div>
                      {template.centrally_controlled && (
                        <p className="mt-1 text-xs text-muted-foreground">
                          Centrally controlled
                        </p>
                      )}
                      {template.has_override && (
                        <p className="mt-1 text-xs text-muted-foreground">
                          Organization override
                        </p>
                      )}
                    </Button>
                  );
                })}
                {filtered.length === 0 && (
                  <p className="p-4 text-sm text-muted-foreground">
                    No templates match this filter.
                  </p>
                )}
              </div>
            </div>

            <div className="space-y-4">
              {!selected ? (
                <InlineAlert tone="info">Select a template to edit or preview it.</InlineAlert>
              ) : (
                <>
                  {selected.centrally_controlled ? (
                    <InlineAlert tone="info">
                      Account security and OTP content is centrally controlled.
                    </InlineAlert>
                  ) : (
                    <>
                      <FormField label="Subject">
                        <Input
                          value={subject}
                          onChange={(event) => setSubject(event.target.value)}
                          disabled={!selected.supported}
                        />
                      </FormField>
                      <FormField label="Preheader">
                        <Input
                          value={preheader}
                          onChange={(event) => setPreheader(event.target.value)}
                          disabled={!selected.supported}
                        />
                      </FormField>
                      <FormField label="Message">
                        <Textarea
                          rows={5}
                          value={message}
                          onChange={(event) => setMessage(event.target.value)}
                          disabled={!selected.supported}
                        />
                      </FormField>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          onClick={() => previewMutation.mutate()}
                          pending={previewMutation.isPending}
                        >
                          Preview
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          onClick={() => saveMutation.mutate()}
                          pending={saveMutation.isPending}
                        >
                          Save override
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          onClick={() => restoreMutation.mutate()}
                          pending={restoreMutation.isPending}
                          disabled={!selected.has_override}
                        >
                          Restore default
                        </Button>
                      </div>
                    </>
                  )}

                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant={previewMode === "desktop" ? "primary" : "secondary"}
                      onClick={() => setPreviewMode("desktop")}
                    >
                      Desktop
                    </Button>
                    <Button
                      type="button"
                      variant={previewMode === "mobile" ? "primary" : "secondary"}
                      onClick={() => setPreviewMode("mobile")}
                    >
                      Mobile
                    </Button>
                    <Button
                      type="button"
                      variant={previewMode === "dark" ? "primary" : "secondary"}
                      onClick={() => setPreviewMode("dark")}
                    >
                      Dark mode
                    </Button>
                    <Button
                      type="button"
                      variant={previewMode === "text" ? "primary" : "secondary"}
                      onClick={() => setPreviewMode("text")}
                    >
                      Plain text
                    </Button>
                  </div>

                  {preview && previewMode === "text" ? (
                    <pre className="whitespace-pre-wrap border p-4 text-sm">
                      {preview.text_body}
                    </pre>
                  ) : preview ? (
                    <iframe
                      title="Email template preview"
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
                    <InlineAlert tone="info">Preview is generated from realistic sample data.</InlineAlert>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </SettingsCard>
      <SettingsCard
        settingId="email-template-instances"
        title="Custom Template Instances"
        description="Create, duplicate, archive and default organization-owned templates per purpose."
      >
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <FormField label="Template name">
            <Input
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              placeholder="Standard quotation"
            />
          </FormField>
          <FormField label="Purpose">
            <Select
              value={newPurpose}
              onChange={(event) => setNewPurpose(event.target.value)}
              aria-label="New template purpose"
            >
              <option value="quotation">Quotation</option>
              <option value="billing">Billing</option>
              <option value="account_security">Account security</option>
              <option value="payroll">Payroll</option>
              <option value="general">General</option>
            </Select>
          </FormField>
        </div>
        <div className="flex justify-end">
          <Button
            type="button"
            onClick={() => createInstanceMutation.mutate()}
            pending={createInstanceMutation.isPending}
            disabled={!newName.trim()}
          >
            Create template
          </Button>
        </div>
        {instancesQuery.isError ? (
          <InlineAlert tone="error">Could not load custom template instances.</InlineAlert>
        ) : (
          <div className="divide-y border">
            {(instancesQuery.data ?? []).map((instance) => (
              <div key={instance.id} className="p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="font-medium">{instance.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {instance.purpose} · {instance.status}
                      {instance.is_default ? " · Organization default" : ""}
                      {instance.is_system ? " · System" : ""}
                    </p>
                  </div>
                  <Badge tone={instance.status === "active" ? "success" : "neutral"}>
                    v{instance.version_number ?? 1}
                  </Badge>
                </div>
                {!instance.is_system && (
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => {
                        setSelectedInstanceId(instance.id);
                        setEditName(instance.name);
                        setEditDescription(instance.description);
                        setEditSubject(instance.subject ?? "");
                        setEditPreheader(instance.preheader ?? "");
                        setEditMessage(instance.message ?? "");
                        setEditCta(instance.cta_label ?? "");
                        setEditClosing(instance.closing_content ?? "");
                        setEditVariableRefs(
                          Array.isArray(instance.variable_refs_json)
                            ? instance.variable_refs_json
                            : [],
                        );
                        setVersionHistory([]);
                        setPreviewVersion(null);
                      }}
                    >
                      Edit
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() =>
                        communicationsApi
                          .duplicateEmailTemplateInstance(
                            store.api,
                            context,
                            instance.id,
                            `${instance.name} Copy`,
                          )
                          .then(invalidateInstances)
                      }
                    >
                      Duplicate
                    </Button>
                    {instance.status === "active" ? (
                      <>
                        <Button
                          type="button"
                          variant="secondary"
                          onClick={() =>
                            communicationsApi
                              .setEmailTemplateDefault(store.api, context, instance.id)
                              .then(invalidateInstances)
                          }
                        >
                          Set default
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          onClick={() =>
                            communicationsApi
                              .archiveEmailTemplateInstance(store.api, context, instance.id)
                              .then(invalidateInstances)
                          }
                        >
                          Archive
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button
                          type="button"
                          variant="secondary"
                          onClick={() =>
                            communicationsApi
                              .restoreEmailTemplateInstance(store.api, context, instance.id)
                              .then(invalidateInstances)
                          }
                        >
                          Restore
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          onClick={() =>
                            communicationsApi
                              .deleteEmailTemplateInstance(store.api, context, instance.id)
                              .then(invalidateInstances)
                          }
                        >
                          Delete
                        </Button>
                      </>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
        {selectedInstanceId && (
          <div className="space-y-4 border-t pt-4">
            <FormField label="Template name">
              <Input
                value={editName}
                onChange={(event) => setEditName(event.target.value)}
              />
            </FormField>
            <FormField label="Internal description">
              <Input
                value={editDescription}
                onChange={(event) => setEditDescription(event.target.value)}
              />
            </FormField>
            <FormField label="Template subject">
              <Input
                value={editSubject}
                onChange={(event) => setEditSubject(event.target.value)}
              />
            </FormField>
            <FormField label="Template preheader">
              <Input
                value={editPreheader}
                onChange={(event) => setEditPreheader(event.target.value)}
              />
            </FormField>
            <FormField label="Template message">
              <Textarea
                rows={5}
                value={editMessage}
                onChange={(event) => setEditMessage(event.target.value)}
              />
            </FormField>
            <FormField label="CTA label">
              <Input
                value={editCta}
                onChange={(event) => setEditCta(event.target.value)}
              />
            </FormField>
            <FormField label="Closing content">
              <Textarea
                rows={3}
                value={editClosing}
                onChange={(event) => setEditClosing(event.target.value)}
              />
            </FormField>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <FormField label="Insert variable">
                <Select
                  value={
                    allowedVariables.includes(variableToInsert)
                      ? variableToInsert
                      : allowedVariables[0]
                  }
                  onChange={(event) => setVariableToInsert(event.target.value)}
                  aria-label="Template variable"
                >
                  {allowedVariables.map((variable) => (
                    <option key={variable} value={variable}>
                      {variable.replaceAll("_", " ")}
                    </option>
                  ))}
                </Select>
              </FormField>
              <div className="flex items-end">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    const variable = allowedVariables.includes(variableToInsert)
                      ? variableToInsert
                      : allowedVariables[0];
                    if (!variable) return;
                    if (!editVariableRefs.includes(variable)) {
                      setEditVariableRefs([...editVariableRefs, variable]);
                    }
                    setEditMessage((current) =>
                      `${current}${current.trim() ? " " : ""}{{${variable}}}`,
                    );
                  }}
                >
                  Add variable
                </Button>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                onClick={() => updateInstanceMutation.mutate()}
                pending={updateInstanceMutation.isPending}
              >
                Save new version
              </Button>
              <Button
                type="button"
                variant="secondary"
                onClick={async () => {
                  const versions = await communicationsApi.listEmailTemplateVersions(
                    store.api,
                    context,
                    selectedInstanceId,
                  );
                  setVersionHistory(versions);
                  setPreviewVersion(versions[0] ?? null);
                }}
              >
                Version history
              </Button>
              <Button
                type="button"
                variant="secondary"
                onClick={async () => {
                  const versions = versionHistory.length
                    ? versionHistory
                    : await communicationsApi.listEmailTemplateVersions(
                        store.api,
                        context,
                        selectedInstanceId,
                      );
                  const previous = versions.find(
                    (version) => version.version_number === (versions[0]?.version_number ?? 1) - 1,
                  );
                  if (!previous) return;
                  await communicationsApi.restoreEmailTemplateVersion(
                    store.api,
                    context,
                    selectedInstanceId,
                    previous.id,
                  );
                  await invalidateInstances();
                }}
              >
                Restore previous version
              </Button>
            </div>
            {versionHistory.length > 0 && (
              <div className="space-y-3 border-t pt-4">
                <p className="text-sm font-medium">Version history</p>
                <div className="flex flex-wrap gap-2">
                  {versionHistory.map((version) => (
                    <Button
                      key={version.id}
                      type="button"
                      variant={
                        previewVersion?.id === version.id ? "primary" : "secondary"
                      }
                      aria-label={`Preview version ${version.version_number}`}
                      onClick={() => setPreviewVersion(version)}
                    >
                      v{version.version_number}
                    </Button>
                  ))}
                </div>
                {previewVersion && (
                  <div className="space-y-2 border p-4">
                    <p className="text-sm font-medium">
                      Preview v{previewVersion.version_number} · {previewVersion.created_at}
                    </p>
                    <p className="text-sm">Subject: {previewVersion.subject}</p>
                    <p className="text-sm">Preheader: {previewVersion.preheader}</p>
                    <p className="whitespace-pre-wrap text-sm">{previewVersion.message}</p>
                    <p className="text-sm font-medium">Changed fields vs current draft</p>
                    <ul className="list-disc space-y-1 pl-5 text-sm">
                      {[
                        { field: "Subject", previous: previewVersion.subject, current: editSubject },
                        {
                          field: "Preheader",
                          previous: previewVersion.preheader,
                          current: editPreheader,
                        },
                        { field: "Message", previous: previewVersion.message, current: editMessage },
                      ]
                        .filter((item) => item.previous !== item.current)
                        .map((item) => (
                          <li key={item.field}>
                            {item.field}: “{item.previous}” → “{item.current}”
                          </li>
                        ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </SettingsCard>
    </div>
  );
}
