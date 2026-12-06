import { z } from "zod";
import type { ClientPayload } from "../../api/generated";
import {
  addressFormSchemaFields,
  mergeAddressMeta,
  readAddressComponents,
  validateStructuredAddress,
} from "../../domain/address";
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
const clientFormObjectSchema = z.object({
  name: requiredText,
  display_name: z.string().default(""),
  salutation: z.string().default(""),
  contact_name: z.string().default(""),
  email: optionalEmail,
  phone: z.string().default(""),
  ...addressFormSchemaFields,
  industry: z.string().default(""),
  website: optionalWebsite,
  notes: z.string().default(""),
  tax_id: z.string().trim().max(50, "Use 50 characters or fewer").default(""),
  status: z.string().default("Active"),
});
export const clientFormSchema = clientFormObjectSchema.superRefine(
  validateStructuredAddress,
);
export const clientDialogFormSchema = clientFormObjectSchema
  .required()
  .superRefine(validateStructuredAddress);
export type ClientForm = z.infer<typeof clientFormSchema>;
export function clientDefaults(
  current?: {
    name?: string;
    contact_name?: string;
    email?: string;
    phone?: string;
    address?: string;
    industry?: string;
    website?: string;
    tax_id?: string;
    notes?: string;
    status?: string;
    meta_json?: Record<string, unknown>;
  },
  defaultCountry = "",
): ClientForm {
  const addr = readAddressComponents(current?.meta_json);
  return {
    name: current?.name ?? "",
    display_name: String(current?.meta_json?.display_name ?? ""),
    salutation: String(current?.meta_json?.salutation ?? ""),
    contact_name: current?.contact_name ?? "",
    email: current?.email ?? "",
    phone: current?.phone ?? "",
    address: current?.address ?? "",
    address_line1: addr.address_line1 ?? "",
    address_line2: addr.address_line2 ?? "",
    city: addr.city ?? "",
    state: addr.state ?? "",
    state_code: addr.state_code ?? "",
    postal_code: addr.postal_code ?? "",
    country: addr.country || defaultCountry,
    industry: current?.industry ?? "",
    website: current?.website ?? "",
    tax_id: current?.tax_id ?? "",
    notes: current?.notes ?? "",
    status: current?.status ?? "Active",
  };
}
export function clientPayload(
  v: z.input<typeof clientFormSchema>,
  current?: { meta_json: Record<string, unknown> },
): ClientPayload {
  const {
    display_name,
    salutation,
    address,
    address_line1,
    address_line2,
    city,
    state,
    state_code,
    postal_code,
    country,
    ...body
  } = v;
  const merged = mergeAddressMeta(
    current?.meta_json,
    { address_line1, address_line2, city, state, state_code, postal_code, country },
    address,
  );
  return {
    ...body,
    address: merged.address,
    meta_json: {
      ...merged.meta_json,
      display_name: (display_name ?? "").trim(),
      salutation: (salutation ?? "").trim(),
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
