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
  overdue_minor: minor.optional().default(0),
  bill_count: z.number().int().optional().default(0),
  overdue_bill_count: z.number().int().optional().default(0),
});
export type Supplier = z.infer<typeof supplierSchema>;

export const suppliersListSchema = z.object({
  data: z.array(supplierSchema),
  count: z.number().int(),
  total_payable_minor: minor,
  total_overdue_minor: minor.optional().default(0),
});
export type SuppliersList = z.infer<typeof suppliersListSchema>;

export const purchaseEntrySchema = z.object({
  id: z.number().int(),
  org_id: z.number().int(),
  supplier_id: z.number().int(),
  entry_type: z.enum(["BILL", "PAYMENT"]),
  direction: z.enum(["CREDIT", "DEBIT"]),
  amount_minor: minor,
  tax_minor: minor.optional().default(0),
  tax_rate: z.number().optional().default(0),
  tax_category: z.string().nullish(),
  currency: text,
  entry_date: text,
  due_date: z.string().nullish(),
  reference_no: text,
  method: z.string().nullish(),
  note: text,
  status: z.string().optional().default("POSTED"),
  project_id: z.number().int().nullish(),
  items_json: z.unknown().optional(),
  meta_json: metadataSchema.optional(),
  unpaid_minor: minor.optional().default(0),
  overdue: z.boolean().optional().default(false),
});
export type PurchaseEntry = z.infer<typeof purchaseEntrySchema>;

export const supplierStatementSchema = z.object({
  supplier: supplierSchema,
  entries: z.array(purchaseEntrySchema),
  summary: z.object({
    total_billed_minor: minor,
    total_paid_minor: minor,
    balance_minor: minor,
    overdue_minor: minor.optional().default(0),
    overdue_bill_count: z.number().int().optional().default(0),
  }),
});
export type SupplierStatement = z.infer<typeof supplierStatementSchema>;

export const supplierAttachmentSchema = z.object({
  id: z.number().int(),
  owner_type: text,
  owner_id: z.number().int(),
  filename: text,
  mime_type: text,
  size_bytes: z.number().int(),
  created_at: text,
});
export type SupplierAttachment = z.infer<typeof supplierAttachmentSchema>;

export type CreateSupplierPayload = {
  name: string;
  phone?: string;
  email?: string;
  tax_id?: string;
  payment_terms_days?: number;
  address?: string;
  notes?: string;
  status?: string;
  meta_json?: Record<string, unknown>;
};

export type UpdateSupplierPayload = Partial<CreateSupplierPayload>;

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
  meta_json?: Record<string, unknown>;
};

export type PurchaseEntryUpdatePayload = {
  entry_date?: string;
  due_date?: string;
  reference_no?: string;
  method?: string;
  note?: string;
  project_id?: number;
  meta_json?: Record<string, unknown>;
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
  archived(api: ApiClient, context: RequestContext, q: string, offset: number) {
    return api.request(`${orgPath(context)}/suppliers/archived`, {
      context, query: { q: q.trim() || undefined, offset },
      schema: z.array(z.object({ id: z.number().int(), name: z.string() })),
    });
  },
  list(api: ApiClient, context: RequestContext, search = "", category = "") {
    const query: Record<string, string | undefined> = {
      search: search.trim() || undefined,
      category: category.trim() || undefined,
    };
    return api.request(`${orgPath(context)}/suppliers`, {
      query: query.search || query.category ? query : undefined,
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
  updateEntry(
    api: ApiClient,
    context: RequestContext,
    supplierId: number,
    entryId: number,
    body: PurchaseEntryUpdatePayload,
  ) {
    return api.request(
      `${orgPath(context)}/suppliers/${supplierId}/entries/${entryId}`,
      {
        method: "PUT",
        body,
        context,
        schema: supplierStatementSchema,
      },
    );
  },
  voidEntry(
    api: ApiClient,
    context: RequestContext,
    supplierId: number,
    entryId: number,
  ) {
    return api.request(
      `${orgPath(context)}/suppliers/${supplierId}/entries/${entryId}/void`,
      {
        method: "POST",
        context,
        schema: supplierStatementSchema,
      },
    );
  },
  listAttachments(
    api: ApiClient,
    context: RequestContext,
    supplierId: number,
  ) {
    return api.request(`${orgPath(context)}/suppliers/${supplierId}/attachments`, {
      context,
      schema: z.array(supplierAttachmentSchema),
    });
  },
  uploadAttachment(
    api: ApiClient,
    context: RequestContext,
    supplierId: number,
    file: File,
  ) {
    const body = new FormData();
    body.append("file", file);
    return api.request(`${orgPath(context)}/suppliers/${supplierId}/attachments`, {
      method: "POST",
      body,
      context,
      schema: supplierAttachmentSchema,
    });
  },
  deleteAttachment(
    api: ApiClient,
    context: RequestContext,
    attachmentId: number,
  ) {
    return api.request(`${orgPath(context)}/attachments/${attachmentId}`, {
      method: "DELETE",
      context,
      response: "void",
    });
  },
  attachmentDownloadPath(context: RequestContext, attachmentId: number) {
    return `${orgPath(context)}/attachments/${attachmentId}/content`;
  },
  downloadAttachment(
    api: ApiClient,
    context: RequestContext,
    attachmentId: number,
  ) {
    return api.request(`${orgPath(context)}/attachments/${attachmentId}/content`, {
      context,
      response: "blob",
    });
  },
};

export function useSuppliers(search = "", category = "") {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "suppliers", "list", search, category),
    queryFn: () => suppliersApi.list(store.api, context, search, category),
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

export function useSupplierAttachments(supplierId: number, enabled = true) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "suppliers", "attachments", supplierId),
    queryFn: () => suppliersApi.listAttachments(store.api, context, supplierId),
    enabled: enabled && Number.isFinite(supplierId) && supplierId > 0,
  });
}
