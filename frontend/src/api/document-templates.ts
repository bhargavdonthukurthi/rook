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
  categoryOf,
  defaultIdFor,
  defaultScopes,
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
  /** What the template is for inside its kind (a letter type); `null` when it has none or an older server omits it. */
  category: z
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

const nullableText = z
  .string()
  .nullish()
  .transform((value) => value ?? null);
/** One saved version in the history list. Every field but `version` is optional so an older or newer backend still parses. */
const versionSummarySchema = z.object({
  version: z.number().int(),
  name: z
    .string()
    .nullish()
    .transform((value) => value ?? ""),
  pdf_layout: nullableText,
  size_bytes: z
    .number()
    .int()
    .nullish()
    .transform((value) => value ?? null),
  created_at: nullableText,
  created_by_user_id: z
    .number()
    .int()
    .nullish()
    .transform((value) => value ?? null),
});
const versionListSchema = z.object({
  data: z.array(versionSummarySchema),
  total: z.number().int().optional(),
});
/** One version in full: the template's shape (name, canvas, page layout) at that version. */
const versionDetailSchema = z.object({
  id: z.string().optional(),
  kind: z.string().optional(),
  name: z.string(),
  schema: z.unknown(),
  pdf_layout: nullableText,
  version: z.number().int(),
  is_current: z
    .boolean()
    .nullish()
    .transform((value) => value ?? false),
});
/**
 * How many documents were created from each template: `{ data: { "<template_id>": <count> } }`. A template nobody used
 * is absent, so a missing key reads as 0.
 */
const usageSchema = z.object({
  data: z.record(z.string(), z.number().int().nonnegative()),
});
/**
 * The template each document kind starts from for one customer: `{ defaults: { quote, invoice, letter } }`, each a template
 * id or null. A missing kind reads as null, so an older or newer server still parses.
 */
const clientDefaultsSchema = z.object({
  defaults: z.object({
    quote: nullableText,
    invoice: nullableText,
    letter: nullableText,
    receipt: nullableText,
  }),
});
export type ClientTemplateDefaults = z.infer<
  typeof clientDefaultsSchema
>["defaults"];
export type TemplateVersionSummary = z.infer<typeof versionSummarySchema>;
export type TemplateVersionDetail = z.infer<typeof versionDetailSchema>;

const root = (context: RequestContext) => `${orgPath(context)}/document-templates`;

export const documentTemplatesApi = {
  archived: (api: ApiClient, context: RequestContext) => api.request(`${orgPath(context)}/document-template-archives`, { context, schema: z.array(z.object({ id: z.string(), name: z.string(), kind: z.string(), can_delete: z.boolean() })) }),
  restoreArchived: (api: ApiClient, context: RequestContext, id: string) => api.request(`${root(context)}/${encodeURIComponent(id)}/restore`, { context, method: "POST", response: "void" }),
  deleteArchived: (api: ApiClient, context: RequestContext, id: string) => api.request(`${root(context)}/${encodeURIComponent(id)}`, { context, method: "DELETE", response: "void" }),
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
      /** Sent only when the template has one. */
      category?: string;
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
      /** Sent only when it changed; `null` clears it. */
      category?: string | null;
    },
  ) =>
    api.request(`${root(context)}/${encodeURIComponent(id)}`, {
      context,
      method: "PUT",
      body,
      schema: rowSchema,
    }),
  /** `version` is the one the screen holds: a template changed meanwhile is refused (409) instead of deleted. */
  remove: (
    api: ApiClient,
    context: RequestContext,
    id: string,
    version?: number,
  ) =>
    api.request(`${root(context)}/${encodeURIComponent(id)}/archive`, {
      context,
      method: "POST",
      response: "void",
      query: version === undefined ? undefined : { version },
    }),
  setDefault: (
    api: ApiClient,
    context: RequestContext,
    kind: TemplateKind,
    templateId: string | null,
    /** The category the default is for (a letter type). Left out for an uncategorised template: the server then uses the template's own. */
    category?: string | null,
  ) =>
    api.request(`${root(context)}/defaults/${kind}`, {
      context,
      method: "PUT",
      body: category
        ? { template_id: templateId, category }
        : { template_id: templateId },
      schema: pageSchema,
    }),
  /** The saved versions of one template, newest first. */
  versions: async (
    api: ApiClient,
    context: RequestContext,
    id: string,
    signal?: AbortSignal,
  ): Promise<TemplateVersionSummary[]> =>
    (
      await api.request(
        `${root(context)}/${encodeURIComponent(id)}/versions`,
        { context, signal, schema: versionListSchema },
      )
    ).data,
  version: (
    api: ApiClient,
    context: RequestContext,
    id: string,
    version: number,
    signal?: AbortSignal,
  ) =>
    api.request(
      `${root(context)}/${encodeURIComponent(id)}/versions/${version}`,
      { context, signal, schema: versionDetailSchema },
    ),
  /** Documents created from each template (`GET /document-templates/usage`). */
  usage: async (
    api: ApiClient,
    context: RequestContext,
    signal?: AbortSignal,
  ): Promise<Readonly<Record<string, number>>> =>
    (
      await api.request(`${root(context)}/usage`, {
        context,
        signal,
        schema: usageSchema,
      })
    ).data,
  /** The customer's default template per document kind (`GET /clients/{id}/template-defaults`). */
  clientDefaults: async (
    api: ApiClient,
    context: RequestContext,
    clientId: number,
    signal?: AbortSignal,
  ): Promise<ClientTemplateDefaults> =>
    (
      await api.request(
        `${orgPath(context)}/clients/${clientId}/template-defaults`,
        { context, signal, schema: clientDefaultsSchema },
      )
    ).defaults,
  /** Sets (or, with `null`, clears) the customer's default template of one kind; answers the customer's defaults. */
  setClientDefault: async (
    api: ApiClient,
    context: RequestContext,
    clientId: number,
    kind: TemplateKind,
    templateId: string | null,
  ): Promise<ClientTemplateDefaults> =>
    (
      await api.request(
        `${orgPath(context)}/clients/${clientId}/template-defaults`,
        {
          context,
          method: "PUT",
          body: { kind, template_id: templateId },
          schema: clientDefaultsSchema,
        },
      )
    ).defaults,
  /** Makes an older version the current one by writing it as a NEW version; `current` is the version the screen holds (the lock). */
  restore: (
    api: ApiClient,
    context: RequestContext,
    id: string,
    version: number,
    current: number,
  ) =>
    api.request(
      `${root(context)}/${encodeURIComponent(id)}/versions/${version}/restore`,
      { context, method: "POST", body: { version: current }, schema: rowSchema },
    ),
};

// "size" alone is not a size message: a validation line can be "pageConfig.size must be one of A4, LETTER".
const SIZE_WORDS = /\b(?:bytes|too large|too big)\b/i;

/**
 * A 413, or a 422 whose message is about size, means the design is over the backend's per-template size limit: say so
 * in plain words. Any other 422 keeps the server's own validation text (already filtered by `ApiError`).
 */
export function mapTemplateSaveError(error: unknown): unknown {
  if (
    error instanceof ApiError &&
    (error.status === 413 ||
      (error.status === 422 && SIZE_WORDS.test(error.message)))
  )
    return new ApiError(error.status, TOO_LARGE_MESSAGE, {}, { cause: error });
  return error;
}

/* -------------------------------------------------------------- save plan */

export type SaveOp =
  | { type: "delete"; id: string; version?: number }
  | {
      type: "update";
      id: string;
      version: number;
      name: string;
      body: ReturnType<typeof templateBody>;
      /** Present only when the category changed (`null` clears it). */
      category?: string | null;
    }
  | {
      type: "create";
      id: string;
      kind: TemplateKind;
      name: string;
      body: ReturnType<typeof templateBody>;
      /** Present only when the template has one. */
      category?: string;
    }
  | {
      type: "default";
      kind: TemplateKind;
      id: string | null;
      /** The category the default is for; present only for a categorised one. */
      category?: string;
    };

/**
 * What to send so the stored templates (`rows`) become `next`: deletes first (they free names, each with the version that
 * was loaded), then edits of existing templates (each with the version that was loaded, so a template changed elsewhere
 * is refused rather than overwritten), then new templates, then default changes. An unchanged template sends nothing.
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
    if (!kept.has(item.id))
      ops.push({ type: "delete", id: item.id, version: versions.get(item.id) });
  const old = new Map(before.items.map((item) => [item.id, item]));
  for (const item of next.items) {
    const previous = old.get(item.id);
    if (!previous) continue;
    const body = templateBody(item);
    const categoryChanged = categoryOf(previous) !== categoryOf(item);
    if (
      previous.name !== item.name ||
      categoryChanged ||
      JSON.stringify(body) !== JSON.stringify(templateBody(previous))
    )
      ops.push({
        type: "update",
        id: item.id,
        version: versions.get(item.id) ?? 1,
        name: item.name,
        body,
        ...(categoryChanged ? { category: categoryOf(item) } : {}),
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
        ...(categoryOf(item) ? { category: categoryOf(item)! } : {}),
      });
  // One default per (kind, category): every scope that either library has is compared.
  const scopes = new Map<string, { kind: TemplateKind; category: string | null }>();
  for (const lib of [before, next])
    for (const { kind, category } of defaultScopes(lib))
      scopes.set(`${kind} ${category ?? ""}`, { kind, category });
  for (const { kind, category } of scopes.values()) {
    const wanted = defaultIdFor(next, kind, category);
    const was = defaultIdFor(before, kind, category);
    if (wanted === was) continue;
    // A template moved out of its category already gave its default up on the server (the update does it).
    const moved = wanted === null && was !== null
      ? next.items.find((i) => i.id === was)
      : undefined;
    if (moved && categoryOf(moved) !== category) continue;
    ops.push({
      type: "default",
      kind,
      id: wanted,
      ...(category ? { category } : {}),
    });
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
        await documentTemplatesApi.remove(api, context, op.id, op.version);
      else if (op.type === "update")
        await documentTemplatesApi.update(api, context, op.id, {
          version: op.version,
          name: op.name,
          ...op.body,
          ...(op.category !== undefined ? { category: op.category } : {}),
        });
      else if (op.type === "create")
        await documentTemplatesApi.create(api, context, {
          id: op.id,
          kind: op.kind,
          name: op.name,
          ...op.body,
          ...(op.category ? { category: op.category } : {}),
        });
      else
        await documentTemplatesApi.setDefault(
          api,
          context,
          op.kind,
          op.id,
          op.category,
        );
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
  /** The stored `version` of every template as loaded (the lock for saving, deleting and restoring). */
  versions: ReadonlyMap<string, number>;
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
  const versions = useMemo(
    () => new Map((rows ?? []).map((row) => [row.id, row.version])),
    [rows],
  );
  return {
    library,
    loading: query.isPending,
    loadError: query.error ?? "",
    canEdit: can(role, "editTemplates"),
    versions,
  };
}

/**
 * How many documents were created from each own template, by template id. `null` while it loads and whenever it is
 * unknown (an older server answers 404, or the request fails): the gallery then shows no usage at all instead of a
 * wrong "0". A template with no documents is absent from the map.
 */
export function useTemplateUsage(): ReadonlyMap<string, number> | null {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const query = useQuery({
    queryKey: queryKey(context, TEMPLATES_RESOURCE, "usage"),
    queryFn: ({ signal }) =>
      documentTemplatesApi.usage(store.api, context, signal),
    retry: false,
  });
  const data = query.data;
  return useMemo(
    () => (data ? new Map(Object.entries(data)) : null),
    [data],
  );
}

/**
 * The templates a customer's NEW documents start from (`null` while loading, without a customer, or when the request
 * failed: nothing is then said and the organization's default applies). Cached under the template resource, so deleting a
 * template (which clears the customers' defaults of it) refreshes it. `enabled` keeps the request back.
 */
export function useClientTemplateDefaults(
  clientId: number | null | undefined,
  enabled = true,
) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const valid =
    typeof clientId === "number" && Number.isSafeInteger(clientId) && clientId > 0;
  return useQuery({
    queryKey: queryKey(context, TEMPLATES_RESOURCE, "client-defaults", clientId ?? null),
    queryFn: ({ signal }) =>
      documentTemplatesApi.clientDefaults(store.api, context, clientId as number, signal),
    enabled: enabled && valid,
    retry: false,
  });
}

/**
 * `set(clientId, kind, templateId | null)` changes one default of a customer, then refreshes the template data. Resolves
 * `true` on success; owners and admins only (the server stays authoritative). The failure text is on `error`.
 */
export function useSetClientTemplateDefault(
  onError?: (error: unknown) => void,
) {
  const { store } = useAuth();
  const { context, role } = useWorkspace();
  const canEdit = can(role, "editTemplates");
  const action = useResourceAction(onError);
  const { run } = action;
  const set = useCallback(
    (
      clientId: number,
      kind: TemplateKind,
      templateId: string | null,
      message = "Default design saved.",
    ) =>
      canEdit
        ? run(
            () =>
              documentTemplatesApi.setClientDefault(
                store.api,
                context,
                clientId,
                kind,
                templateId,
              ),
            [TEMPLATES_RESOURCE],
            message,
          )
        : Promise.resolve(false),
    [canEdit, run, store, context],
  );
  return useMemo(
    () => ({
      set,
      pending: action.pending,
      canEdit,
      get error() {
        return action.error;
      },
    }),
    [set, action, canEdit],
  );
}

/** The saved versions of one template (newest first); `enabled` keeps the request back until the history is opened. */
export function useTemplateVersions(templateId: string, enabled = true) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, TEMPLATES_RESOURCE, "versions", templateId),
    queryFn: ({ signal }) =>
      documentTemplatesApi.versions(store.api, context, templateId, signal),
    enabled: enabled && templateId !== "",
    retry: false,
  });
}

/** One saved version in full, read-only; a `version` of `null` asks for nothing. */
export function useTemplateVersion(templateId: string, version: number | null) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(
      context,
      TEMPLATES_RESOURCE,
      "version",
      templateId,
      version,
    ),
    queryFn: ({ signal }) =>
      documentTemplatesApi.version(
        store.api,
        context,
        templateId,
        version as number,
        signal,
      ),
    enabled: templateId !== "" && version !== null,
    retry: false,
  });
}

/**
 * `restore(id, version, currentVersion)` makes an older version the current one (the server writes it as a NEW version,
 * so nothing is lost), then refreshes the library and every history list. Resolves `true` on success. The failure text is
 * on `error` (reading it marks it as shown inline and silences the toast); owners and admins only.
 */
export function useRestoreTemplateVersion(onError?: (error: unknown) => void) {
  const { store } = useAuth();
  const { context, role } = useWorkspace();
  const canEdit = can(role, "editTemplates");
  const action = useResourceAction(onError);
  const { run } = action;
  const restore = useCallback(
    (templateId: string, version: number, current: number, message?: string) =>
      canEdit
        ? run(
            () =>
              documentTemplatesApi.restore(
                store.api,
                context,
                templateId,
                version,
                current,
              ),
            [TEMPLATES_RESOURCE],
            message ?? `Version ${version} is now the current version.`,
          )
        : Promise.resolve(false),
    [canEdit, run, store, context],
  );
  return useMemo(
    () => ({
      restore,
      pending: action.pending,
      canEdit,
      get error() {
        return action.error;
      },
    }),
    [restore, action, canEdit],
  );
}

/** Deletes one stored template by id with the version the screen holds, including one the app cannot open (needs repair). */
export function useDeleteStoredTemplate(onError?: (error: unknown) => void) {
  const { store } = useAuth();
  const { context, role } = useWorkspace();
  const canEdit = can(role, "editTemplates");
  const action = useResourceAction(onError);
  const { run } = action;
  const remove = useCallback(
    (id: string, version: number, message = "Template archived.") =>
      canEdit
        ? run(
            () => documentTemplatesApi.remove(store.api, context, id, version),
            [TEMPLATES_RESOURCE],
            message,
          )
        : Promise.resolve(false),
    [canEdit, run, store, context],
  );
  return useMemo(
    () => ({
      remove,
      pending: action.pending,
      get error() {
        return action.error;
      },
    }),
    [remove, action],
  );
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
