import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { ApiClient, type RequestContext } from "./client";
import { orgPath } from "./organizations";
import { useAuth } from "../auth/provider";
import { useWorkspace } from "../app/workspace-context";
import { queryKey } from "../auth/session";
import { keepPreviousWithin } from "./placeholder";

import { metadataSchema } from "./resource-schemas";

const text = z
  .string()
  .nullish()
  .transform((value) => value ?? "");

const minor = z.number().int().safe();

export const supplierSchema = z.object({
  id: z.number().int(),
  org_id: z.number().int(),
  name: text,
  phone: text,
  email: text,
  tax_id: text,
  payment_terms_days: z.number().int().default(30),
  address: text,
  notes: text,
  status: text,
  archived_at: z.string().nullish(),
  meta_json: metadataSchema,
  total_billed_minor: minor.optional().default(0),
  total_paid_minor: minor.optional().default(0),
  payable_minor: minor.optional().default(0),
  bill_count: z.number().int().optional().default(0),
});
export type Supplier = z.infer<typeof supplierSchema>;

export const suppliersListSchema = z.object({
  data: z.array(supplierSchema),
  count: z.number().int(),
  total_payable_minor: minor,
});
export type SuppliersList = z.infer<typeof suppliersListSchema>;

export const purchaseEntrySchema = z.object({
  id: z.number().int(),
  org_id: z.number().int(),
  supplier_id: z.number().int(),
  entry_type: z.enum(["BILL", "PAYMENT"]),
  direction: z.enum(["CREDIT", "DEBIT"]),
  amount_minor: minor,
  currency: text,
  entry_date: text,
  due_date: z.string().nullish(),
  reference_no: text,
  method: z.string().nullish(),
  note: text,
  project_id: z.number().int().nullish(),
  items_json: z.unknown().optional(),
});
export type PurchaseEntry = z.infer<typeof purchaseEntrySchema>;

export const supplierStatementSchema = z.object({
  supplier: supplierSchema,
  entries: z.array(purchaseEntrySchema),
  summary: z.object({
    total_billed_minor: minor,
    total_paid_minor: minor,
    balance_minor: minor,
  }),
});
export type SupplierStatement = z.infer<typeof supplierStatementSchema>;

export type CreateSupplierPayload = {
  name: string;
  phone?: string;
  email?: string;
  tax_id?: string;
  payment_terms_days?: number;
  address?: string;
  notes?: string;
  meta_json?: Record<string, unknown>;
};

export type UpdateSupplierPayload = Partial<CreateSupplierPayload> & {
  status?: string;
};

export type PurchaseBillPayload = {
  entry_date: string;
  due_date?: string;
  reference_no?: string;
  note?: string;
  lines?: {
    item_id?: number;
    description: string;
    quantity: number;
    unit_cost_minor: number;
  }[];
  amount_minor?: number;
  paid_now_minor?: number;
  method?: string;
  project_id?: number;
};

export type SupplierPaymentPayload = {
  entry_date: string;
  amount_minor: number;
  method: string;
  reference_no?: string;
  note?: string;
};

export const supplierResources = ["suppliers", "items", "stock", "reports"] as const;

export const suppliersApi = {
  list(api: ApiClient, context: RequestContext, search = "") {
    return api.request(`${orgPath(context)}/suppliers`, {
      query: search.trim() ? { search: search.trim() } : undefined,
      context,
      schema: suppliersListSchema,
    });
  },
  create(api: ApiClient, context: RequestContext, body: CreateSupplierPayload) {
    return api.request(`${orgPath(context)}/suppliers`, {
      method: "POST",
      body,
      context,
      schema: supplierSchema,
    });
  },
  update(
    api: ApiClient,
    context: RequestContext,
    supplierId: number,
    body: UpdateSupplierPayload,
  ) {
    return api.request(`${orgPath(context)}/suppliers/${supplierId}`, {
      method: "PATCH",
      body,
      context,
      schema: supplierSchema,
    });
  },
  detail(api: ApiClient, context: RequestContext, supplierId: number) {
    return api.request(`${orgPath(context)}/suppliers/${supplierId}`, {
      context,
      schema: supplierStatementSchema,
    });
  },
  remove(api: ApiClient, context: RequestContext, supplierId: number) {
    return api.request(`${orgPath(context)}/suppliers/${supplierId}`, {
      method: "DELETE",
      context,
    });
  },
  archive(api: ApiClient, context: RequestContext, supplierId: number) {
    return api.request(`${orgPath(context)}/suppliers/${supplierId}/archive`, { method: "POST", context, schema: supplierSchema });
  },
  restore(api: ApiClient, context: RequestContext, supplierId: number) {
    return api.request(`${orgPath(context)}/suppliers/${supplierId}/restore`, { method: "POST", context, schema: supplierSchema });
  },
  recordBill(
    api: ApiClient,
    context: RequestContext,
    supplierId: number,
    body: PurchaseBillPayload,
  ) {
    return api.request(
      `${orgPath(context)}/suppliers/${supplierId}/bills`,
      {
        method: "POST",
        body,
        context,
        schema: supplierStatementSchema,
      },
    );
  },
  recordPayment(
    api: ApiClient,
    context: RequestContext,
    supplierId: number,
    body: SupplierPaymentPayload,
  ) {
    return api.request(
      `${orgPath(context)}/suppliers/${supplierId}/payments`,
      {
        method: "POST",
        body,
        context,
        schema: supplierStatementSchema,
      },
    );
  },
};

export function useSuppliers(search = "") {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "suppliers", "list", search),
    queryFn: () => suppliersApi.list(store.api, context, search),
    placeholderData: keepPreviousWithin([context.orgId]),
  });
}

export function useSupplierStatement(supplierId: number) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "suppliers", "detail", supplierId),
    queryFn: () => suppliersApi.detail(store.api, context, supplierId),
    enabled: Number.isFinite(supplierId) && supplierId > 0,
  });
}
