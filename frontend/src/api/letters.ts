import { z } from "zod";
import { useQuery } from "@tanstack/react-query";
import { useRef, useCallback } from "react";
import { ApiClient, type RequestContext } from "./client";
import { orgPath } from "./organizations";
import { useAuth } from "../auth/provider";
import { useWorkspace } from "../app/workspace-context";
import { queryKey } from "../auth/session";
import { useResourceAction } from "./resource-hooks";
import { letterSchema } from "../features/letters/model";
export type LetterPayload = {
  employee_id?: number;
  /** A letter goes to an employee OR a customer, never both; a typed `candidate_name` alone is also a recipient. */
  client_id?: number;
  candidate_name: string;
  /** A template category id (`salary_revision`), `custom`, or a legacy id (`salaryRevision`): letters and underscores, up to 40. */
  letter_type: string;
  issue_date: string;
  subject: string;
  signatory_name: string;
  signatory_title: string;
  details: string;
  meta_json: Record<string, unknown>;
  /** The final rich-text body of a composed letter, at most 64 KB. Omit for a letter generated from a form. */
  body_html?: string;
  /** A snapshot of the template the letter was written on; the version and name need the id. */
  template_id?: string;
  template_version?: number;
  template_name?: string;
};
/**
 * A saved letter as the server returns it. Every field added for composed letters is optional, so a row (or a mock) saved
 * the old way still parses. The list omits `body_html` and says `has_body` instead; `get` returns the whole row.
 */
export const letterRowSchema = letterSchema.extend({
  client_id: z.number().int().nullish(),
  body_html: z.string().nullish(),
  has_body: z.union([z.boolean(), z.literal(0), z.literal(1)]).nullish(),
  template_id: z.string().nullish(),
  template_version: z.number().int().nullish(),
  template_name: z.string().nullish(),
  created_by_user_id: z.number().int().nullish(),
  updated_at: z.string().nullish(),
});
export type LetterRow = z.infer<typeof letterRowSchema>;
/** Every filter is optional and they combine with AND; `q` matches the subject or the recipient. A page shorter than `limit` is the last. */
export type LetterListParams = {
  employeeId?: number;
  clientId?: number;
  letterType?: string;
  q?: string;
  archived?: boolean;
  limit?: number;
  offset?: number;
};
const path = (c: RequestContext, id?: number) =>
  `${orgPath(c)}/letters${id === undefined ? "" : `/${id}`}`;
const draftRoot = (c: RequestContext) => `${orgPath(c)}/letters/drafts`;
const draftSummarySchema = z.object({ id: z.number().int(), title: z.string(), revision: z.number().int(), created_by: z.number().int(), updated_at: z.string() });
const draftSchema = draftSummarySchema.extend({ document_json: z.record(z.string(), z.unknown()) });
export type LetterDraft = z.infer<typeof draftSchema>;
export const letterDraftsApi = {
  list: (a: ApiClient, c: RequestContext, signal?: AbortSignal, archived = false, options: { q?: string; limit?: number; offset?: number } = {}) =>
    a.request(draftRoot(c), { context: c, signal, query: { archived, q: options.q?.trim() || undefined, limit: options.limit, offset: options.offset }, schema: z.array(draftSummarySchema) }),
  get: (a: ApiClient, c: RequestContext, id: number, signal?: AbortSignal) =>
    a.request(`${draftRoot(c)}/${id}`, { context: c, signal, schema: draftSchema }),
  create: (a: ApiClient, c: RequestContext, title: string, document: Record<string, unknown>, idempotencyKey: string = crypto.randomUUID()) =>
    a.request(draftRoot(c), { context: c, method: "POST", idempotencyKey, body: { title, document }, schema: z.object({ id: z.number().int(), revision: z.number().int() }), refresh: false }),
  update: (a: ApiClient, c: RequestContext, id: number, revision: number, title: string, document: Record<string, unknown>) =>
    a.request(`${draftRoot(c)}/${id}`, { context: c, method: "PUT", body: { title, document, revision }, schema: z.object({ id: z.number().int(), revision: z.number().int() }), refresh: false }),
  complete: (a: ApiClient, c: RequestContext, id: number, revision: number, letterId: number) =>
    a.request(`${draftRoot(c)}/${id}/complete`, { context: c, method: "POST", body: { revision, letter_id: letterId }, schema: z.object({ id: z.number().int(), letter_id: z.number().int() }), refresh: false }),
  archive: (a: ApiClient, c: RequestContext, id: number) =>
    a.request(`${draftRoot(c)}/${id}/archive`, { context: c, method: "POST", schema: z.object({ id: z.number().int(), archived: z.boolean() }), refresh: false }),
  restore: (a: ApiClient, c: RequestContext, id: number) =>
    a.request(`${draftRoot(c)}/${id}/restore`, { context: c, method: "POST", schema: z.object({ id: z.number().int(), archived: z.boolean() }), refresh: false }),
  remove: (a: ApiClient, c: RequestContext, id: number) =>
    a.request(`${draftRoot(c)}/${id}`, { context: c, method: "DELETE", response: "void", refresh: false }),
};
const multipart = (
  metadata: LetterPayload,
  pdf?: Blob,
  filename?: string,
  draft?: { id: number; revision: number },
) => {
  const body = new FormData();
  body.append("metadata", JSON.stringify(metadata));
  if (draft) {
    body.append("draft_id", String(draft.id));
    body.append("draft_revision", String(draft.revision));
  }
  if (pdf) body.append("file", pdf, filename ?? "letter.pdf");
  return body;
};
export const lettersApi = {
  archiveRecord: (a: ApiClient, c: RequestContext, id: number) =>
    a.request(`${path(c, id)}/archive`, { context: c, method: "POST", schema: z.object({ id: z.number().int(), archived: z.boolean() }), refresh: false }),
  restoreRecord: (a: ApiClient, c: RequestContext, id: number) =>
    a.request(`${path(c, id)}/restore`, { context: c, method: "POST", schema: z.object({ id: z.number().int(), archived: z.boolean() }), refresh: false }),
  list: (
    a: ApiClient,
    c: RequestContext,
    signal?: AbortSignal,
    params: LetterListParams = {},
  ) =>
    a.request(path(c), {
      context: c,
      signal,
      query: {
        employee_id: params.employeeId,
        client_id: params.clientId,
        letter_type: params.letterType || undefined,
        q: params.q?.trim() || undefined,
        archived: params.archived,
        limit: params.limit,
        offset: params.offset,
      },
      schema: z.array(letterRowSchema),
    }),
  /** One saved letter with its body. */
  get: (a: ApiClient, c: RequestContext, id: number, signal?: AbortSignal) =>
    a.request(path(c, id), { context: c, signal, schema: letterRowSchema }),
  archive: (
    a: ApiClient,
    c: RequestContext,
    metadata: LetterPayload,
    pdf: Blob,
    filename: string,
    idempotencyKey: string = crypto.randomUUID(),
    draft?: { id: number; revision: number },
  ) =>
    a.request(path(c), {
      context: c,
      method: "POST",
      idempotencyKey,
      body: multipart(metadata, pdf, filename, draft),
      schema: letterRowSchema,
      refresh: false,
    }),
  /**
   * Edits a saved letter (owner or admin only). The metadata replaces every editable field; a `pdf` is the re-generated
   * file and replaces the stored one, no `pdf` keeps it. Last write wins: the table has no version counter.
   */
  update: (
    a: ApiClient,
    c: RequestContext,
    id: number,
    metadata: LetterPayload,
    pdf?: Blob,
    filename?: string,
  ) =>
    a.request(path(c, id), {
      context: c,
      method: "PUT",
      body: multipart(metadata, pdf, filename),
      schema: letterRowSchema,
      refresh: false,
    }),
  download: (
    a: ApiClient,
    c: RequestContext,
    id: number,
    signal?: AbortSignal,
  ) =>
    a.request(`${path(c, id)}/pdf`, { context: c, signal, response: "blob" }),
  remove: (a: ApiClient, c: RequestContext, id: number) =>
    a.request(path(c, id), {
      context: c,
      method: "DELETE",
      response: "void",
      refresh: false,
    }),
};
/** Cache key root for every letters query; the History tab's own key sits under it, so one invalidation refreshes both. */
export const LETTERS_RESOURCE = "letters";
export function useLetters(params: LetterListParams = {}, enabled = true) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, LETTERS_RESOURCE, "list", params),
    queryFn: ({ signal }) =>
      lettersApi.list(store.api, context, signal, params),
    enabled,
    retry: false,
  });
}
export function useLetter(id: number | null, enabled = true) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, LETTERS_RESOURCE, "detail", id),
    queryFn: ({ signal }) =>
      lettersApi.get(store.api, context, id as number, signal),
    enabled: enabled && id !== null && Number.isSafeInteger(id),
    retry: false,
  });
}
/**
 * Saves an edit through `useResourceAction` (organization-scoped, stale-safe, toasts). `run(id, metadata, pdf?, filename?)`
 * resolves to the saved row, or `null` after a failure; `lastError` keeps the thrown error so a screen can read its status.
 */
export function useUpdateLetter() {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const lastError = useRef<unknown>(null);
  const action = useResourceAction((error) => {
    lastError.current = error;
  });
  const { run: runAction, pending } = action;
  const run = useCallback(
    async (
      id: number,
      metadata: LetterPayload,
      pdf?: Blob,
      filename?: string,
    ): Promise<LetterRow | null> => {
      lastError.current = null;
      let result: LetterRow | null = null;
      const ok = await runAction(
        async () => {
          result = await lettersApi.update(
            store.api,
            context,
            id,
            metadata,
            pdf,
            filename,
          );
        },
        [LETTERS_RESOURCE],
        "Letter saved.",
      );
      return ok ? result : null;
    },
    [runAction, store, context],
  );
  return { run, pending, lastError };
}
