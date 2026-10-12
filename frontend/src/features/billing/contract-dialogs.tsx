import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  Button,
  Dialog,
  RHFField,
  RHFSelect,
  InlineAlert,
} from "../../design-system";
import { FormPage } from "../../layouts";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { useResourceAction } from "../../api/resource-hooks";
import { billingApi } from "../../api/billing";
import type { ContractPayload, ChangeOrderPayload } from "../../api/generated";
import {
  exponentForCurrency,
  toMinor,
  fromMinor,
  normalizeCurrency,
} from "../../domain/money";
import { dateOnlySchema } from "../../domain/dates";
import { calendarToday } from "../documents/model";
import {
  itemPayload,
  type Contract,
  type ContractItem,
  type ChangeOrder,
} from "./model";
import { billingResources } from "./hooks";
const numeric = z
  .string()
  .trim()
  .min(1)
  .refine((v) => Number.isFinite(Number(v)), "Enter a number.");
const positive = numeric.refine(
  (v) => Number(v) >= 0,
  "Use a nonnegative amount.",
);
const percent = positive.refine((v) => Number(v) <= 100, "Use 0–100.");
const required = z.string().trim().min(1, "Required.");
const optionalDate = z
  .string()
  .refine(
    (v) => !v || dateOnlySchema.safeParse(v).success,
    "Enter a valid date.",
  );
const contractForm = z.object({
  contract_number: required,
  title: required,
  contract_type: z.enum(["CLIENT", "SUBCONTRACTOR"]),
  billing_model: z.enum([
    "FIXED_PRICE",
    "TIME_AND_MATERIALS",
    "UNIT_PRICE",
    "MILESTONE",
    "PROGRESS_SOV",
    "HYBRID",
  ]),
  value: positive,
  retention: percent,
  status: z.enum(["DRAFT", "ACTIVE", "COMPLETED", "TERMINATED", "SUSPENDED"]),
  start_date: required.refine(
    (v) => dateOnlySchema.safeParse(v).success,
    "Enter a valid date.",
  ),
  end_date: optionalDate,
  payment_terms: z.string(),
  billing_frequency: z.string(),
  notes: z.string(),
});
export function ContractDialog({
  projectId,
  current,
  close,
}: {
  projectId: number;
  current?: Contract;
  close: () => void;
}) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const currency = current?.currency ?? organization.currency;
  const form = useForm<z.infer<typeof contractForm>>({
    resolver: zodResolver(contractForm),
    defaultValues: {
      contract_number: current?.contract_number ?? "CNT-01",
      title: current?.title ?? "Primary Contract",
      contract_type:
        (current?.contract_type as ContractPayload["contract_type"]) ??
        "CLIENT",
      billing_model:
        (current?.billing_model as ContractPayload["billing_model"]) ??
        "PROGRESS_SOV",
      value: current
        ? String(
            fromMinor(
              current.original_value_minor,
              exponentForCurrency(currency),
            ),
          )
        : "100000",
      retention: String(current?.retention_percent ?? 10),
      status: (current?.status as ContractPayload["status"]) ?? "ACTIVE",
      start_date: current?.start_date.slice(0, 10) ?? calendarToday(),
      end_date: current?.end_date?.slice(0, 10) ?? "",
      payment_terms: current?.payment_terms ?? "Net 30",
      billing_frequency: current?.billing_frequency ?? "MONTHLY",
      notes: current?.notes ?? "",
    },
  });
  const action = useResourceAction();
  return (
    <Dialog
      open
      title={current ? "Edit contract" : "Add contract"}
      description={`Contract amounts in ${currency}.`}
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
    >
      <FormPage
        title="Contract details"
        unsaved={form.formState.isDirty}
        onSubmit={form.handleSubmit(async (v) => {
          if (!normalizeCurrency(currency)) return;
          const ok = await action.run(
            () =>
              billingApi.saveContract(
                store.api,
                context,
                {
                  contract_number: v.contract_number,
                  title: v.title,
                  contract_type: v.contract_type,
                  billing_model: v.billing_model,
                  status: v.status,
                  start_date: v.start_date,
                  payment_terms: v.payment_terms,
                  billing_frequency: v.billing_frequency,
                  notes: v.notes,
                  project_id: projectId,
                  client_id: current?.client_id,
                  currency,
                  original_value_minor: toMinor(
                    Number(v.value),
                    exponentForCurrency(currency),
                  ),
                  retention_percent: Number(v.retention),
                  end_date: v.end_date || null,
                  meta_json: current?.meta_json ?? {},
                },
                current?.id,
              ),
            billingResources,
          );
          if (ok) {
            form.reset(v);
            close();
          }
        })}
        saveActions={
          <Button type="submit" pending={action.pending}>
            Save contract
          </Button>
        }
      >
        <RHFField
          control={form.control}
          name="contract_number"
          label="Contract number"
          required
        />
        <RHFField control={form.control} name="title" label="Title" required />
        <RHFSelect
          control={form.control}
          name="contract_type"
          label="Contract type"
          options={["CLIENT", "SUBCONTRACTOR"].map((value) => ({
            value,
            label: value,
          }))}
        />
        <RHFSelect
          control={form.control}
          name="billing_model"
          label="Billing model"
          options={[
            "FIXED_PRICE",
            "TIME_AND_MATERIALS",
            "UNIT_PRICE",
            "MILESTONE",
            "PROGRESS_SOV",
            "HYBRID",
          ].map((value) => ({ value, label: value.replaceAll("_", " ") }))}
        />
        <RHFField
          control={form.control}
          name="value"
          label={`Original value (${currency})`}
          inputProps={{ inputMode: "decimal" }}
        />
        <RHFField
          control={form.control}
          name="retention"
          label="Retention percent"
          inputProps={{ inputMode: "decimal" }}
        />
        <RHFSelect
          control={form.control}
          name="status"
          label="Status"
          options={[
            "DRAFT",
            "ACTIVE",
            "COMPLETED",
            "TERMINATED",
            "SUSPENDED",
          ].map((value) => ({ value, label: value }))}
        />
        <RHFField
          control={form.control}
          name="start_date"
          label="Start date"
          inputProps={{ type: "date" }}
        />
        <RHFField
          control={form.control}
          name="end_date"
          label="End date"
          inputProps={{ type: "date" }}
        />
        <RHFField
          control={form.control}
          name="payment_terms"
          label="Payment terms"
        />
        <RHFField
          control={form.control}
          name="billing_frequency"
          label="Billing frequency"
        />
        <RHFField control={form.control} name="notes" label="Notes" />
        {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      </FormPage>
    </Dialog>
  );
}
const itemForm = z.object({
  item_number: z.string(),
  description: required,
  quantity: positive,
  rate: positive,
  progress: percent,
  unit_of_measure: required,
});
export function ItemDialog({
  contract,
  current,
  close,
}: {
  contract: Contract;
  current?: ContractItem;
  close: () => void;
}) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const form = useForm<z.infer<typeof itemForm>>({
    resolver: zodResolver(itemForm),
    defaultValues: {
      item_number: current?.item_number ?? "01.01",
      description: current?.description ?? "",
      quantity: String(current?.quantity ?? 1),
      rate: current
        ? String(
            fromMinor(
              current.unit_rate_minor,
              exponentForCurrency(contract.currency),
            ),
          )
        : "1000",
      progress: String(current?.progress_percent ?? 0),
      unit_of_measure: current?.unit_of_measure ?? "UNITS",
    },
  });
  const action = useResourceAction();
  return (
    <Dialog
      open
      title={current ? "Edit SOV item" : "Add SOV item"}
      description={`Schedule of Values in ${contract.currency}.`}
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
    >
      <FormPage
        title="SOV details"
        unsaved={form.formState.isDirty}
        onSubmit={form.handleSubmit(async (v) => {
          if (
            await action.run(
              () =>
                billingApi.saveItem(
                  store.api,
                  context,
                  contract.id,
                  itemPayload(v, contract.currency, current),
                  current?.id,
                ),
              billingResources,
            )
          ) {
            form.reset(v);
            close();
          }
        })}
        saveActions={
          <Button type="submit" pending={action.pending}>
            Save SOV item
          </Button>
        }
      >
        <RHFField
          control={form.control}
          name="item_number"
          label="Item number"
        />
        <RHFField
          control={form.control}
          name="description"
          label="Description"
          required
        />
        <RHFField
          control={form.control}
          name="unit_of_measure"
          label="Unit of measure"
        />
        <RHFField
          control={form.control}
          name="quantity"
          label="Quantity"
          inputProps={{ inputMode: "decimal" }}
        />
        <RHFField
          control={form.control}
          name="rate"
          label={`Unit rate (${contract.currency})`}
          inputProps={{ inputMode: "decimal" }}
        />
        <RHFField
          control={form.control}
          name="progress"
          label="Progress percent"
          inputProps={{ inputMode: "decimal" }}
        />
        {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      </FormPage>
    </Dialog>
  );
}
const changeForm = z.object({
  change_order_number: required,
  title: required,
  description: z.string(),
  amount: numeric,
  days: positive.refine(
    (v) => Number.isSafeInteger(Number(v)),
    "Enter whole days.",
  ),
  requested_date: optionalDate,
  effective_date: optionalDate,
});
export function ChangeDialog({
  contract,
  current,
  close,
}: {
  contract: Contract;
  current?: ChangeOrder;
  close: () => void;
}) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const form = useForm<z.infer<typeof changeForm>>({
    resolver: zodResolver(changeForm),
    defaultValues: {
      change_order_number: current?.change_order_number ?? "CO-01",
      title: current?.title ?? "",
      description: current?.description ?? "",
      amount: current
        ? String(
            fromMinor(
              current.amount_minor,
              exponentForCurrency(contract.currency),
            ),
          )
        : "5000",
      days: String(current?.time_extension_days ?? 0),
      requested_date: current?.requested_date?.slice(0, 10) ?? "",
      effective_date: current?.effective_date?.slice(0, 10) ?? "",
    },
  });
  const action = useResourceAction();
  return (
    <Dialog
      open
      title={current ? "Edit change order" : "Add change order"}
      description={`Variation amount in ${contract.currency}. Negative amounts reduce the contract.`}
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
    >
      <FormPage
        title="Change order details"
        unsaved={form.formState.isDirty}
        onSubmit={form.handleSubmit(async (v) => {
          if (
            await action.run(
              () =>
                billingApi.saveChange(
                  store.api,
                  context,
                  contract.id,
                  {
                    change_order_number: v.change_order_number,
                    title: v.title,
                    description: v.description,
                    amount_minor: toMinor(
                      Number(v.amount),
                      exponentForCurrency(contract.currency),
                    ),
                    time_extension_days: Number(v.days),
                    status:
                      (current?.status as ChangeOrderPayload["status"]) ??
                      "DRAFT",
                    requested_date: v.requested_date || null,
                    effective_date: v.effective_date || null,
                    meta_json: current?.meta_json ?? {},
                  },
                  current?.id,
                ),
              billingResources,
            )
          ) {
            form.reset(v);
            close();
          }
        })}
        saveActions={
          <Button type="submit" pending={action.pending}>
            Save change order
          </Button>
        }
      >
        <RHFField
          control={form.control}
          name="change_order_number"
          label="Change order number"
          required
        />
        <RHFField control={form.control} name="title" label="Title" required />
        <RHFField
          control={form.control}
          name="description"
          label="Description"
        />
        <RHFField
          control={form.control}
          name="amount"
          label={`Amount (${contract.currency})`}
          inputProps={{ inputMode: "decimal" }}
        />
        <RHFField
          control={form.control}
          name="days"
          label="Time extension days"
          inputProps={{ inputMode: "numeric" }}
        />
        <RHFField
          control={form.control}
          name="requested_date"
          label="Requested date"
          inputProps={{ type: "date" }}
        />
        <RHFField
          control={form.control}
          name="effective_date"
          label="Effective date"
          inputProps={{ type: "date" }}
        />
        {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      </FormPage>
    </Dialog>
  );
}
