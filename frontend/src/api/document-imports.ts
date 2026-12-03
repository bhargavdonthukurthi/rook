import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import { orgPath } from "./organizations";
import { documentRowSchema } from "../features/documents/model";

export const documentImportJobSchema = z
  .object({
    id: z.string(),
    org_id: z.number(),
    user_id: z.number().optional(),
    source_name: z.string(),
    mime_type: z.string(),
    file_size_bytes: z.number(),
    storage_key: z.string().optional(),
    status: z.enum(["queued", "processing", "ready", "committed", "failed"]),
    document_kind: z.enum(["invoice", "quote"]),
    parsed_payload: z.record(z.string(), z.unknown()).nullable().optional(),
    error_message: z.string().nullable().optional(),
    committed_document_id: z.number().nullable().optional(),
    created_at: z.string().optional(),
    updated_at: z.string().optional(),
  })
  .passthrough();

export type DocumentImportJob = z.infer<typeof documentImportJobSchema>;

export const commitImportResponseSchema = z.object({
  job: documentImportJobSchema,
  document: documentRowSchema,
});

export const documentImportsApi = {
  create: (
    api: ApiClient,
    context: RequestContext,
    file: File,
    kind: "invoice" | "quote",
    signal?: AbortSignal,
  ) => {
    const body = new FormData();
    body.append("document_kind", kind);
    body.append("file", file, file.name);
    return api.request(`${orgPath(context)}/document-imports`, {
      context,
      method: "POST",
      query: { kind },
      body,
      signal,
      schema: documentImportJobSchema,
      refresh: false,
    });
  },
  get: (
    api: ApiClient,
    context: RequestContext,
    jobId: string,
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/document-imports/${jobId}`, {
      context,
      signal,
      schema: documentImportJobSchema,
    }),
  commit: (
    api: ApiClient,
    context: RequestContext,
    jobId: string,
    body: Record<string, unknown>,
  ) =>
    api.request(`${orgPath(context)}/document-imports/${jobId}/commit`, {
      context,
      method: "POST",
      idempotencyKey: crypto.randomUUID(),
      body,
      schema: commitImportResponseSchema,
      refresh: false,
    }),
};
