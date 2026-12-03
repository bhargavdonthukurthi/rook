import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import { deletedOrgSchema, orgSchema } from "./contracts";
import type { OrganizationPayload, ModuleUpdatePayload } from "./generated";
export function orgPath(context: RequestContext): string {
  if (context.orgId === null)
    throw new Error("An organization context is required");
  return `/organizations/${context.orgId}`;
}
export const organizationsApi = {
  get: (api: ApiClient, context: RequestContext, signal?: AbortSignal) =>
    api.request(orgPath(context), { context, signal, schema: orgSchema }),
  modules: (api: ApiClient, context: RequestContext, signal?: AbortSignal) =>
    api.request(`${orgPath(context)}/modules`, {
      context,
      signal,
      schema: z.array(z.string()),
    }),
  create: (
    api: ApiClient,
    context: RequestContext,
    body: OrganizationPayload,
  ) =>
    api.request("/organizations", {
      context,
      method: "POST",
      body,
      schema: orgSchema,
    }),
  deleted: (api: ApiClient, context: RequestContext, signal?: AbortSignal) =>
    api.request("/deleted-organizations", {
      context,
      signal,
      schema: z.array(deletedOrgSchema),
    }),
  restore: (api: ApiClient, context: RequestContext, id: number) =>
    api.request(`/deleted-organizations/${id}/restore`, {
      context,
      method: "POST",
      schema: z.object({ status: z.string() }).passthrough(),
    }),
  updateModules: (
    api: ApiClient,
    context: RequestContext,
    body: ModuleUpdatePayload,
  ) =>
    api.request(`${orgPath(context)}/modules`, {
      context,
      method: "PUT",
      body,
      schema: z.array(z.string()),
    }),
  applyPreset: (
    api: ApiClient,
    context: RequestContext,
    body: {
      business_type: string;
      enabled_modules?: string[];
      dry_run?: boolean;
    },
  ) =>
    api.request(`${orgPath(context)}/apply-preset`, {
      context,
      method: "POST",
      body,
      schema: z
        .object({
          business_type: z.string(),
          enabled_modules: z.array(z.string()),
        })
        .passthrough(),
    }),
};
