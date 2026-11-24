import { z } from "zod";
import type { ClientPayload } from "../../api/generated";
import { requiredText } from "../settings/schemas";
/** Statuses the client form can save; the status filter adds any other stored value it finds. */
export const clientStatuses = ["Active", "Inactive"] as const;
/**
 * Website values are saved as typed (the server stays authoritative); this only checks that the
 * text can be opened as an http(s) address, with or without the scheme.
 */
export function websiteHref(value: string): string | undefined {
  const text = value.trim();
  if (!text || /\s/.test(text)) return undefined;
  const candidate = /^[a-z][a-z\d+.-]*:\/\//i.test(text)
    ? text
    : `https://${text}`;
  try {
    const url = new URL(candidate);
    const host = url.hostname;
    if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
    if (!host.includes(".") && host !== "localhost") return undefined;
    return candidate;
  } catch {
    return undefined;
  }
}
const optionalEmail = z
  .string()
  .default("")
  .refine(
    (value) => !value.trim() || z.email().safeParse(value.trim()).success,
    "Enter a valid email address",
  );
const optionalWebsite = z
  .string()
  .default("")
  .refine(
    (value) => !value.trim() || websiteHref(value) !== undefined,
    "Enter a valid website, such as example.com",
  );
export const clientFormSchema = z.object({
  name: requiredText,
  display_name: z.string().default(""),
  salutation: z.string().default(""),
  contact_name: z.string().default(""),
  email: optionalEmail,
  phone: z.string().default(""),
  address: z.string().default(""),
  industry: z.string().default(""),
  website: optionalWebsite,
  notes: z.string().default(""),
  tax_id: z.string().trim().max(50, "Use 50 characters or fewer").default(""),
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
