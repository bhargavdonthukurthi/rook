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

export const documentImportEventSchema = z
  .object({
    org_id: z.number(),
    job_id: z.string(),
    status: z.enum(["queued", "processing", "ready", "committed", "failed"]),
    document_kind: z.enum(["invoice", "quote"]),
    source_name: z.string(),
    error_message: z.string().nullable().optional(),
    committed_document_id: z.number().nullable().optional(),
  })
  .passthrough();

export type DocumentImportEvent = z.infer<typeof documentImportEventSchema>;

export const documentImportsApi = {
  list: (api: ApiClient, context: RequestContext, signal?: AbortSignal) =>
    api.request(`${orgPath(context)}/document-imports`, {
      context,
      signal,
      schema: z.array(documentImportJobSchema),
    }),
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
  subscribe: (
    api: ApiClient,
    context: RequestContext,
    options: {
      jobId?: string;
      signal?: AbortSignal;
      onConnected?: () => void;
      onEvent: (event: DocumentImportEvent) => void;
      onResync?: () => void;
    },
  ) =>
    api.streamEvents(`${orgPath(context)}/document-imports/events`, {
      context,
      signal: options.signal,
      query: options.jobId ? { job_id: options.jobId } : undefined,
      onEvent: (frame) => {
        if (frame.event === "connected") {
          options.onConnected?.();
          return;
        }
        if (frame.event === "resync") {
          options.onResync?.();
          return;
        }
        if (frame.event !== "import_job") return;
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(frame.data);
        } catch {
          return;
        }
        const parsed = documentImportEventSchema.safeParse(parsedJson);
        if (parsed.success) {
          options.onEvent(parsed.data);
        }
      },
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
