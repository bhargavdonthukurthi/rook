import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";

export const activeSessionSchema = z.object({
  id: z.string(),
  is_current: z.boolean(),
  device_label: z.string().nullable().optional(),
  created_ip_masked: z.string().nullable().optional(),
  last_seen_ip_masked: z.string().nullable().optional(),
  created_at: z.string().nullable().optional(),
  last_activity_at: z.string().nullable().optional(),
  expires_at: z.string().nullable().optional(),
});

export type ActiveSession = z.infer<typeof activeSessionSchema>;

export const sessionsResponseSchema = z.object({
  sessions: z.array(activeSessionSchema),
  access_token_ttl_minutes: z.number(),
});

export const securityActivityItemSchema = z.object({
  id: z.number(),
  event_type: z.string(),
  outcome: z.string(),
  ip_masked: z.string().nullable().optional(),
  device_label: z.string().nullable().optional(),
  created_at: z.string(),
});

export type SecurityActivityItem = z.infer<typeof securityActivityItemSchema>;

export const securityActivityResponseSchema = z.object({
  events: z.array(securityActivityItemSchema),
});

export const revokeSessionResponseSchema = z.object({
  revoked: z.boolean(),
  rows_revoked: z.number(),
});

export const securityApi = {
  listSessions: (
    api: ApiClient,
    context: RequestContext,
    signal?: AbortSignal,
  ) =>
    api.request("/api/v1/auth/sessions", {
      context,
      signal,
      schema: sessionsResponseSchema,
    }),

  revokeSession: (
    api: ApiClient,
    context: RequestContext,
    sessionId: string,
  ) =>
    api.request(`/api/v1/auth/sessions/${encodeURIComponent(sessionId)}`, {
      context,
      method: "DELETE",
      schema: revokeSessionResponseSchema,
    }),

  revokeOtherSessions: (api: ApiClient, context: RequestContext) =>
    api.request("/api/v1/auth/sessions/revoke-others", {
      context,
      method: "POST",
      schema: revokeSessionResponseSchema,
    }),

  listSecurityActivity: (
    api: ApiClient,
    context: RequestContext,
    limit = 50,
    signal?: AbortSignal,
  ) =>
    api.request("/api/v1/auth/security-activity", {
      context,
      signal,
      query: { limit },
      schema: securityActivityResponseSchema,
    }),
};
