import { isRatesOnly } from "../../domain/quote-pricing";
import { z } from "zod";
import { idSchema, type Organization } from "../../api/contracts";
import {
  metadataSchema,
  rowText,
  rowNumber,
  type Project,
  type Client,
} from "../../api/resource-schemas";
import type {
  ContractItemPayload,
  GenerateContractInvoicePayload,
} from "../../api/generated";
import {
  safeMinor,
  sumMinor,
  toMinor,
  exponentForCurrency,
  fromMinor,
} from "../../domain/money";
import { dateOnly } from "../../domain/dates";
import { formatNumber } from "../../domain/number-format";
import { documentDraft, type DocumentDraft } from "../../domain/document";
import {
  toDraft,
  savedMinor,
  effectiveCurrency,
  calendarToday,
  addDays,
  type DocumentRow,
} from "../documents/public";
const minor = z.number().int().safe();
export const contractSchema = z.object({
  id: idSchema,
  org_id: idSchema,
  project_id: idSchema,
  client_id: idSchema.nullish(),
  source_quote_id: idSchema.nullish(),
  contract_number: z.string(),
  title: z.string(),
  contract_type: z.string().default("CLIENT"),
  billing_model: z.string().default("PROGRESS_SOV"),
  billing_category: z.string().optional(),
  lump_sum_billing_source: z.string().default("MILESTONES"),
  currency: z.string(),
  original_value_minor: minor,
  revised_value_minor: minor,
  approved_change_orders_minor: minor.default(0),
  estimated_value_minor: minor.nullish(),
  lpo_cap_minor: minor.nullish(),
  tax_percent_milli: z.number().int().safe().default(0),
  tax_percent: rowNumber.optional(),
  retention_percent: rowNumber,
  retention_percent_milli: z.number().int().safe().optional(),
  bill_unworked_public_holidays: z.boolean().default(true),
  bill_worked_holiday_premium: z.boolean().default(true),
  status: z.string().default("ACTIVE"),
  authorization_method: rowText.optional(),
  authorization_ref: rowText.optional(),
  authorized_at: z.string().nullish(),
  signed_at: z.string().nullish(),
  start_date: z.string(),
  end_date: z.string().nullish(),
  payment_terms: rowText,
  billing_frequency: z.string().default("MONTHLY"),
  notes: rowText,
  meta_json: metadataSchema,
  billed_minor: minor.optional(),
  remaining_minor: minor.optional(),
});
export type Contract = z.infer<typeof contractSchema>;
export const tradeRateSchema = z.object({
  id: idSchema,
  org_id: idSchema,
  contract_id: idSchema,
  trade: z.string(),
  billing_unit: z.enum(["HOURLY", "DAILY", "MONTHLY"]).catch("HOURLY"),
  normal_rate_minor: minor,
  overtime_rate_minor: minor,
  holiday_rate_minor: minor,
  holiday_ot_rate_minor: minor.default(0),
  extra_day_rate_minor: minor.default(0),
  minimum_hours_milli: z.number().int().safe().default(0),
  standard_hours_per_day_milli: z.number().int().safe().default(8000),
  part_day_rule: z.string().default("PRO_RATA_HOURS"),
  half_day_threshold_milli: z.number().int().safe().default(4000),
  currency: z.string().default("AED"),
});
export type TradeRate = z.infer<typeof tradeRateSchema>;
export const itemSchema = z.object({
  id: idSchema,
  org_id: idSchema,
  contract_id: idSchema,
  item_number: rowText,
  description: z.string(),
  item_type: z.string().default("SOV"),
  unit_of_measure: z.string().default("UNITS"),
  quantity: rowNumber,
  unit_rate_minor: minor,
  total_amount_minor: minor,
  billed_amount_minor: minor,
  progress_percent: rowNumber,
  retention_applicable: z.boolean().default(true),
  status: z.string().default("PENDING"),
  sort_order: z.number().int().safe().default(0),
  available_billable_minor: minor.optional(),
});
export type ContractItem = z.infer<typeof itemSchema>;
export const changeOrderSchema = z.object({
  id: idSchema,
  org_id: idSchema,
  contract_id: idSchema,
  change_order_number: z.string(),
  title: z.string(),
  description: rowText,
  amount_minor: minor,
  budget_delta_minor: minor.nullish(),
  budget_delta: rowNumber.nullish(),
  applied_to_totals: z.boolean().optional(),
  applied_at: z.string().nullish(),
  reversed_at: z.string().nullish(),
  time_extension_days: z.number().int().safe().default(0),
  status: z.string(),
  requested_date: z.string().nullish(),
  effective_date: z.string().nullish(),
  approved_date: z.string().nullish(),
  meta_json: metadataSchema,
});
export type ChangeOrder = z.infer<typeof changeOrderSchema>;
export const unbilledSchema = z.object({
  contract: contractSchema,
  billing_category: z.string().optional(),
  lump_sum_billing_source: z.string().optional(),
  billing_blocked_reason: z.string().nullish(),
  revised_value_minor: minor.optional(),
  remaining_billable_minor: minor.optional(),
  billed_to_date_minor: minor.optional(),
  lpo_cap_minor: minor.nullish(),
  lpo_cap_exceeded: z.boolean().optional(),
  unbilled_timesheets: z.array(
    z.object({
      id: idSchema,
      employee_name: rowText,
      work_date: rowText,
      description: rowText,
      notes: rowText,
      trade: rowText.optional(),
      day_status: rowText.optional(),
      is_holiday: z
        .union([z.boolean(), z.literal(0), z.literal(1)])
        .optional()
        .transform((v) => v === true || v === 1),
      client_signed_at: z.string().nullish(),
      signature_waived: z.boolean().optional(),
      total_hours: rowNumber,
      billing_rate_minor: minor.optional(),
      billable_amount_minor: minor,
      currency: rowText,
    }),
  ),
  unbilled_milestones: z.array(
    z.object({
      id: idSchema,
      title: z.string(),
      amount_minor: minor,
      status: z.string(),
      billing_percentage: rowNumber,
    }),
  ),
  unbilled_sov_items: z.array(itemSchema),
});
export type Unbilled = z.infer<typeof unbilledSchema>;
export function contractTotals(contracts: readonly Contract[]) {
  const groups = new Map<
    string,
    { currency: string; original: number; revised: number; changes: number }
  >();
  for (const c of contracts) {
    const g = groups.get(c.currency) ?? {
      currency: c.currency,
      original: 0,
      revised: 0,
      changes: 0,
    };
    g.original = sumMinor([g.original, c.original_value_minor]);
    g.revised = sumMinor([g.revised, c.revised_value_minor]);
    g.changes = sumMinor([g.changes, c.approved_change_orders_minor]);
    groups.set(c.currency, g);
  }
  return [...groups.values()];
}

export function contractBillingTotals(contracts: readonly Contract[]) {
  const groups = new Map<
    string,
    {
      currency: string;
      original: number;
      revised: number;
      changes: number;
      billed: number;
      remaining: number;
    }
  >();
  for (const c of contracts) {
    const g = groups.get(c.currency) ?? {
      currency: c.currency,
      original: 0,
      revised: 0,
      changes: 0,
      billed: 0,
      remaining: 0,
    };
    const billed = c.billed_minor ?? 0;
    const remaining =
      c.remaining_minor ?? Math.max(0, c.revised_value_minor - billed);
    g.original = sumMinor([g.original, c.original_value_minor]);
    g.revised = sumMinor([g.revised, c.revised_value_minor]);
    g.changes = sumMinor([g.changes, c.approved_change_orders_minor]);
    g.billed = sumMinor([g.billed, billed]);
    g.remaining = sumMinor([g.remaining, remaining]);
    groups.set(c.currency, g);
  }
  return [...groups.values()];
}
export type ItemForm = {
  description: string;
  item_number: string;
  quantity: string;
  rate: string;
  progress: string;
  unit_of_measure: string;
};
export function itemPayload(
  v: ItemForm,
  currency: string,
  current?: ContractItem,
): ContractItemPayload {
  const quantity = Number(v.quantity),
    progress = Number(v.progress),
    rate = toMinor(Number(v.rate), exponentForCurrency(currency));
  if (
    !v.description.trim() ||
    !Number.isFinite(quantity) ||
    quantity < 0 ||
    !Number.isFinite(progress) ||
    progress < 0 ||
    progress > 100 ||
    rate < 0
  )
    throw Error(
      "Enter valid description, quantity, rate and progress (0–100).",
    );
  return {
    item_number: v.item_number.trim(),
    description: v.description.trim(),
    quantity,
    unit_rate_minor: rate,
    total_amount_minor: safeMinor(Math.round(quantity * rate)),
    progress_percent: progress,
    item_type:
      (current?.item_type as ContractItemPayload["item_type"]) ?? "SOV",
    unit_of_measure: v.unit_of_measure,
    retention_applicable: current?.retention_applicable ?? true,
    sort_order: current?.sort_order ?? 0,
    status:
      progress >= 100 ? "COMPLETED" : progress > 0 ? "IN_PROGRESS" : "PENDING",
  };
}
export type ClaimSelection = {
  timesheets: number[];
  milestones: number[];
  items: number[];
  progress: Record<string, number>;
  retention: boolean;
};
export function claimPayload(
  id: number,
  v: ClaimSelection,
): GenerateContractInvoicePayload {
  return {
    contract_id: id,
    timesheet_ids: v.timesheets,
    milestone_ids: v.milestones,
    contract_item_ids: v.items,
    item_progress_percentages: Object.fromEntries(
      v.items.map((id) => {
        const progress = v.progress[id] ?? 0;
        if (!Number.isFinite(progress) || progress < 0 || progress > 100)
          throw Error("Progress must be between 0 and 100.");
        return [String(id), progress];
      }),
    ),
    apply_retention: v.retention,
  };
}
export function changeOrderTransitions(status: string): string[] {
  return (
    (
      {
        DRAFT: ["SUBMITTED", "APPROVED", "CANCELLED"],
        SUBMITTED: ["APPROVED", "REJECTED", "CANCELLED"],
        REJECTED: ["DRAFT", "CANCELLED"],
        APPROVED: ["CANCELLED"],
        CANCELLED: [],
      } as Record<string, string[]>
    )[status] ?? []
  );
}
export function quoteInvoiceDraft(
  row: DocumentRow,
  orgCurrency: string,
  reference: string,
  today = calendarToday(),
): DocumentDraft {
  const d = structuredClone(toDraft(row, orgCurrency));
  d.metaJson.source_quote_id = row.id;
  d.metaJson.source_quote_revision = row.revision_number;
  if (row.reference) d.metaJson.source_quote_reference = row.reference;
  if (isRatesOnly(row.kind, row.meta_json)) {
    delete d.metaJson.quote_pricing_mode;
    d.metaJson.source_rates_quote_id = row.id;
  }
  return {
    ...d,
    id: null,
    kind: "invoice",
    reference,
    status: "draft",
    issueDate: dateOnly(today),
    dueDate: null,
    storageKey: null,
  };
}
// Flutter Invoice.toInvoice applies this only on entry to the normal editor.
// Keep raw dedicated conversion payloads independent of editor defaults.
export function invoiceEditorDraft(draft: DocumentDraft): DocumentDraft {
  return {
    ...structuredClone(draft),
    dueDate: draft.dueDate ?? dateOnly(addDays(draft.issueDate, 15)),
  };
}
export function milestoneInvoiceDraft(
  org: Pick<Organization, "id" | "currency">,
  project: Pick<Project, "id" | "client_id" | "name">,
  milestone: {
    id: number;
    title: string;
    amount: number;
    amount_minor?: number | null;
    billing_percentage: number;
  },
  client?: Client,
  today = calendarToday(),
): DocumentDraft {
  const amount = fromMinor(
    savedMinor(milestone.amount_minor, milestone.amount, org.currency),
    exponentForCurrency(org.currency),
  );
  return documentDraft({
    orgId: org.id,
    clientId: project.client_id ?? null,
    projectId: project.id,
    kind: "invoice",
    reference: "",
    clientName: client?.name ?? "",
    clientEmail: client?.email ?? "",
    clientAddress: client?.address ?? "",
    clientTaxId: client?.tax_id ?? "",
    metaJson: client
      ? { client_display_name: client.meta_json.display_name ?? client.name }
      : {},
    project: project.name,
    notes: `Billing for milestone: ${milestone.title}`,
    items: [
      {
        description: `${milestone.title} (${formatNumber(milestone.billing_percentage, { locale: "en-US", minimumFractionDigits: 1, maximumFractionDigits: 1 })}% of total contract value)`,
        quantity: 1,
        unitPrice: amount,
      },
    ],
    retentionPercent: 10,
    retentionAmount: Math.round(amount * 0.1 * 100) / 100,
    retentionReleaseDate: addDays(today, 365),
    retentionStatus: "held",
    status: "draft",
    issueDate: today,
    currencyCode: org.currency,
  });
}
/** Source action predicates apply to fresh route entry, never to committed recovery. */
export function milestoneEligible(row: { status: string }) {
  return row.status === "Approved";
}
export function retentionEligible(
  row: Pick<
    DocumentRow,
    | "status"
    | "retention_percent"
    | "retention_status"
    | "retention_release_date"
  >,
  now: number,
) {
  return (
    row.retention_percent > 0 &&
    ["paid", "paid_retention"].includes(row.status) &&
    row.retention_status === "held" &&
    Boolean(
      row.retention_release_date &&
      new Date(row.retention_release_date).getTime() < now,
    )
  );
}
export function retentionDraft(
  row: DocumentRow,
  orgCurrency: string,
  today = calendarToday(),
): DocumentDraft {
  const currency = effectiveCurrency(row, orgCurrency),
    amount = fromMinor(
      row.retention_remaining_minor ?? savedMinor(row.retention_amount_minor, row.retention_amount, currency),
      exponentForCurrency(currency),
    );
  // A retention invoice is a new transaction. Carry the customer snapshot,
  // but do not copy source billing links, adjustments or editor-only tables.
  const metaJson: Record<string, unknown> = {};
  for (const key of ["client_tax_id", "client_display_name", "salutation"]) {
    if (row.meta_json[key] !== undefined) metaJson[key] = row.meta_json[key];
  }
  metaJson.is_retention_release = true;
  metaJson.retention_release_for_invoice_id = row.id;
  return documentDraft({
    orgId: row.org_id,
    clientId: row.client_id ?? null,
    projectId: row.project_id ?? null,
    contractId: row.contract_id ?? null,
    kind: "invoice",
    reference: `RET-${row.reference}`,
    clientName: row.recipient,
    clientEmail: row.client_email,
    clientAddress: row.client_address,
    metaJson,
    project: row.project,
    notes: `Claim for release of retention money withheld under Invoice #${row.reference}`,
    items: [
      {
        description: `Release of Retention Money for Invoice #${row.reference}`,
        quantity: 1,
        unitPrice: amount,
      },
    ],
    taxPercent: 0,
    retentionPercent: 0,
    retentionAmount: 0,
    status: "draft",
    issueDate: today,
    currencyCode: currency,
  });
}
/** Normal editor can save repeatedly; explicit Finish links the latest committed identity. No creation occurs here. */
export class LinkedInvoiceWorkflow {
  saved: DocumentRow | null = null;
  state: "idle" | "pending" | "link-failed" | "complete" = "idle";
  error: unknown = null;
  constructor(
    private link: (row: DocumentRow) => Promise<unknown>,
    private current: () => boolean,
  ) {}
  adopt(row: DocumentRow) {
    if (this.current() && this.state !== "pending" && this.state !== "complete")
      this.saved = row;
  }
  async finish() {
    if (
      !this.saved ||
      !this.current() ||
      this.state === "pending" ||
      this.state === "complete"
    )
      return;
    this.state = "pending";
    this.error = null;
    try {
      await this.link(this.saved);
      if (this.current()) this.state = "complete";
    } catch (error) {
      if (this.current()) {
        this.error = error;
        this.state = "link-failed";
      }
    }
  }
}
