import { useCallback, useMemo } from "react";
import { useAuth } from "../auth/provider";
import { can } from "../auth/permissions";
import { useWorkspace } from "../app/workspace-context";
import { ApiClient, type RequestContext } from "./client";
import { ApiError } from "./errors";
import { useResourceAction } from "./resource-hooks";
import { settingsApi } from "./settings";
import type { Organization } from "./contracts";
import { organizationPayload } from "../features/settings/schemas";
import {
  TOO_LARGE_MESSAGE,
  readLibrary,
  usageHint,
  writeLibrary,
  type TemplateLibrary,
  type UsageHint,
} from "../features/documents/templates/template-model";

/**
 * The organization's document template library. It lives inside `organization.meta_json.document_templates`, so it is
 * read from the organization the workspace already holds (no extra request) and saved through the same organization
 * update endpoint Settings uses.
 */

/** A 413 or 422 on this save means the `meta_json` is over the backend cap: say so in plain words. */
export function mapTemplateSaveError(error: unknown): unknown {
  if (error instanceof ApiError && (error.status === 413 || error.status === 422))
    return new ApiError(error.status, TOO_LARGE_MESSAGE, {}, { cause: error });
  return error;
}

/** Saves the whole library: the organization update with `meta_json` carrying every other key unchanged. */
export async function saveTemplateLibrary(
  api: ApiClient,
  context: RequestContext,
  organization: Organization,
  library: TemplateLibrary,
) {
  try {
    return await settingsApi.saveOrganization(
      api,
      context,
      organizationPayload(organization, {
        meta_json: writeLibrary(organization.meta_json, library),
      }),
    );
  } catch (error) {
    throw mapTemplateSaveError(error);
  }
}

export interface DocumentTemplates {
  library: TemplateLibrary;
  /** The organization `meta_json` the library was read from (needed for the size budget). */
  orgMeta: Record<string, unknown>;
  usage: UsageHint;
  /** Owner and admin only; the server stays authoritative. */
  canEdit: boolean;
}

export function useDocumentTemplates(): DocumentTemplates {
  const { organization, role } = useWorkspace();
  const orgMeta = organization.meta_json;
  const library = useMemo(() => readLibrary(orgMeta), [orgMeta]);
  const usage = useMemo(() => usageHint(library, orgMeta), [library, orgMeta]);
  return { library, orgMeta, usage, canEdit: can(role, "editTemplates") };
}

/**
 * `save(library)` writes the library and refreshes the organization; it resolves `true` on success and `false` when it
 * failed, was refused for the role, or the workspace changed. The failure text is on `error` (and a toast; reading `error`
 * marks it as shown inline and silences the toast). `onError` receives the raw failure, for a screen that words it itself.
 */
export function useSaveTemplateLibrary(onError?: (error: unknown) => void) {
  const { store } = useAuth();
  const { context, organization, role } = useWorkspace();
  const canEdit = can(role, "editTemplates");
  const action = useResourceAction(onError);
  const { run } = action;
  const save = useCallback(
    (library: TemplateLibrary, message = "Template saved.") =>
      canEdit
        ? run(
            () => saveTemplateLibrary(store.api, context, organization, library),
            ["organization"],
            message,
          )
        : Promise.resolve(false),
    [canEdit, run, store, context, organization],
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
