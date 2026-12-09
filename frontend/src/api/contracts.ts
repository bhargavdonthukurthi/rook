import { z } from "zod";
export const roleSchema = z.enum([
  "owner",
  "admin",
  "member",
  "cashier",
  "viewer",
  "employee",
]);
/** Roles a manager can hand out. `employee` is created only by accepting a worker invite. */
export const assignableRoleSchema = roleSchema.exclude(["employee"]);
export type Role = z.infer<typeof roleSchema>;
export const idSchema = z
  .number()
  .int()
  .nonnegative()
  .max(Number.MAX_SAFE_INTEGER);
export const userSchema = z.object({
  id: idSchema,
  username: z
    .string()
    .nullish()
    .transform((v) => v ?? ""),
  display_name: z
    .string()
    .nullish()
    .transform((v) => v ?? ""),
  email: z.string().nullable(),
  is_super_admin: z
    .union([z.literal(0), z.literal(1), z.boolean()])
    .nullish()
    .transform((v) => v === 1 || v === true),
});
export const orgRefSchema = z.object({
  id: idSchema,
  slug: z.string(),
  name: z.string(),
  role: roleSchema,
});
export const identitySchema = z.object({
  user: userSchema,
  organizations: z.array(orgRefSchema),
});
export const tokenSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  session_id: z.string().min(1),
  token_type: z.literal("bearer"),
  expires_in: z.number().positive(),
});
export const loginSchema = identitySchema.extend({ tokens: tokenSchema });
export const refreshSchema = z.object({
  tokens: tokenSchema,
  user: userSchema.optional(),
  organizations: z.array(orgRefSchema).optional(),
});
export const orgSchema = z
  .object({
    id: idSchema,
    name: z.string(),
    slug: z.string(),
    currency: z.string(),
    /** IANA zone name (docs/retail-api-contract.md, Timezone). An older server omits it, which reads as UTC. */
    timezone: z.string().optional(),
    brand_color: z.string().optional(),
    business_type: z.string(),
    plan_id: z.string(),
    // Optional sales tax on customer-account sales (docs/retail-api-contract.md, "Sales tax"): additive, so an older
    // response without them parses and reads as "tax off".
    account_sales_tax_enabled: z
      .union([z.boolean(), z.literal(0), z.literal(1)])
      .nullable()
      .transform((v) => (v === null ? null : v === true || v === 1))
      .optional(),
    account_sales_prices_include_tax: z
      .union([z.boolean(), z.literal(0), z.literal(1)])
      .nullable()
      .transform((v) => (v === null ? null : v === true || v === 1))
      .optional(),
    account_sales_tax_rate: z.number().finite().nullish(),
    account_sales_tax_label: z.string().nullish(),
    account_sales_default_tax_rate: z.number().finite().nullish(),
    // Customer credit policy and bill number prefixes (docs/retail-api-contract.md, "Credit terms and limits", "Bill numbers"):
    // additive, so an older response without them parses and reads as policy "off" and the S- / R- / RT- prefixes.
    credit_limit_policy: z.string().nullish(),
    account_sale_prefix: z.string().nullish(),
    account_receipt_prefix: z.string().nullish(),
    account_return_prefix: z.string().nullish(),
    meta_json: z
      .union([z.record(z.string(), z.unknown()), z.string()])
      .transform((v) => {
        if (typeof v !== "string") return v;
        try {
          const parsed: unknown = JSON.parse(v);
          return parsed && typeof parsed === "object" && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : {};
        } catch {
          return {};
        }
      }),
  })
  .passthrough();
export const deletedOrgSchema = z
  .object({
    id: idSchema,
    name: z.string(),
    slug: z.string(),
    deleted_at: z.string().nullable().optional(),
    purge_after: z.string().nullable().optional(),
  })
  .passthrough();
export const memberSchema = z.object({
  user_id: idSchema,
  username: z.string().nullish(),
  display_name: z.string(),
  email: z.string().nullable(),
  role: roleSchema,
  joined_at: z.string().optional(),
});
export type Identity = z.infer<typeof identitySchema>;
export type OrgRef = z.infer<typeof orgRefSchema>;
export type Organization = z.infer<typeof orgSchema>;
export type Member = z.infer<typeof memberSchema>;
export type Tokens = z.infer<typeof tokenSchema>;
export type User = z.infer<typeof userSchema>;
