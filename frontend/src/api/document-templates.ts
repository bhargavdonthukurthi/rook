import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { z } from "zod";
import { useAuth } from "../auth/provider";
import { can } from "../auth/permissions";
import { queryKey } from "../auth/session";
import { useWorkspace } from "../app/workspace-context";
import { ApiClient, type RequestContext } from "./client";
import { ApiError } from "./errors";
import { orgPath } from "./organizations";
import { useResourceAction } from "./resource-hooks";
import {
  TOO_LARGE_MESSAGE,
  emptyLibrary,
  libraryFromRows,
  templateBody,
  type TemplateKind,
  type TemplateLibrary,
  type TemplateRow,
} from "../features/documents/templates/template-model";

/**
 * The organization's document template library. Each template is one backend row (`/document-templates`), so an
 * organization can keep many full canvas designs. The screens work on a whole `TemplateLibrary` (see `template-model.ts`);
 * saving sends only what changed: deletes, edits, new templates and default changes (`planSave`).
 */

/** The query resource name; `useResourceAction` invalidates it after a save. */
export const TEMPLATES_RESOURCE = "document-templates";

const rowSchema = z.object({
  id: z.string(),
  kind: z.string(),
  name: z.string(),
  schema: z.unknown(),
  legacy: z
    .object({ basePreset: z.unknown(), overrides: z.unknown() })
    .nullish()
    .transform((value) => value ?? null),
  pdf_layout: z
    .string()
    .nullish()
    .transform((value) => value ?? null),
  is_default: z.boolean(),
  version: z.number().int(),
  updated_at: z
    .string()
    .nullish()
    .transform((value) => value ?? null),
});
const pageSchema = z.object({ data: z.array(rowSchema) });

const root = (context: RequestContext) => `${orgPath(context)}/document-templates`;

export const documentTemplatesApi = {
  list: async (
    api: ApiClient,
    context: RequestContext,
    signal?: AbortSignal,
  ): Promise<TemplateRow[]> =>
    (
      await api.request(root(context), {
        context,
        signal,
        schema: pageSchema,
      })
    ).data,
  create: (
    api: ApiClient,
    context: RequestContext,
    body: {
      id: string;
      kind: TemplateKind;
      name: string;
      schema: unknown;
      pdf_layout: string | null;
    },
  ) =>
    api.request(root(context), {
      context,
      method: "POST",
      body,
      schema: rowSchema,
    }),
  update: (
    api: ApiClient,
    context: RequestContext,
    id: string,
    body: {
      version: number;
      name?: string;
      schema?: unknown;
      pdf_layout?: string | null;
    },
  ) =>
    api.request(`${root(context)}/${encodeURIComponent(id)}`, {
      context,
      method: "PUT",
      body,
      schema: rowSchema,
    }),
  remove: (api: ApiClient, context: RequestContext, id: string) =>
    api.request(`${root(context)}/${encodeURIComponent(id)}`, {
      context,
      method: "DELETE",
      response: "void",
    }),
  setDefault: (
    api: ApiClient,
    context: RequestContext,
    kind: TemplateKind,
    templateId: string | null,
  ) =>
    api.request(`${root(context)}/defaults/${kind}`, {
      context,
      method: "PUT",
      body: { template_id: templateId },
      schema: pageSchema,
    }),
};

/** A 413 or 422 on a save means the design is over the backend's per-template size limit: say so in plain words. */
export function mapTemplateSaveError(error: unknown): unknown {
  if (error instanceof ApiError && (error.status === 413 || error.status === 422))
    return new ApiError(error.status, TOO_LARGE_MESSAGE, {}, { cause: error });
  return error;
}

/* -------------------------------------------------------------- save plan */

export type SaveOp =
  | { type: "delete"; id: string }
  | {
      type: "update";
      id: string;
      version: number;
      name: string;
      body: ReturnType<typeof templateBody>;
    }
  | {
      type: "create";
      id: string;
      kind: TemplateKind;
      name: string;
      body: ReturnType<typeof templateBody>;
    }
  | { type: "default"; kind: TemplateKind; id: string | null };

const KINDS: readonly TemplateKind[] = ["quote", "invoice", "letter"];

/**
 * What to send so the stored templates (`rows`) become `next`: deletes first (they free names), then edits of existing
 * templates (each with the version that was loaded, so a template changed elsewhere is refused rather than overwritten),
 * then new templates, then default changes. An unchanged template sends nothing.
 */
export function planSave(
  rows: readonly TemplateRow[],
  next: TemplateLibrary,
): SaveOp[] {
  const before = libraryFromRows(rows);
  const versions = new Map(rows.map((row) => [row.id, row.version]));
  const ops: SaveOp[] = [];
  const kept = new Set(next.items.map((item) => item.id));
  for (const item of before.items)
    if (!kept.has(item.id)) ops.push({ type: "delete", id: item.id });
  const old = new Map(before.items.map((item) => [item.id, item]));
  for (const item of next.items) {
    const previous = old.get(item.id);
    if (!previous) continue;
    const body = templateBody(item);
    if (
      previous.name !== item.name ||
      JSON.stringify(body) !== JSON.stringify(templateBody(previous))
    )
      ops.push({
        type: "update",
        id: item.id,
        version: versions.get(item.id) ?? 1,
        name: item.name,
        body,
      });
  }
  for (const item of next.items)
    if (!old.has(item.id))
      ops.push({
        type: "create",
        id: item.id,
        kind: item.kind,
        name: item.name,
        body: templateBody(item),
      });
  for (const kind of KINDS) {
    const wanted = next.defaultByKind[kind] ?? null;
    if (wanted !== (before.defaultByKind[kind] ?? null))
      ops.push({ type: "default", kind, id: wanted });
  }
  return ops;
}

/** Runs a plan against the backend, stopping at the first failure. */
export async function applySavePlan(
  api: ApiClient,
  context: RequestContext,
  ops: readonly SaveOp[],
): Promise<void> {
  try {
    for (const op of ops) {
      if (op.type === "delete")
        await documentTemplatesApi.remove(api, context, op.id);
      else if (op.type === "update")
        await documentTemplatesApi.update(api, context, op.id, {
          version: op.version,
          name: op.name,
          ...op.body,
        });
      else if (op.type === "create")
        await documentTemplatesApi.create(api, context, {
          id: op.id,
          kind: op.kind,
          name: op.name,
          ...op.body,
        });
      else await documentTemplatesApi.setDefault(api, context, op.kind, op.id);
    }
  } catch (error) {
    throw mapTemplateSaveError(error);
  }
}

/* ------------------------------------------------------------------ hooks */

export interface DocumentTemplates {
  library: TemplateLibrary;
  /** True until the first list has arrived (the library is empty meanwhile). */
  loading: boolean;
  /** Plain-words failure of the list request, or "". */
  loadError: unknown;
  /** Owner and admin only; the server stays authoritative. */
  canEdit: boolean;
}

export function useDocumentTemplates(): DocumentTemplates {
  const { store } = useAuth();
  const { context, role } = useWorkspace();
  const query = useQuery({
    queryKey: queryKey(context, TEMPLATES_RESOURCE),
    queryFn: ({ signal }) => documentTemplatesApi.list(store.api, context, signal),
    retry: false,
  });
  const rows = query.data;
  const library = useMemo(
    () => (rows ? libraryFromRows(rows) : emptyLibrary()),
    [rows],
  );
  return {
    library,
    loading: query.isPending,
    loadError: query.error ?? "",
    canEdit: can(role, "editTemplates"),
  };
}

/**
 * `save(library)` stores the changes against what was loaded and refreshes the list; it resolves `true` on success and
 * `false` when it failed, was refused for the role, or the workspace changed. The failure text is on `error` (and a toast;
 * reading `error` marks it as shown inline and silences the toast). `onError` receives the raw failure.
 */
export function useSaveTemplateLibrary(onError?: (error: unknown) => void) {
  const { store } = useAuth();
  const { context, role } = useWorkspace();
  const cache = useQueryClient();
  const canEdit = can(role, "editTemplates");
  const action = useResourceAction(onError);
  const { run } = action;
  const save = useCallback(
    (library: TemplateLibrary, message = "Template saved.") =>
      canEdit
        ? run(
            async () => {
              const key = queryKey(context, TEMPLATES_RESOURCE);
              const rows = cache.getQueryData<TemplateRow[]>(key) ?? [];
              try {
                await applySavePlan(store.api, context, planSave(rows, library));
              } catch (error) {
                // Part of the plan may have been stored: show what is really there.
                await cache.invalidateQueries({ queryKey: key }).catch(() => undefined);
                throw error;
              }
            },
            [TEMPLATES_RESOURCE],
            message,
          )
        : Promise.resolve(false),
    [canEdit, run, store, context, cache],
  );
  // `error` stays a getter: reading it marks the failure as shown inline and silences the toast, so only a caller that
  // renders the text should touch it.
  return useMemo(
    () => ({
      save,
      pending: action.pending,
      canEdit,
      get error() {
        return action.error;
      },
    }),
    [save, action, canEdit],
  );
}
