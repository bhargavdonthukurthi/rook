import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import { orgPath } from "./organizations";

export const customFieldTypeSchema = z.enum([
  "text",
  "number",
  "date",
  "select",
  "boolean",
]);
export type CustomFieldType = z.infer<typeof customFieldTypeSchema>;

export const customFieldDefinitionSchema = z.object({
  id: z.number().int(),
  org_id: z.number().int(),
  entity_type: z.string(),
  field_key: z.string(),
  label: z.string(),
  field_type: customFieldTypeSchema,
  required: z.boolean(),
  options: z.array(z.string()),
  created_by_user_id: z.number().int().nullable().optional(),
  created_at: z.string(),
});
export type CustomFieldDefinition = z.infer<typeof customFieldDefinitionSchema>;

export type CreateCustomFieldBody = {
  entity_type: string;
  label: string;
  field_type: CustomFieldType;
  required: boolean;
  options: string[];
};

export const customFieldsApi = {
  list: (
    api: ApiClient,
    context: RequestContext,
    entityType: string,
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/custom-fields`, {
      context,
      query: { entity_type: entityType },
      signal,
      schema: z.array(customFieldDefinitionSchema),
    }),

  create: (
    api: ApiClient,
    context: RequestContext,
    body: CreateCustomFieldBody,
  ) =>
    api.request(`${orgPath(context)}/custom-fields`, {
      context,
      method: "POST",
      body,
      schema: customFieldDefinitionSchema,
      refresh: false,
    }),
};
