import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import { orgPath } from "./organizations";

export const emailProviderModeSchema = z.enum(["platform", "resend", "smtp"]);
export type EmailProviderMode = z.infer<typeof emailProviderModeSchema>;

export const smtpEncryptionSchema = z.enum(["starttls", "smtps", "none"]);
export type SmtpEncryption = z.infer<typeof smtpEncryptionSchema>;

export const emailTemplateSchema = z.object({
  template_key: z.string(),
  category: z.string(),
  purpose: z.string(),
  supported: z.boolean(),
  centrally_controlled: z.boolean(),
  has_override: z.boolean(),
  version: z.number().int(),
  subject_template: z.string(),
  preheader_template: z.string(),
  message_template: z.string(),
  label: z.string().optional(),
});
export type EmailTemplate = z.infer<typeof emailTemplateSchema>;

export const emailTemplatePreviewSchema = z.object({
  subject: z.string(),
  preheader: z.string(),
  text_body: z.string(),
  html_body: z.string(),
  template_version: z.number().int().nullish(),
  effective_template: z.string().optional(),
  template_name: z.string().optional(),
  editor_content: z.object({ subject: z.string(), preheader: z.string(), message: z.string() }).optional(),
  sender: z.object({ from_name: z.string(), from_email: z.string(), reply_to: z.string().nullish(), config_version: z.number().int() }).optional(),
  attachments: z.array(z.object({ filename: z.string(), reference_matches: z.boolean() })).optional(),
  link: z.object({ state: z.enum(["excluded", "existing", "planned"]), settings: z.record(z.string(), z.unknown()).nullish() }).optional(),
  reference_assigned: z.boolean().optional(),
  document_version: z.string().nullish(),
  planned_link: z.string().nullish(),
});
export type EmailTemplatePreview = z.infer<typeof emailTemplatePreviewSchema>;

export const emailTemplateInstanceSchema = z.object({
  id: z.number().int(),
  org_id: z.number().int(),
  name: z.string(),
  description: z.string(),
  purpose: z.string(),
  category: z.string(),
  compatible_document_types_json: z
    .union([z.string(), z.array(z.string())])
    .default([])
    .transform((val) => {
      if (Array.isArray(val)) return val;
      try {
        const parsed = JSON.parse(val);
        return Array.isArray(parsed) ? (parsed as string[]) : [];
      } catch {
        return [];
      }
    }),
  system_template_key: z.string().nullish(),
  status: z.string(),
  is_system: z.number().int(),
  current_version_id: z.number().int().nullish(),
  version_number: z.number().int().nullish(),
  subject: z.string().nullish(),
  preheader: z.string().nullish(),
  message: z.string().nullish(),
  cta_label: z.string().nullish(),
  closing_content: z.string().nullish(),
  variable_refs_json: z
    .union([z.string(), z.array(z.string())])
    .nullish()
    .transform((val) => {
      if (!val) return [];
      if (Array.isArray(val)) return val;
      try {
        const parsed = JSON.parse(val);
        return Array.isArray(parsed) ? (parsed as string[]) : [];
      } catch {
        return [];
      }
    }),
  is_default: z.number().int().nullish(),
});
export type EmailTemplateInstance = z.infer<typeof emailTemplateInstanceSchema>;

export const emailTemplateVersionSchema = z.object({
  id: z.number().int(),
  version_number: z.number().int(),
  subject: z.string(),
  preheader: z.string(),
  message: z.string(),
  cta_label: z.string(),
  closing_content: z.string(),
  variable_refs_json: z
    .union([z.string(), z.array(z.string())])
    .default([])
    .transform((val) => {
      if (Array.isArray(val)) return val;
      try {
        const parsed = JSON.parse(val);
        return Array.isArray(parsed) ? (parsed as string[]) : [];
      } catch {
        return [];
      }
    }),
  created_by_user_id: z.number().int().nullish(),
  created_at: z.string(),
});
export type EmailTemplateVersion = z.infer<typeof emailTemplateVersionSchema>;

export const emailSettingsSchema = z.object({
  mode: emailProviderModeSchema.default("platform"),
  from_name: z.string().default(""),
  from_email: z.string().default(""),
  reply_to: z.string().default(""),
  has_resend_api_key: z.boolean().default(false),
  smtp_host: z.string().default(""),
  smtp_port: z.number().int().default(587),
  smtp_username: z.string().default(""),
  smtp_use_tls: z.boolean().default(true),
  smtp_encryption: smtpEncryptionSchema.default("starttls"),
  has_smtp_password: z.boolean().default(false),
  platform_from_email: z.string().default(""),
  platform_configured: z.boolean().default(false),
  provider_configured: z.boolean().default(false),
  provider_verified: z.boolean().default(false),
  config_version: z.number().int().default(0),
  last_test_sent_at: z.string().nullish(),
  last_test_error: z.string().nullish(),
  purpose_senders: z.record(z.string(), z.object({
    from_email: z.string().optional(),
    reply_to: z.string().optional(),
  }).passthrough()).default({}),
});
export type EmailSettings = z.infer<typeof emailSettingsSchema>;

export const saveEmailSettingsSchema = z.object({
  mode: emailProviderModeSchema.default("platform"),
  from_name: z.string().default(""),
  from_email: z.string().default(""),
  reply_to: z.string().default(""),
  resend_api_key: z.string().optional(),
  clear_resend_api_key: z.boolean().optional(),
  smtp_host: z.string().default(""),
  smtp_port: z.number().int().default(587),
  smtp_username: z.string().default(""),
  smtp_password: z.string().optional(),
  clear_smtp_password: z.boolean().optional(),
  smtp_use_tls: z.boolean().default(true),
  smtp_encryption: smtpEncryptionSchema.optional(),
  reset_to_platform: z.boolean().optional(),
  purpose_senders: z.record(z.string(), z.object({
    from_email: z.string().optional(),
    reply_to: z.string().optional(),
  })).optional(),
});
export type SaveEmailSettingsPayload = z.infer<typeof saveEmailSettingsSchema>;

export const testEmailResultSchema = z.object({
  ok: z.boolean(),
  provider: z.string(),
  from_email: z.string(),
  sent_at: z.string(),
  provider_message_id: z.string().nullish(),
});
export type TestEmailResult = z.infer<typeof testEmailResultSchema>;

export const emailDeliverySchema = z.object({
  id: z.number().int(),
  document_id: z.number().int().nullish(),
  recipient_email: z.string(),
  subject: z.string(),
  provider: z.string(),
  provider_message_id: z.string().nullish(),
  status: z.string(),
  error_message: z.string().nullish(),
  sent_at: z.string().nullish(),
  created_at: z.string(),
});
export type EmailDelivery = z.infer<typeof emailDeliverySchema>;

export const followUpSchema = z.object({
  id: z.number().int(),
  document_id: z.number().int(),
  channel: z.string(),
  note: z.string(),
  actor_name: z.string().default("System"),
  created_at: z.string(),
});
export type DocumentFollowUp = z.infer<typeof followUpSchema>;

export const portalPermissionsSchema = z.object({
  can_accept: z.boolean().default(true),
  can_decline: z.boolean().default(true),
  can_request_changes: z.boolean().default(true),
  can_download_pdf: z.boolean().default(true),
});
export type PortalPermissions = z.infer<typeof portalPermissionsSchema>;

export const quoteResponseSchema = z.object({
  id: z.number().int().optional(),
  document_id: z.number().int().optional(),
  decision: z.string(),
  responder_name: z.string(),
  responder_email: z.string().default(""),
  reason: z.string().default(""),
  revision_number: z.number().int().default(1),
  approval_round: z.number().int().default(1),
  receipt_number: z.string().nullish(),
  otp_verified: z
    .union([z.boolean(), z.number()])
    .optional()
    .transform((v) => v === true || v === 1),
  responded_at: z.string(),
});
export type QuoteResponseRow = z.infer<typeof quoteResponseSchema>;

export const documentTimelineSchema = z.object({
  deliveries: z.array(emailDeliverySchema).default([]),
  has_sent_email: z.boolean().optional(),
  follow_ups: z.array(followUpSchema).default([]),
  quote_responses: z.array(quoteResponseSchema).default([]),
});
export type DocumentTimeline = z.infer<typeof documentTimelineSchema>;

export const shareLinkSchema = z.object({
  id: z.number().int(),
  entity_type: z.string(),
  entity_id: z.number().int(),
  entity_label: z.string().nullish(),
  allow_payment: z
    .union([z.boolean(), z.number(), z.null()])
    .optional()
    .transform((v) => v === true || v === 1),
  quote_family_id: z.number().int().nullish(),
  portal_permissions_json: z.unknown()
    .transform((v): Record<string, unknown> | null => {
      if (!v) return null;
      if (typeof v === "string") {
        try {
          const parsed: unknown = JSON.parse(v);
          return parsed && typeof parsed === "object" && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : null;
        } catch {
          return null;
        }
      }
      return typeof v === "object" && !Array.isArray(v)
        ? v as Record<string, unknown> : null;
    }),
  portal_permissions_raw: z.string().nullish(),
  require_otp: z.unknown().transform((v) => v === true || v === 1),
  otp_settings_valid: z.union([z.boolean(), z.number()]).optional()
    .transform((v) => v === undefined || v === true || v === 1),
  allowed_email: z.string().nullish(),
  expires_at: z.string().nullish(),
  last_viewed_at: z.string().nullish(),
  revoked_at: z.string().nullish(),
  created_at: z.string(),
  published_context: z
    .object({
      available: z.boolean(),
      published_document_id: z.number().int().nullish(),
      published_reference: z.string().nullish(),
      published_revision_number: z.number().int().nullish(),
      published_status: z.string().nullish(),
      has_newer_draft: z.boolean().optional(),
      has_newer_pending_approval: z.boolean().optional(),
      newer_revision_number: z.number().int().nullish(),
      unavailable_reason: z.string().nullish(),
    })
    .nullish(),
});
export type ShareLinkRow = z.infer<typeof shareLinkSchema>;

export const createdShareLinkSchema = z.object({
  id: z.number().int(),
  entity_type: z.string(),
  entity_id: z.number().int(),
  allow_payment: z.boolean(),
  expires_at: z.string().nullish(),
  portal_path: z.string(),
  portal_url: z.string(),
});
export type CreatedShareLink = z.infer<typeof createdShareLinkSchema>;

export const portalPaymentSchema = z.object({
  id: z.number().int().optional(),
  invoice_id: z.number().int().optional(),
  invoice_reference: z.string().nullish(),
  amount_minor: z.number().int().default(0),
  payment_date: z.string().default(""),
  method: z.string().default(""),
  notes: z.string().default(""),
  currency: z.string().optional(),
});
export type PortalPaymentRow = z.infer<typeof portalPaymentSchema>;

export const portalCurrencyTotalSchema = z.object({
  currency: z.string(),
  invoiced_minor: z.number().int().default(0),
  credited_minor: z.number().int().default(0),
  paid_minor: z.number().int().default(0),
  retention_held_minor: z.number().int().default(0),
  balance_due_minor: z.number().int().default(0),
  open_count: z.number().int().default(0),
  overdue_count: z.number().int().default(0),
});
export type PortalCurrencyTotal = z.infer<typeof portalCurrencyTotalSchema>;

export const publicPortalSchema = z.object({
  entity_type: z.string(),
  otp_required: z.boolean().default(false),
  otp_verified: z.boolean().default(true),
  allowed_email_hint: z.string().nullish(),
  portal_permissions: portalPermissionsSchema.default({
    can_accept: true,
    can_decline: true,
    can_request_changes: true,
    can_download_pdf: true,
  }),
  allow_payment: z.boolean().default(false),
  expires_at: z.string().nullish(),
  stripe_enabled: z.boolean().default(false),
  organization: z.record(z.string(), z.unknown()),
  document: z.record(z.string(), z.unknown()).optional(),
  company_snapshot_available: z.boolean().optional(),
  client_tax_id: z.string().nullish(),
  paid_minor: z.number().int().optional(),
  credited_minor: z.number().int().optional(),
  payments: z.array(portalPaymentSchema).optional(),
  quote_responses: z.array(quoteResponseSchema).optional(),
  client: z.record(z.string(), z.unknown()).optional(),
  documents: z.array(z.record(z.string(), z.unknown())).optional(),
  documents_truncated: z.boolean().default(false),
  payments_truncated: z.boolean().default(false),
  currency_totals: z.array(portalCurrencyTotalSchema).optional(),
  advance_totals: z.array(z.object({ currency: z.string(), available_minor: z.number().int().safe().nonnegative() })).optional(),
  entries: z.array(z.record(z.string(), z.unknown())).optional(),
});
export type PublicPortalData = z.infer<typeof publicPortalSchema>;

export const communicationsApi = {
  getEmailSettings: (
    api: ApiClient,
    context: RequestContext,
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/email-settings`, {
      context,
      signal,
      schema: emailSettingsSchema,
    }),

  saveEmailSettings: (
    api: ApiClient,
    context: RequestContext,
    body: SaveEmailSettingsPayload,
  ) =>
    api.request(`${orgPath(context)}/email-settings`, {
      context,
      method: "PUT",
      body,
      schema: emailSettingsSchema,
    }),

  testEmailSettings: (
    api: ApiClient,
    context: RequestContext,
    recipientEmail: string,
  ) =>
    api.request(`${orgPath(context)}/email-settings/test`, {
      context,
      method: "POST",
      body: { recipient_email: recipientEmail },
      schema: testEmailResultSchema,
    }),

  listEmailTemplates: (
    api: ApiClient,
    context: RequestContext,
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/email-templates`, {
      context,
      signal,
      schema: z.array(emailTemplateSchema),
    }),

  updateEmailTemplate: (
    api: ApiClient,
    context: RequestContext,
    templateKey: string,
    body: {
      subject_template: string;
      preheader_template: string;
      message_template: string;
    },
  ) =>
    api.request(`${orgPath(context)}/email-templates/${encodeURIComponent(templateKey)}`, {
      context,
      method: "PUT",
      body,
      schema: z.record(z.string(), z.unknown()),
    }),

  restoreEmailTemplate: (
    api: ApiClient,
    context: RequestContext,
    templateKey: string,
  ) =>
    api.request(`${orgPath(context)}/email-templates/${encodeURIComponent(templateKey)}`, {
      context,
      method: "POST",
      body: {},
      schema: z.record(z.string(), z.unknown()),
    }),

  previewEmailTemplate: (
    api: ApiClient,
    context: RequestContext,
    templateKey: string,
    body: {
      variables?: Record<string, unknown>;
      subject_template?: string;
      preheader_template?: string;
      message_template?: string;
      document_id?: number;
      statement_client_id?: number;
      recipient_email?: string;
      include_portal_link?: boolean;
      allow_payment?: boolean;
      expected_template_version?: number;
      cta_label?: string;
      closing_content?: string;
    },
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/email-templates/${encodeURIComponent(templateKey)}/preview`, {
      context,
      signal,
      method: "POST",
      body,
      schema: emailTemplatePreviewSchema,
    }),

  listEmailTemplateInstances: (
    api: ApiClient,
    context: RequestContext,
  ) =>
    api.request(`${orgPath(context)}/email-template-instances`, {
      context,
      schema: z.array(emailTemplateInstanceSchema),
    }),

  createEmailTemplateInstance: (
    api: ApiClient,
    context: RequestContext,
    body: {
      name: string;
      description?: string;
      purpose: string;
      compatible_document_types?: string[];
      subject: string;
      preheader: string;
      message: string;
      cta_label?: string;
      closing_content?: string;
      variable_refs?: string[];
    },
  ) =>
    api.request(`${orgPath(context)}/email-template-instances`, {
      context,
      method: "POST",
      body,
      schema: emailTemplateInstanceSchema,
    }),

  updateEmailTemplateInstance: (
    api: ApiClient,
    context: RequestContext,
    templateId: number,
    body: {
      name?: string;
      description?: string;
      subject?: string;
      preheader?: string;
      message?: string;
      cta_label?: string;
      closing_content?: string;
      variable_refs?: string[];
      expected_version?: number;
    },
  ) =>
    api.request(`${orgPath(context)}/email-template-instances/${templateId}`, {
      context,
      method: "PUT",
      body,
      schema: emailTemplateInstanceSchema,
    }),

  duplicateEmailTemplateInstance: (
    api: ApiClient,
    context: RequestContext,
    templateId: number,
    name: string,
  ) =>
    api.request(`${orgPath(context)}/email-template-instances/${templateId}/duplicate`, {
      context,
      method: "POST",
      body: { name },
      schema: emailTemplateInstanceSchema,
    }),

  archiveEmailTemplateInstance: (
    api: ApiClient,
    context: RequestContext,
    templateId: number,
  ) =>
    api.request(`${orgPath(context)}/email-template-instances/${templateId}/archive`, {
      context,
      method: "POST",
      body: {},
      schema: emailTemplateInstanceSchema,
    }),

  restoreEmailTemplateInstance: (
    api: ApiClient,
    context: RequestContext,
    templateId: number,
  ) =>
    api.request(`${orgPath(context)}/email-template-instances/${templateId}/restore`, {
      context,
      method: "POST",
      body: {},
      schema: emailTemplateInstanceSchema,
    }),

  deleteEmailTemplateInstance: (
    api: ApiClient,
    context: RequestContext,
    templateId: number,
  ) =>
    api.request(`${orgPath(context)}/email-template-instances/${templateId}`, {
      context,
      method: "DELETE",
      schema: z.record(z.string(), z.unknown()),
    }),

  setEmailTemplateDefault: (
    api: ApiClient,
    context: RequestContext,
    templateId: number,
  ) =>
    api.request(`${orgPath(context)}/email-template-instances/${templateId}/default`, {
      context,
      method: "POST",
      body: { template_id: templateId },
      schema: z.record(z.string(), z.unknown()),
    }),

  listEmailTemplateVersions: (
    api: ApiClient,
    context: RequestContext,
    templateId: number,
  ) =>
    api.request(`${orgPath(context)}/email-template-instances/${templateId}/versions`, {
      context,
      schema: z.array(emailTemplateVersionSchema),
    }),

  restoreEmailTemplateVersion: (
    api: ApiClient,
    context: RequestContext,
    templateId: number,
    versionId: number,
  ) =>
    api.request(
      `${orgPath(context)}/email-template-instances/${templateId}/versions/${versionId}/restore`,
      {
        context,
        method: "POST",
        body: {},
        schema: emailTemplateInstanceSchema,
      },
    ),

  getDocumentTimeline: (
    api: ApiClient,
    context: RequestContext,
    documentId: number,
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/documents/${documentId}/deliveries`, {
      context,
      signal,
      schema: documentTimelineSchema,
    }),

  sendDocumentEmail: (
    api: ApiClient,
    context: RequestContext,
    documentId: number,
    body: {
      recipient_email: string;
      cc?: string[];
      bcc?: string[];
      subject: string;
      message?: string;
      preheader?: string;
      template_id?: string;
      expected_template_version?: number;
      expected_sender_version?: number;
      expected_link_settings?: Record<string, unknown>;
      planned_link?: string;
      expected_document_version?: string;
      include_portal_link?: boolean;
      attach_pdf?: boolean;
      allow_payment?: boolean;
    },
    idempotencyKey = crypto.randomUUID(),
  ) =>
    api.request(`${orgPath(context)}/documents/${documentId}/send`, {
      context,
      method: "POST",
      idempotencyKey,
      body,
      schema: z.record(z.string(), z.unknown()),
    }),

  addFollowUp: (
    api: ApiClient,
    context: RequestContext,
    documentId: number,
    body: { channel: string; note: string; next_follow_up_at?: string; expected_next_follow_up_at?: string; expected_follow_up_revision?: number },
    idempotencyKey?: string,
  ) =>
    api.request(`${orgPath(context)}/documents/${documentId}/follow-ups`, {
      context,
      method: "POST",
      idempotencyKey,
      body,
      schema: followUpSchema,
    }),

  sendStatementEmail: (
    api: ApiClient,
    context: RequestContext,
    clientId: number,
    body: {
      recipient_email: string;
      cc?: string[];
      bcc?: string[];
      subject?: string;
      message?: string;
      preheader?: string;
      include_portal_link?: boolean;
      planned_link?: string;
      expected_template_version?: number;
      expected_sender_version?: number;
      expected_link_settings?: Record<string, unknown>;
      template_id?: string;
    },
    idempotencyKey = crypto.randomUUID(),
  ) =>
    api.request(`${orgPath(context)}/clients/${clientId}/statement/send`, {
      context,
      method: "POST",
      idempotencyKey,
      body,
      schema: z.record(z.string(), z.unknown()),
    }),

  listShareLinks: (
    api: ApiClient,
    context: RequestContext,
    entityType: "document" | "statement",
    entityId: number,
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/share-links`, {
      context,
      query: { entity_type: entityType, entity_id: entityId },
      signal,
      schema: z.array(shareLinkSchema),
    }),

  listAllShareLinks: (
    api: ApiClient,
    context: RequestContext,
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/share-links`, {
      context,
      signal,
      schema: z.array(shareLinkSchema),
    }),

  createShareLink: (
    api: ApiClient,
    context: RequestContext,
    body: {
      entity_type: "document" | "statement";
      entity_id: number;
      allow_payment?: boolean;
      expires_in_days?: number;
      permissions?: PortalPermissions;
      require_otp?: boolean;
      allowed_email?: string;
    },
  ) =>
    api.request(`${orgPath(context)}/share-links`, {
      context,
      method: "POST",
      body,
      schema: createdShareLinkSchema,
    }),

  updateShareLink: (
    api: ApiClient,
    context: RequestContext,
    linkId: number,
    body: {
      allow_payment?: boolean;
      expires_in_days?: number;
      permissions?: PortalPermissions;
      require_otp?: boolean;
      allowed_email?: string;
    },
  ) =>
    api.request(`${orgPath(context)}/share-links/${linkId}`, {
      context,
      method: "PATCH",
      body,
      schema: shareLinkSchema,
    }),

  retrieveShareLinkUrl: (
    api: ApiClient,
    context: RequestContext,
    linkId: number,
  ) =>
    api.request(`${orgPath(context)}/share-links/${linkId}/url`, {
      context,
      schema: z.object({
        id: z.number().int(),
        recoverable: z.boolean(),
        reason: z.string().nullish(),
        portal_url: z.string().nullish(),
      }),
    }),

  revokeShareLink: (
    api: ApiClient,
    context: RequestContext,
    linkId: number,
  ) =>
    api.request(`${orgPath(context)}/share-links/${linkId}`, {
      context,
      method: "DELETE",
      response: "void",
    }),

  getPublicPortal: (
    api: ApiClient,
    token: string,
    signal?: AbortSignal,
    otpSessionToken?: string | null,
  ) =>
    api.request(`/public/portal/${encodeURIComponent(token)}`, {
      signal,
      refresh: false,
      headers: otpSessionToken ? { "X-Portal-Otp-Session": otpSessionToken } : undefined,
      schema: publicPortalSchema,
    }),

  requestPortalOtp: (api: ApiClient, token: string, email: string) =>
    api.request(`/public/portal/${encodeURIComponent(token)}/otp/request`, {
      method: "POST",
      body: { email },
      refresh: false,
      schema: z.object({ ok: z.boolean(), expires_at: z.string() }),
    }),

  verifyPortalOtp: (api: ApiClient, token: string, email: string, code: string) =>
    api.request(`/public/portal/${encodeURIComponent(token)}/otp/verify`, {
      method: "POST",
      body: { email, code },
      refresh: false,
      schema: z.object({
        verified: z.boolean(),
        otp_session_token: z.string(),
        expires_at: z.string(),
      }),
    }),

  getPublicPortalReceipt: (
    api: ApiClient,
    token: string,
    otpSessionToken?: string | null,
  ) =>
    api.request(`/public/portal/${encodeURIComponent(token)}/receipt`, {
      refresh: false,
      headers: otpSessionToken ? { "X-Portal-Otp-Session": otpSessionToken } : undefined,
      schema: z.record(z.string(), z.unknown()),
    }),

  publicPdfUrl: (
    api: ApiClient,
    token: string,
    expectedDocumentId?: number,
  ): string => {
    const base = `${api.baseUrl}/public/portal/${encodeURIComponent(token)}/pdf`;
    return expectedDocumentId !== undefined
      ? `${base}?expected_document_id=${encodeURIComponent(String(expectedDocumentId))}`
      : base;
  },

  downloadPublicPdf: (
    api: ApiClient,
    token: string,
    otpSessionToken?: string | null,
    expectedDocumentId?: number,
  ) =>
    api.request(`/public/portal/${encodeURIComponent(token)}/pdf`, {
      refresh: false,
      query:
        expectedDocumentId !== undefined
          ? { expected_document_id: expectedDocumentId }
          : undefined,
      headers: otpSessionToken ? { "X-Portal-Otp-Session": otpSessionToken } : undefined,
      response: "blob",
    }),

  publicLogoUrl: (
    api: ApiClient,
    portalLogoPath: string | null | undefined,
    token: string,
  ): string | null => {
    if (!portalLogoPath) return null;
    if (portalLogoPath.startsWith("/api/v1/")) {
      return `${api.baseUrl}${portalLogoPath.slice("/api/v1".length)}`;
    }
    if (portalLogoPath.startsWith("/")) {
      return `${api.baseUrl}/public/portal/${encodeURIComponent(token)}/logo`;
    }
    return null;
  },

  respondPublicQuote: (
    api: ApiClient,
    token: string,
    body: {
      decision: "accepted" | "rejected" | "changes_requested";
      responder_name: string;
      responder_email?: string;
      reason?: string;
      expected_document_id: number;
      idempotency_key: string;
    },
    otpSessionToken?: string | null,
  ) =>
    api.request(`/public/portal/${encodeURIComponent(token)}/respond`, {
      method: "POST",
      body,
      refresh: false,
      headers: otpSessionToken ? { "X-Portal-Otp-Session": otpSessionToken } : undefined,
      schema: z.record(z.string(), z.unknown()),
    }),

  startPublicCheckout: (api: ApiClient, token: string) =>
    api.request(`/public/portal/${encodeURIComponent(token)}/pay`, {
      method: "POST",
      body: {},
      refresh: false,
      schema: z.object({
        checkout_url: z.string(),
        session_id: z.string().optional(),
        amount_minor: z.number().optional(),
        currency: z.string().optional(),
      }),
    }),
};
