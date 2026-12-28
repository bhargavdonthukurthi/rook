import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Badge,
  EmailPreview,
  LoadingState,
  RowActions,
  ConfirmDialog,
  Button,
  FormField,
  InlineAlert,
  Input,
  SearchBar,
  Select,
  Textarea,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "../../design-system";
import { SettingsCard } from "../../layouts";
import { UnsavedChangesGuard } from "../../layouts/unsaved-changes";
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
  const [libraryView, setLibraryView] = useState("organization");
  const [discardAction, setDiscardAction] = useState<(() => void) | null>(null);
  const [legacyBaseline, setLegacyBaseline] = useState("");
  const [legacyNotice, setLegacyNotice] = useState(false);
  const [instanceBaseline, setInstanceBaseline] = useState("");
  const legacySaveSnapshot = useRef("");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [subject, setSubject] = useState("");
  const [preheader, setPreheader] = useState("");
  const [message, setMessage] = useState("");
  const [preview, setPreview] = useState<EmailTemplatePreview | null>(null);
  const previewIdentity = useRef(0);
  const [actionError, setActionError] = useState<string | null>(null);
  const [deleteId, setDeleteId] = useState<number | null>(null);
  const [instanceSearch, setInstanceSearch] = useState("");
  const [instanceStatus, setInstanceStatus] = useState("active");
  const [editVersionId, setEditVersionId] = useState<number | null | undefined>(null);
  const [editVersion, setEditVersion] = useState<number | null | undefined>(null);
  const [instancePreview, setInstancePreview] = useState<EmailTemplatePreview | null>(null);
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
    await queryClient.invalidateQueries({ queryKey: queryKey(context, "email-composer-template-instances") });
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

  const legacySignature = JSON.stringify([subject, preheader, message]);
  const legacyDirty = Boolean(selected && !selected.centrally_controlled && legacyBaseline !== legacySignature);
  const instanceSignature = JSON.stringify([editName, editDescription, editSubject, editPreheader, editMessage, editCta, editClosing, editVariableRefs]);
  const instanceDirty = Boolean(selectedInstanceId && instanceBaseline !== instanceSignature);
  function requestReplacement(action: () => void, dirty: boolean) {
    if (dirty) setDiscardAction(() => action);
    else action();
  }
  function instanceContent(instance: NonNullable<typeof selectedInstance>) {
    return JSON.stringify([instance.name, instance.description, instance.subject ?? "", instance.preheader ?? "", instance.message ?? "", instance.cta_label ?? "", instance.closing_content ?? "", instance.variable_refs_json ?? []]);
  }
  function selectTemplate(template: EmailTemplate) {
    previewIdentity.current += 1;
    setSelectedKey(template.template_key);
    setLegacyNotice(false);
    setSubject(template.subject_template);
    setPreheader(template.preheader_template);
    setMessage(template.message_template);
    setLegacyBaseline(JSON.stringify([template.subject_template, template.preheader_template, template.message_template]));
    setPreview(null);
  }

  const previewMutation = useMutation({
    mutationFn: (identity: number) => {
      void identity;
      return selected
        ? communicationsApi.previewEmailTemplate(store.api, context, selected.template_key, {
            variables: sampleVariables,
            ...(subject ? { subject_template: subject } : {}),
            ...(preheader ? { preheader_template: preheader } : {}),
            ...(message ? { message_template: message } : {}),
          })
        : Promise.reject(new Error("Select a template"));
    },
    onSuccess: (result, identity) => { if (previewIdentity.current === identity) setPreview(result); },
  });

  const saveMutation = useMutation({
    onMutate: () => { legacySaveSnapshot.current = legacySignature; },
    mutationFn: () =>
      selected
        ? communicationsApi.updateEmailTemplate(store.api, context, selected.template_key, {
            subject_template: subject,
            preheader_template: preheader,
            message_template: message,
          })
        : Promise.reject(new Error("Select a template")),
    onSuccess: async () => {
      setLegacyBaseline(legacySaveSnapshot.current);
      setLegacyNotice(true);
      await queryClient.invalidateQueries({ queryKey: queryKey(context, "email-templates") });
      await queryClient.invalidateQueries({ queryKey: queryKey(context, "email-composer-templates") });
    },
  });

  const restoreMutation = useMutation({
    mutationFn: async () => {
      if (!selected) throw new Error("Select a template");
      await communicationsApi.restoreEmailTemplate(store.api, context, selected.template_key);
      const refreshed = await communicationsApi.listEmailTemplates(store.api, context);
      return { templates: refreshed, restored: refreshed.find((template) => template.template_key === selected.template_key) };
    },
    onSuccess: async ({ templates: refreshed, restored }) => {
      queryClient.setQueryData(queryKey(context, "email-templates"), refreshed);
      if (restored) selectTemplate(restored);
      setLegacyNotice(true);
      await queryClient.invalidateQueries({ queryKey: queryKey(context, "email-composer-templates") });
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
    onSuccess: async (instance) => {
      setNewName("");
      await invalidateInstances();
      editInstance(instance);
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
              expected_version: editVersion ?? undefined,
            },
          )
        : Promise.reject(new Error("Select a template")),
    onSuccess: async (instance) => {
      setEditVersion(instance.version_number);
      setEditVersionId(instance.current_version_id);
      setInstanceBaseline(instanceContent(instance));
      await invalidateInstances();
    },
  });

  const instanceAction = useMutation({
    mutationFn: async (action: () => Promise<unknown>) => action(),
    onMutate: () => setActionError(null),
    onSuccess: async () => { await invalidateInstances(); },
    onError: () => setActionError("The template action could not be completed. Your edits are preserved. Try again."),
  });
  const instancePreviewMutation = useMutation({
    mutationFn: (identity: number) => {
      void identity;
      return communicationsApi.previewEmailTemplate(
      store.api, context, `instance:${selectedInstanceId}`, {
        variables: sampleVariables,
        subject_template: editSubject,
        preheader_template: editPreheader,
        message_template: editMessage,
        cta_label: editCta,
        closing_content: editClosing,
        expected_template_version: editVersionId ?? undefined,
      },
    );
    },
    onSuccess: (result, identity) => { if (previewIdentity.current === identity) setInstancePreview(result); },
  });
  function editInstance(instance: NonNullable<typeof selectedInstance>) {
    previewIdentity.current += 1;
    updateInstanceMutation.reset();
    instancePreviewMutation.reset();
    setActionError(null);
    setSelectedInstanceId(instance.id);
    setInstanceBaseline(instanceContent(instance));
    setEditVersion(instance.version_number);
    setEditVersionId(instance.current_version_id);
    setEditName(instance.name);
    setEditDescription(instance.description);
    setEditSubject(instance.subject ?? "");
    setEditPreheader(instance.preheader ?? "");
    setEditMessage(instance.message ?? "");
    setEditCta(instance.cta_label ?? "");
    setEditClosing(instance.closing_content ?? "");
    setEditVariableRefs(instance.variable_refs_json ?? []);
    setVersionHistory([]);
    setPreviewVersion(null);
    setInstancePreview(null);
  }

  if (!manage) return null;

  return (
    <div className="settings-section-stack">
      <UnsavedChangesGuard unsaved={legacyDirty || instanceDirty || Boolean(newName.trim())} />
      <Tabs value={libraryView} onValueChange={setLibraryView}>
        <TabsList label="Email template library">
          <TabsTrigger value="organization">Organization templates</TabsTrigger>
          <TabsTrigger value="builtin">Built-in messages</TabsTrigger>
        </TabsList>
        <TabsContent value="builtin">
      <SettingsCard
        settingId="email-templates"
        title="Email Templates"
        description="Built-in messages by purpose. Unavailable purposes have no delivery workflow; security content is protected."
      >
        {(saveMutation.isError || restoreMutation.isError) && <InlineAlert tone="error">Could not save the template change. Your edits are preserved.</InlineAlert>}
        {legacyNotice && !legacyDirty && <InlineAlert tone="success">Template updated.</InlineAlert>}
        {templatesQuery.isLoading ? <LoadingState label="Loading email templates" /> : templatesQuery.isError ? (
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
                      className="w-full min-h-14 px-4 py-3 flex-col items-stretch justify-start text-left"
                      aria-pressed={selectedKey === template.template_key}
                      onClick={() => requestReplacement(() => selectTemplate(template), legacyDirty)}
                      disabled={saveMutation.isPending || restoreMutation.isPending || (!template.supported && template.centrally_controlled)}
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
                          onChange={(event) => { previewIdentity.current += 1; setSubject(event.target.value); setPreview(null); }}
                          disabled={!selected.supported || saveMutation.isPending || restoreMutation.isPending}
                        />
                      </FormField>
                      <FormField label="Preheader">
                        <Input
                          value={preheader}
                          onChange={(event) => { previewIdentity.current += 1; setPreheader(event.target.value); setPreview(null); }}
                          disabled={!selected.supported || saveMutation.isPending || restoreMutation.isPending}
                        />
                      </FormField>
                      <FormField label="Message">
                        <Textarea
                          rows={5}
                          value={message}
                          onChange={(event) => { previewIdentity.current += 1; setMessage(event.target.value); setPreview(null); }}
                          disabled={!selected.supported || saveMutation.isPending || restoreMutation.isPending}
                        />
                      </FormField>
                      <details className="record-disclosure">
                        <summary>Available variables</summary>
                        <div className="flex flex-wrap gap-2 text-xs">{(variablesByPurpose[selected.purpose] ?? variablesByPurpose.general ?? []).map((variable) => <code key={variable}>{`{{${variable}}}`}</code>)}</div>
                      </details>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          onClick={() => previewMutation.mutate(previewIdentity.current)}
                          pending={previewMutation.isPending}
                        >
                          Preview
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          onClick={() => saveMutation.mutate()}
                          pending={saveMutation.isPending}
                          disabled={!selected.supported || saveMutation.isPending || restoreMutation.isPending}
                        >
                          Save override
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          onClick={() => requestReplacement(() => restoreMutation.mutate(), legacyDirty)}
                          pending={restoreMutation.isPending}
                          disabled={!selected.has_override}
                        >
                          Restore default
                        </Button>
                      </div>
                    </>
                  )}

                  {selected.centrally_controlled && selected.supported && <Button type="button" variant="secondary" onClick={() => previewMutation.mutate(previewIdentity.current)} pending={previewMutation.isPending}>Preview protected template</Button>}
                  <EmailPreview preview={preview ?? undefined} pending={previewMutation.isPending} error={previewMutation.isError} onRetry={() => previewMutation.mutate(previewIdentity.current)} note="Template library previews use example data. Compose from a record to use its actual details." />
                </>
              )}
            </div>
          </div>
        )}
      </SettingsCard>
        </TabsContent>
        <TabsContent value="organization">
      <SettingsCard
        settingId="email-template-instances"
        title="Organization templates"
        description="Reusable messages for your business. Choose a default for each purpose or keep alternatives for individual sends."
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
            onClick={() => requestReplacement(() => createInstanceMutation.mutate(), instanceDirty)}
            pending={createInstanceMutation.isPending}
            disabled={!newName.trim() || updateInstanceMutation.isPending || instanceAction.isPending}
          >
            Create template
          </Button>
        </div>
        {(createInstanceMutation.isError || updateInstanceMutation.isError) && <InlineAlert tone="error">Could not save the template. Your edits are preserved; review the current version before retrying.</InlineAlert>}
        {actionError && <InlineAlert tone="error">{actionError}</InlineAlert>}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <SearchBar label="Search organization templates" value={instanceSearch} onValueChange={setInstanceSearch} />
          <Select aria-label="Template status" value={instanceStatus} onChange={(event) => setInstanceStatus(event.target.value)}>
            <option value="active">Active templates</option>
            <option value="archived">Archived templates</option>
            <option value="all">All templates</option>
          </Select>
        </div>
        {instancesQuery.isLoading ? <LoadingState label="Loading organization templates" /> : instancesQuery.isError ? (
          <InlineAlert tone="error">Could not load custom template instances.</InlineAlert>
        ) : (
          <div className="divide-y border">
            {(instancesQuery.data ?? []).filter((instance) =>
              (instanceStatus === "all" || instance.status === instanceStatus) &&
              `${instance.name} ${instance.description} ${instance.purpose}`.toLowerCase().includes(instanceSearch.trim().toLowerCase()),
            ).map((instance) => (
              <div key={instance.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="font-medium wrap-anywhere">{instance.name}</p>
                  {instance.description && <p className="text-sm text-secondary wrap-anywhere">{instance.description}</p>}
                  <div className="flex flex-wrap gap-2 items-center text-xs text-secondary">
                    <span>{instance.purpose.replaceAll("_", " ")} · Version {instance.version_number ?? 1}</span>
                    {instance.is_default === 1 && <Badge tone="info">Default</Badge>}
                    {instance.is_system === 1 && <Badge tone="neutral">System</Badge>}
                    {instance.status !== "active" && <Badge tone="neutral">Archived</Badge>}
                  </div>
                </div>
                {!instance.is_system && <RowActions subject={instance.name}
                  primary={{ label: "Edit", disabled: instanceAction.isPending || updateInstanceMutation.isPending || createInstanceMutation.isPending, onSelect: () => requestReplacement(() => editInstance(instance), instanceDirty) }}
                  items={[
                    { label: "Duplicate", disabled: instanceAction.isPending, onSelect: () => instanceAction.mutate(() => communicationsApi.duplicateEmailTemplateInstance(store.api, context, instance.id, `${instance.name} Copy`)) },
                    ...(instance.status === "active" ? [
                      { label: "Set as default", disabled: instance.is_default === 1 || instanceAction.isPending, onSelect: () => instanceAction.mutate(() => communicationsApi.setEmailTemplateDefault(store.api, context, instance.id)) },
                      { label: "Archive", disabled: instanceAction.isPending, onSelect: () => instanceAction.mutate(() => communicationsApi.archiveEmailTemplateInstance(store.api, context, instance.id)) },
                    ] : [
                      { label: "Restore", disabled: instanceAction.isPending, onSelect: () => instanceAction.mutate(() => communicationsApi.restoreEmailTemplateInstance(store.api, context, instance.id)) },
                      { label: "Delete", destructive: true, disabled: instanceAction.isPending, onSelect: () => setDeleteId(instance.id) },
                    ]),
                  ]}
                />}
              </div>
            ))}
            {!(instancesQuery.data ?? []).some((instance) =>
              (instanceStatus === "all" || instance.status === instanceStatus) &&
              `${instance.name} ${instance.description} ${instance.purpose}`.toLowerCase().includes(instanceSearch.trim().toLowerCase()),
            ) && <p className="p-4 text-sm text-secondary">{instanceSearch ? "No templates match this search." : "No templates in this view. Create a template above or choose another status."}</p>}
          </div>
        )}
        {selectedInstanceId && selectedInstance && !selectedInstance.is_system && (
          <div className="space-y-4 border-t pt-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3>{editName || "Edit template"}</h3>
              <Button type="button" variant="ghost" size="sm" disabled={updateInstanceMutation.isPending || instanceAction.isPending} onClick={() => requestReplacement(() => { setSelectedInstanceId(null); setInstancePreview(null); }, instanceDirty)}>Close editor</Button>
            </div>
            {selectedInstance.version_number !== editVersion && <InlineAlert tone="warning" action={<Button type="button" variant="secondary" size="sm" onClick={() => requestReplacement(() => editInstance(selectedInstance), instanceDirty)}>Load current version</Button>}>This template has a newer version. Your edits are preserved; load the current version before saving.</InlineAlert>}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
            <div className="space-y-4 min-w-0">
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
                onChange={(event) => { previewIdentity.current += 1; setEditSubject(event.target.value); setInstancePreview(null); }}
              />
            </FormField>
            <FormField label="Template preheader">
              <Input
                value={editPreheader}
                onChange={(event) => { previewIdentity.current += 1; setEditPreheader(event.target.value); setInstancePreview(null); }}
              />
            </FormField>
            <FormField label="Template message">
              <Textarea
                rows={5}
                value={editMessage}
                onChange={(event) => { previewIdentity.current += 1; setEditMessage(event.target.value); setInstancePreview(null); }}
              />
            </FormField>
            <FormField label="CTA label">
              <Input
                value={editCta}
                onChange={(event) => { previewIdentity.current += 1; setEditCta(event.target.value); setInstancePreview(null); }}
              />
            </FormField>
            <FormField label="Closing content">
              <Textarea
                rows={3}
                value={editClosing}
                onChange={(event) => { previewIdentity.current += 1; setEditClosing(event.target.value); setInstancePreview(null); }}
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
                    previewIdentity.current += 1;
                    setInstancePreview(null);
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
              <Button type="button" variant="secondary" pending={instancePreviewMutation.isPending} onClick={() => instancePreviewMutation.mutate(previewIdentity.current)}>Preview message</Button>
              <Button
                type="button"
                onClick={() => updateInstanceMutation.mutate()}
                pending={updateInstanceMutation.isPending}
                disabled={!instanceDirty || !editName.trim() || !editSubject.trim() || selectedInstance.version_number !== editVersion || instanceAction.isPending}
              >
                Save new version
              </Button>
              <Button
                type="button"
                variant="secondary"
                disabled={instanceAction.isPending}
                onClick={() => instanceAction.mutate(async () => {
                  const versions = await communicationsApi.listEmailTemplateVersions(
                    store.api,
                    context,
                    selectedInstanceId,
                  );
                  setVersionHistory(versions);
                  setPreviewVersion(versions[0] ?? null);
                })}
              >
                Version history
              </Button>
              <Button
                type="button"
                variant="secondary"
                disabled={instanceAction.isPending || updateInstanceMutation.isPending}
                onClick={() => requestReplacement(() => instanceAction.mutate(async () => {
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
                  const restored = await communicationsApi.restoreEmailTemplateVersion(
                    store.api,
                    context,
                    selectedInstanceId,
                    previous.id,
                  );
                  editInstance(restored);
                }), instanceDirty)}
              >
                Restore previous version
              </Button>
            </div>
            </div>
            <EmailPreview preview={instancePreview ?? undefined} pending={instancePreviewMutation.isPending} error={instancePreviewMutation.isError} onRetry={() => instancePreviewMutation.mutate(previewIdentity.current)} note="Example data rendered with this template's subject, preheader, message, button label and closing content." />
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
                    <p className="text-sm">Button label: {previewVersion.cta_label || "Default"}</p>
                    {previewVersion.closing_content && <p className="whitespace-pre-wrap text-sm">{previewVersion.closing_content}</p>}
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
                        { field: "Button label", previous: previewVersion.cta_label, current: editCta },
                        { field: "Closing", previous: previewVersion.closing_content, current: editClosing },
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
        </TabsContent>
      </Tabs>
      <ConfirmDialog open={discardAction !== null} title="Discard unsaved edits?" description="Opening another template or restoring a version replaces the current editor contents." confirmLabel="Discard edits" onOpenChange={(open) => { if (!open) setDiscardAction(null); }} onConfirm={() => { const action = discardAction; setDiscardAction(null); action?.(); }} />
      <ConfirmDialog open={deleteId !== null} title="Delete template?" description="Permanently delete this archived template. The server protects templates referenced by delivery history." confirmLabel="Delete template" destructive onOpenChange={(open) => { if (!open) setDeleteId(null); }} onConfirm={() => { if (deleteId) instanceAction.mutate(() => communicationsApi.deleteEmailTemplateInstance(store.api, context, deleteId)); setDeleteId(null); }} />
    </div>
  );
}
