import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import { orgPath } from "./organizations";

export const emailSettingsSchema = z.object({
  mode: z.enum(["platform", "smtp"]).default("platform"),
  from_name: z.string().default(""),
  from_email: z.string().default(""),
  reply_to: z.string().default(""),
  smtp_host: z.string().default(""),
  smtp_port: z.number().int().default(587),
  smtp_username: z.string().default(""),
  smtp_use_tls: z.boolean().default(true),
  has_smtp_password: z.boolean().default(false),
});
export type EmailSettings = z.infer<typeof emailSettingsSchema>;

export const saveEmailSettingsSchema = z.object({
  mode: z.enum(["platform", "smtp"]).default("platform"),
  from_name: z.string().default(""),
  from_email: z.string().default(""),
  reply_to: z.string().default(""),
  smtp_host: z.string().default(""),
  smtp_port: z.number().int().default(587),
  smtp_username: z.string().default(""),
  smtp_password: z.string().optional(),
  smtp_use_tls: z.boolean().default(true),
});
export type SaveEmailSettingsPayload = z.infer<typeof saveEmailSettingsSchema>;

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

export const quoteResponseSchema = z.object({
  id: z.number().int().optional(),
  decision: z.string(),
  responder_name: z.string(),
  responder_email: z.string().default(""),
  reason: z.string().default(""),
  responded_at: z.string(),
});
export type QuoteResponseRow = z.infer<typeof quoteResponseSchema>;

export const documentTimelineSchema = z.object({
  deliveries: z.array(emailDeliverySchema).default([]),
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
    .union([z.boolean(), z.number()])
    .transform((v) => v === true || v === 1),
  expires_at: z.string().nullish(),
  last_viewed_at: z.string().nullish(),
  revoked_at: z.string().nullish(),
  created_at: z.string(),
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
  allow_payment: z.boolean().default(false),
  expires_at: z.string().nullish(),
  stripe_enabled: z.boolean().default(false),
  organization: z.record(z.string(), z.unknown()),
  document: z.record(z.string(), z.unknown()).optional(),
  client_tax_id: z.string().nullish(),
  paid_minor: z.number().int().optional(),
  credited_minor: z.number().int().optional(),
  payments: z.array(portalPaymentSchema).optional(),
  quote_responses: z.array(quoteResponseSchema).optional(),
  client: z.record(z.string(), z.unknown()).optional(),
  documents: z.array(z.record(z.string(), z.unknown())).optional(),
  currency_totals: z.array(portalCurrencyTotalSchema).optional(),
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
      subject: string;
      message?: string;
      include_portal_link?: boolean;
      allow_payment?: boolean;
    },
  ) =>
    api.request(`${orgPath(context)}/documents/${documentId}/send`, {
      context,
      method: "POST",
      body,
      schema: z.record(z.string(), z.unknown()),
    }),

  addFollowUp: (
    api: ApiClient,
    context: RequestContext,
    documentId: number,
    body: { channel: string; note: string },
  ) =>
    api.request(`${orgPath(context)}/documents/${documentId}/follow-ups`, {
      context,
      method: "POST",
      body,
      schema: followUpSchema,
    }),

  sendStatementEmail: (
    api: ApiClient,
    context: RequestContext,
    clientId: number,
    body: {
      recipient_email: string;
      subject?: string;
      message?: string;
      include_portal_link?: boolean;
    },
  ) =>
    api.request(`${orgPath(context)}/clients/${clientId}/statement/send`, {
      context,
      method: "POST",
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
    },
  ) =>
    api.request(`${orgPath(context)}/share-links`, {
      context,
      method: "POST",
      body,
      schema: createdShareLinkSchema,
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

  getPublicPortal: (api: ApiClient, token: string, signal?: AbortSignal) =>
    api.request(`/public/portal/${encodeURIComponent(token)}`, {
      signal,
      refresh: false,
      schema: publicPortalSchema,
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
      decision: "accepted" | "rejected";
      responder_name: string;
      responder_email?: string;
      reason?: string;
    },
  ) =>
    api.request(`/public/portal/${encodeURIComponent(token)}/respond`, {
      method: "POST",
      body,
      refresh: false,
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
