import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import { orgPath } from "./organizations";

export const auditFieldChangeSchema = z.object({
  field: z.string(),
  before: z.unknown().optional(),
  after: z.unknown().optional(),
  changed: z.boolean().optional(),
  classification: z.string(),
  redacted: z.boolean().optional(),
});

export const auditChangesSchema = z.object({
  schema_version: z.number(),
  changes: z.array(auditFieldChangeSchema),
  truncated: z.boolean().optional(),
});

export const auditEventSchema = z.object({
  id: z.number(),
  org_id: z.number().nullable().optional(),
  event_type: z.string(),
  entity_type: z.string().nullable().optional(),
  entity_id: z.number().nullable().optional(),
  actor_name: z.string().nullable().optional(),
  created_by_user_id: z.number().nullable().optional(),
  actor_type: z.string().optional(),
  source: z.string().optional(),
  category: z.string().optional(),
  outcome: z.string().optional(),
  request_id: z.string().nullable().optional(),
  session_id: z.string().nullable().optional(),
  ip_address: z.string().nullable().optional(),
  user_agent: z.string().nullable().optional(),
  schema_version: z.number().optional(),
  changes: auditChangesSchema.nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  created_at: z.string(),
});

export type AuditEventRow = z.infer<typeof auditEventSchema>;

export const auditEventsPageSchema = z.object({
  data: z.array(auditEventSchema),
  next_cursor: z.number().nullable().optional(),
  has_more: z.boolean(),
});

export const legalDocumentSchema = z.object({
  id: z.number(),
  document_type: z.string(),
  version: z.string(),
  locale: z.string(),
  jurisdiction: z.string(),
  title: z.string(),
  content_reference: z.string(),
  content_hash: z.string(),
  status: z.string(),
  published_at: z.string().nullable().optional(),
  effective_at: z.string().nullable().optional(),
});

export type LegalDocument = z.infer<typeof legalDocumentSchema>;

export const legalAcceptanceSchema = z.object({
  id: z.number(),
  legal_document_id: z.number(),
  user_id: z.number(),
  org_id: z.number().nullable().optional(),
  acceptance_scope: z.string(),
  acceptance_method: z.string(),
  accepted_at: z.string(),
  document_hash: z.string(),
  document_type: z.string().optional(),
  version: z.string().optional(),
  title: z.string().optional(),
  actor_name: z.string().nullable().optional(),
});

export type LegalAcceptance = z.infer<typeof legalAcceptanceSchema>;

export const consentRecordSchema = z.object({
  id: z.number(),
  purpose: z.string(),
  policy_version: z.string(),
  status: z.enum(["granted", "withdrawn"]),
  recorded_at: z.string(),
  source: z.string(),
});

export type ConsentRecord = z.infer<typeof consentRecordSchema>;

export const retentionPolicySchema = z.object({
  id: z.number(),
  scope_type: z.string(),
  resource_type: z.string(),
  retention_period: z.number(),
  retention_unit: z.string(),
  retention_trigger: z.string(),
  disposition: z.string(),
  status: z.string(),
});

export type RetentionPolicy = z.infer<typeof retentionPolicySchema>;

export const legalHoldSchema = z.object({
  id: z.number(),
  resource_type: z.string(),
  resource_id: z.number().nullable().optional(),
  scope: z.string(),
  reason: z.string(),
  status: z.string(),
  created_at: z.string(),
  released_at: z.string().nullable().optional(),
  release_reason: z.string().nullable().optional(),
});

export type LegalHold = z.infer<typeof legalHoldSchema>;

export const dsarSchema = z.object({
  id: z.number(),
  subject_type: z.string(),
  subject_id: z.number(),
  request_type: z.string(),
  status: z.string(),
  requested_at: z.string(),
  due_at: z.string().nullable().optional(),
  completed_at: z.string().nullable().optional(),
  resolution: z.string().nullable().optional(),
});

export type DsarRecord = z.infer<typeof dsarSchema>;

export const auditCheckpointSchema = z.object({
  id: z.number(),
  first_event_id: z.number(),
  last_event_id: z.number(),
  event_count: z.number(),
  hash_algorithm: z.string(),
  root_hash: z.string(),
  signing_key_id: z.string(),
  created_at: z.string(),
});

export type AuditCheckpoint = z.infer<typeof auditCheckpointSchema>;

export type AuditEventFilters = {
  cursor?: number;
  limit?: number;
  action?: string;
  category?: string;
  outcome?: string;
  since?: string;
  until?: string;
};

export const complianceApi = {
  listAuditEvents: (
    api: ApiClient,
    context: RequestContext,
    filters: AuditEventFilters,
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/audit-events`, {
      context,
      signal,
      query: filters,
      schema: auditEventsPageSchema,
    }),

  listLegalDocuments: (
    api: ApiClient,
    context: RequestContext,
    signal?: AbortSignal,
  ) =>
    api.request("/api/v1/legal-documents", {
      context,
      signal,
      schema: z.object({ documents: z.array(legalDocumentSchema) }),
    }),

  acceptLegalDocument: (
    api: ApiClient,
    context: RequestContext,
    docId: number,
    body: {
      org_id?: number;
      acceptance_scope: "user" | "organization";
      document_hash: string;
    },
  ) =>
    api.request(`/api/v1/legal-documents/${docId}/accept`, {
      context,
      method: "POST",
      body,
      schema: legalAcceptanceSchema,
    }),

  listOrgAcceptances: (
    api: ApiClient,
    context: RequestContext,
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/legal-acceptances`, {
      context,
      signal,
      schema: z.object({ acceptances: z.array(legalAcceptanceSchema) }),
    }),

  listConsents: (
    api: ApiClient,
    context: RequestContext,
    signal?: AbortSignal,
  ) =>
    api.request("/api/v1/consent-records", {
      context,
      signal,
      schema: z.object({
        current: z.record(z.string(), z.string()),
        history: z.array(consentRecordSchema),
      }),
    }),

  recordConsent: (
    api: ApiClient,
    context: RequestContext,
    body: {
      purpose: string;
      status: "granted" | "withdrawn";
      org_id?: number;
    },
  ) =>
    api.request("/api/v1/consent-records", {
      context,
      method: "POST",
      body,
      schema: consentRecordSchema,
    }),

  listRetentionPolicies: (
    api: ApiClient,
    context: RequestContext,
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/retention-policies`, {
      context,
      signal,
      schema: z.object({
        policies: z.array(retentionPolicySchema),
        auto_deletion_enabled: z.boolean(),
      }),
    }),

  dryRunRetention: (api: ApiClient, context: RequestContext) =>
    api.request(`${orgPath(context)}/retention-policies/dry-run`, {
      context,
      schema: z.object({
        dry_run: z.boolean(),
        auto_deletion_enabled: z.boolean(),
        active_holds_count: z.number(),
        results: z.array(z.record(z.string(), z.unknown())),
      }),
    }),

  listLegalHolds: (
    api: ApiClient,
    context: RequestContext,
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/legal-holds`, {
      context,
      signal,
      schema: z.object({ holds: z.array(legalHoldSchema) }),
    }),

  createLegalHold: (
    api: ApiClient,
    context: RequestContext,
    body: {
      resource_type: string;
      resource_id?: number;
      scope: "record" | "organization";
      reason: string;
    },
  ) =>
    api.request(`${orgPath(context)}/legal-holds`, {
      context,
      method: "POST",
      body,
      schema: legalHoldSchema,
    }),

  releaseLegalHold: (
    api: ApiClient,
    context: RequestContext,
    holdId: number,
    release_reason: string,
  ) =>
    api.request(`${orgPath(context)}/legal-holds/${holdId}/release`, {
      context,
      method: "POST",
      body: { release_reason },
      schema: legalHoldSchema,
    }),

  listDsars: (
    api: ApiClient,
    context: RequestContext,
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/privacy-requests`, {
      context,
      signal,
      schema: z.object({ requests: z.array(dsarSchema) }),
    }),

  createDsar: (
    api: ApiClient,
    context: RequestContext,
    body: {
      subject_type: "user" | "employee" | "client";
      subject_id: number;
      request_type:
        | "access"
        | "export"
        | "correction"
        | "erasure"
        | "restriction"
        | "consent_withdrawal";
    },
  ) =>
    api.request(`${orgPath(context)}/privacy-requests`, {
      context,
      method: "POST",
      body,
      schema: dsarSchema,
    }),

  listCheckpoints: (
    api: ApiClient,
    context: RequestContext,
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/audit-checkpoints`, {
      context,
      signal,
      schema: z.object({ checkpoints: z.array(auditCheckpointSchema) }),
    }),

  verifyCheckpoint: (
    api: ApiClient,
    context: RequestContext,
    checkpointId: number,
  ) =>
    api.request(
      `${orgPath(context)}/audit-checkpoints/${checkpointId}/verify`,
      {
        context,
        schema: z.object({
          checkpoint_id: z.number(),
          valid: z.boolean(),
          count_matches: z.boolean(),
          root_hash_matches: z.boolean(),
          signature_matches: z.boolean(),
        }),
      },
    ),
};
