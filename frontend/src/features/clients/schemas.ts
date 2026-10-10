import { z } from "zod";
import type { ClientPayload } from "../../api/generated";
import { requiredText } from "../settings/schemas";
export const clientFormSchema = z.object({
  name: requiredText,
  display_name: z.string().default(""),
  salutation: z.string().default(""),
  contact_name: z.string().default(""),
  email: z.string().default(""),
  phone: z.string().default(""),
  address: z.string().default(""),
  industry: z.string().default(""),
  website: z.string().default(""),
  notes: z.string().default(""),
  status: z.string().default("Active"),
});
export type ClientForm = z.infer<typeof clientFormSchema>;
export function clientPayload(
  v: ClientForm,
  current?: { meta_json: Record<string, unknown> },
): ClientPayload {
  const { display_name, salutation, ...body } = v;
  return {
    ...body,
    meta_json: {
      ...current?.meta_json,
      display_name: display_name.trim(),
      salutation: salutation.trim(),
    },
  };
}
export function clientDisplayName(c: {
  name: string;
  meta_json: Record<string, unknown>;
}): string {
  const value = c.meta_json.display_name;
  return typeof value === "string" && value.trim() ? value.trim() : c.name;
}
