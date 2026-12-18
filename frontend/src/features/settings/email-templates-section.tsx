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
  const [previewMode, setPreviewMode] = useState<"desktop" | "mobile" | "text">("desktop");

  const templatesQuery = useQuery({
    queryKey: queryKey(context, "email-templates"),
    queryFn: ({ signal }) =>
      communicationsApi.listEmailTemplates(store.api, context, signal),
    enabled: manage,
  });

  const templates = templatesQuery.data ?? [];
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

              <div className="divide-y border rounded-md">
                {filtered.map((template) => {
                  const label =
                    template.label ??
                    template.template_key.replaceAll("_", " ").replace(/\b\w/g, (c) =>
                      c.toUpperCase(),
                    );
                  return (
                    <button
                      type="button"
                      key={template.template_key}
                      className="w-full min-h-14 px-4 py-3 text-left hover:bg-muted"
                      onClick={() => selectTemplate(template)}
                      disabled={!template.supported && template.centrally_controlled}
                    >
                      <div className="flex items-center justify-between gap-3">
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
                    </button>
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
                      variant={previewMode === "text" ? "primary" : "secondary"}
                      onClick={() => setPreviewMode("text")}
                    >
                      Plain text
                    </Button>
                  </div>

                  {preview && previewMode === "text" ? (
                    <pre className="whitespace-pre-wrap rounded-md border p-4 text-sm">
                      {preview.text_body}
                    </pre>
                  ) : preview ? (
                    <iframe
                      title="Email template preview"
                      sandbox=""
                      srcDoc={preview.html_body}
                      className={`block w-full border rounded-md bg-white ${
                        previewMode === "mobile" ? "max-w-xs min-h-96" : "max-w-xl min-h-96"
                      }`}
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
    </div>
  );
}
