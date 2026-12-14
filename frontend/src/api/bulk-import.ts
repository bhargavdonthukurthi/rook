import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import { orgPath } from "./organizations";

export type BulkDuplicateMode = "update" | "skip";

export const bulkImportErrorSchema = z.object({
  index: z.number().int(),
  field: z.string(),
  message: z.string(),
});

export const bulkImportReportSchema = z.object({
  dry_run: z.boolean().default(false),
  created: z.number().int().default(0),
  updated: z.number().int().default(0),
  skipped: z.number().int().default(0),
  errors: z.array(bulkImportErrorSchema).default([]),
  warnings: z.array(z.unknown()).default([]),
  results: z.array(z.record(z.string(), z.unknown())).default([]),
});

export type BulkImportReport = z.infer<typeof bulkImportReportSchema>;

export const bulkImportApi = {
  run(
    api: ApiClient,
    context: RequestContext,
    endpoint: string,
    body: {
      rows: Record<string, unknown>[];
      dry_run: boolean;
      duplicates: BulkDuplicateMode;
    },
    idempotencyKey?: string,
  ) {
    return api.request(`${orgPath(context)}/${endpoint}`, {
      method: "POST",
      body,
      context,
      idempotencyKey,
      schema: bulkImportReportSchema,
    });
  },
};
