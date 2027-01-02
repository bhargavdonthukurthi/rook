import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import { orgPath } from "./organizations";

export const subscriptionInvoiceSchema = z.object({
  id: z.number().int(),
  invoice_number: z.string(),
  currency: z.string(),
  total_minor: z.number().int(),
  amount_paid_minor: z.number().int(),
  status: z.string(),
  due_at: z.string().nullable().optional(),
  paid_at: z.string().nullable().optional(),
  created_at: z.string(),
});

export const orgBillingResponseSchema = z.object({
  entitlements: z.object({
    org_id: z.number().int(),
    access_allowed: z.boolean(),
    restriction_reason: z.string().nullable().optional(),
    subscription: z
      .object({
        subscription_id: z.number().int(),
        plan_code: z.string(),
        plan_name: z.string(),
        plan_version_id: z.number().int(),
        version_number: z.number().int(),
        status: z.string(),
        billing_mode: z.string(),
        currency: z.string(),
        billing_interval: z.string(),
        effective_price_minor: z.number().int(),
        discount_bps: z.number().int(),
        current_period_end: z.string().nullable().optional(),
        trial_ends_at: z.string().nullable().optional(),
        grace_ends_at: z.string().nullable().optional(),
        cancel_at_period_end: z.boolean(),
      })
      .nullable()
      .optional(),
    entitlements: z.record(z.string(), z.unknown()),
    overrides_applied: z.array(z.string()),
    enabled_modules: z.array(z.string()),
    usage: z.object({
      active_users: z.number().int(),
      employees: z.number().int(),
      documents_this_month: z.number().int(),
      storage_bytes: z.number().int(),
    }),
  }),
  invoices: z.array(subscriptionInvoiceSchema),
});

export const checkoutSessionResponseSchema = z.object({
  session: z.object({
    provider: z.string(),
    session_id: z.string(),
    checkout_url: z.string(),
  }),
});

export type OrgBillingResponse = z.infer<typeof orgBillingResponseSchema>;
export type SubscriptionInvoice = z.infer<typeof subscriptionInvoiceSchema>;

export const subscriptionBillingApi = {
  get: (api: ApiClient, context: RequestContext, signal?: AbortSignal) =>
    api.request(`${orgPath(context)}/billing`, {
      context,
      signal,
      schema: orgBillingResponseSchema,
    }),
  createCheckout: (
    api: ApiClient,
    context: RequestContext,
    body: {
      invoice_id: number;
      provider: "stripe" | "razorpay";
      return_url: string;
    },
  ) =>
    api.request(`${orgPath(context)}/billing/checkout`, {
      context,
      method: "POST",
      body,
      schema: checkoutSessionResponseSchema,
    }),
};
