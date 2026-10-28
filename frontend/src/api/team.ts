import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import { memberSchema, roleSchema } from "./contracts";
import { orgPath } from "./organizations";
import type {
  MemberPayload,
  ResetPasswordPayload,
  UpdateMemberRolePayload,
} from "./generated";
const memberPath = (context: RequestContext, id: number) =>
  `${orgPath(context)}/members/${id}`;
export const teamApi = {
  list: (api: ApiClient, context: RequestContext, signal?: AbortSignal) =>
    api.request(`${orgPath(context)}/members`, {
      context,
      signal,
      schema: z.array(memberSchema),
    }),
  add: (api: ApiClient, context: RequestContext, body: MemberPayload) =>
    api.request(`${orgPath(context)}/members`, {
      context,
      method: "POST",
      body,
      schema: memberSchema,
    }),
  role: (
    api: ApiClient,
    context: RequestContext,
    id: number,
    body: UpdateMemberRolePayload,
  ) =>
    api.request(`${memberPath(context, id)}/role`, {
      context,
      method: "PUT",
      body,
      schema: z.object({ status: z.string(), role: roleSchema }),
    }),
  password: (
    api: ApiClient,
    context: RequestContext,
    id: number,
    body: ResetPasswordPayload,
  ) =>
    api.request(`${memberPath(context, id)}/password`, {
      context,
      method: "PUT",
      body,
      schema: z.object({
        user_id: z.number().int().safe(),
        new_password: z.string().min(1),
      }),
    }),
  remove: (api: ApiClient, context: RequestContext, id: number) =>
    api.request(`${memberPath(context, id)}`, {
      context,
      method: "DELETE",
      response: "void",
    }),
};
