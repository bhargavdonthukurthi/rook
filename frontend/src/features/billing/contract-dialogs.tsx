import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  Button,
  Checkbox,
  FormDialog,
  FormErrorSummary,
  RHFField,
  RHFSelect,
} from "../../design-system";
import { useAuth } from "../../auth/provider";
import { canSeeCost } from "../../auth/permissions";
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
import { calendarToday } from "../documents/public";
import {
  itemPayload,
  type Contract,
  type ContractItem,
  type ChangeOrder,
  type TradeRate,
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
    "LUMP_SUM",
    "HOURLY",
    "DAILY",
    "MONTHLY",
    "FIXED_PRICE",
    "TIME_AND_MATERIALS",
    "UNIT_PRICE",
    "MILESTONE",
    "PROGRESS_SOV",
    "HYBRID",
  ]),
  lump_sum_billing_source: z.enum(["MILESTONES", "SOV"]),
  value: positive,
  tax_percent: percent,
  retention: percent,
  lpo_cap: z.string().refine((v) => !v.trim() || (Number.isFinite(Number(v)) && Number(v) >= 0), "Use a nonnegative amount."),
  status: z.enum(["DRAFT", "ACTIVE", "COMPLETED", "TERMINATED", "SUSPENDED"]),
  start_date: required.refine(
    (v) => dateOnlySchema.safeParse(v).success,
    "Enter a valid date.",
  ),
  end_date: optionalDate,
  payment_terms: z.string(),
  billing_frequency: z.string(),
  bill_unworked_public_holidays: z.boolean(),
  bill_worked_holiday_premium: z.boolean(),
  notes: z.string(),
});
const contractLabels: Record<string, string> = {
  contract_number: "Contract number",
  title: "Title",
  contract_type: "Contract type",
  billing_model: "Billing model",
  lump_sum_billing_source: "Lump-sum billing source",
  value: "Original value",
  tax_percent: "VAT / tax percent",
  retention: "Retention percent",
  lpo_cap: "LPO cap",
  status: "Status",
  start_date: "Start date",
  end_date: "End date",
  payment_terms: "Payment terms",
  billing_frequency: "Billing frequency",
  notes: "Notes",
};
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
  const [showAdvanced, setShowAdvanced] = useState(false);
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
        (current?.billing_model as z.infer<typeof contractForm>["billing_model"]) ??
        "LUMP_SUM",
      lump_sum_billing_source:
        current?.lump_sum_billing_source === "SOV" ? "SOV" : "MILESTONES",
      value: current
        ? String(
            fromMinor(
              current.original_value_minor,
              exponentForCurrency(currency),
            ),
          )
        : "100000",
      tax_percent: String(current?.tax_percent ?? 0),
      retention: String(current?.retention_percent ?? 10),
      lpo_cap:
        current?.lpo_cap_minor != null
          ? String(fromMinor(current.lpo_cap_minor, exponentForCurrency(currency)))
          : "",
      status: (current?.status as ContractPayload["status"]) ?? "ACTIVE",
      start_date: current?.start_date.slice(0, 10) ?? calendarToday(),
      end_date: current?.end_date?.slice(0, 10) ?? "",
      payment_terms: current?.payment_terms ?? "Net 30",
      billing_frequency: current?.billing_frequency ?? "MONTHLY",
      bill_unworked_public_holidays: current?.bill_unworked_public_holidays ?? true,
      bill_worked_holiday_premium: current?.bill_worked_holiday_premium ?? true,
      notes: current?.notes ?? "",
    },
  });
  const action = useResourceAction();
  const selectedModel = form.watch("billing_model");
  const isLumpSum = ["LUMP_SUM", "FIXED_PRICE", "MILESTONE", "PROGRESS_SOV"].includes(
    selectedModel,
  );
  return (
    <FormDialog
      open
      title={current ? "Edit contract" : "Add contract"}
      description={`Contract amounts in ${currency}.`}
      dirty={form.formState.isDirty}
      pending={action.pending}
      error={action.error}
      submitLabel="Save contract"
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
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
                lump_sum_billing_source: v.lump_sum_billing_source,
                tax_percent: Number(v.tax_percent || "0"),
                lpo_cap_minor: v.lpo_cap.trim()
                  ? toMinor(Number(v.lpo_cap), exponentForCurrency(currency))
                  : null,
                status: v.status,
                start_date: v.start_date,
                payment_terms: v.payment_terms,
                billing_frequency: v.billing_frequency,
                bill_unworked_public_holidays: v.bill_unworked_public_holidays,
                bill_worked_holiday_premium: v.bill_worked_holiday_premium,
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
    >
      <FormErrorSummary
        errors={form.formState.errors}
        getLabel={(path) => contractLabels[path] ?? path}
      />
      <RHFField
        control={form.control}
        name="contract_number"
        label="Contract number"
        required
      />
      <RHFField control={form.control} name="title" label="Title" required />
      <RHFSelect
        control={form.control}
        name="billing_model"
        label="Billing model"
        options={[
          "LUMP_SUM",
          "HOURLY",
          "DAILY",
          "MONTHLY",
          "FIXED_PRICE",
          "TIME_AND_MATERIALS",
          "UNIT_PRICE",
          "MILESTONE",
          "PROGRESS_SOV",
          "HYBRID",
        ].map((value) => ({ value, label: value.replaceAll("_", " ") }))}
      />
      {isLumpSum && (
        <RHFSelect
          control={form.control}
          name="lump_sum_billing_source"
          label="Lump-sum billing source"
          options={[
            { value: "MILESTONES", label: "Milestones (single source)" },
            { value: "SOV", label: "Schedule of Values (single source)" },
          ]}
        />
      )}
      <RHFField
        control={form.control}
        name="value"
        label={`Original value (${currency})`}
        inputProps={{ inputMode: "decimal" }}
      />
      <RHFField
        control={form.control}
        name="retention"
        label="Retention percent (pre-VAT)"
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
      <div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-expanded={showAdvanced}
          onClick={() => setShowAdvanced((v) => !v)}
        >
          {showAdvanced ? "Hide advanced options" : "Show advanced options"}
        </Button>
      </div>
      {showAdvanced && (
        <>
          <RHFSelect
            control={form.control}
            name="contract_type"
            label="Contract type"
            options={["CLIENT", "SUBCONTRACTOR"].map((value) => ({
              value,
              label: value,
            }))}
          />
          <RHFField
            control={form.control}
            name="tax_percent"
            label="VAT / tax percent"
            inputProps={{ inputMode: "decimal" }}
          />
          <RHFField
            control={form.control}
            name="lpo_cap"
            label={`Optional LPO cap (${currency})`}
            inputProps={{ inputMode: "decimal" }}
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
          <Checkbox
            checked={form.watch("bill_unworked_public_holidays")}
            onCheckedChange={(checked) =>
              form.setValue("bill_unworked_public_holidays", checked === true, {
                shouldDirty: true,
              })
            }
            label="Bill unworked public holidays in monthly base (client billing only)"
          />
          <Checkbox
            checked={form.watch("bill_worked_holiday_premium")}
            onCheckedChange={(checked) =>
              form.setValue("bill_worked_holiday_premium", checked === true, {
                shouldDirty: true,
              })
            }
            label="Apply contract holiday rate premium when client holiday work is logged"
          />
          <RHFField control={form.control} name="notes" label="Notes" />
        </>
      )}
    </FormDialog>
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
    <FormDialog
      open
      title={current ? "Edit SOV item" : "Add SOV item"}
      description={`Schedule of Values in ${contract.currency}.`}
      dirty={form.formState.isDirty}
      pending={action.pending}
      error={action.error}
      submitLabel="Save SOV item"
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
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
    >
      <RHFField control={form.control} name="item_number" label="Item number" />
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
    </FormDialog>
  );
}
const changeForm = z.object({
  change_order_number: required,
  title: required,
  description: z.string(),
  amount: numeric,
  budget_delta: numeric,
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
  const { context, role } = useWorkspace();
  const showCost = canSeeCost(role);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const exp = exponentForCurrency(contract.currency);
  const form = useForm<z.infer<typeof changeForm>>({
    resolver: zodResolver(changeForm),
    defaultValues: {
      change_order_number: current?.change_order_number ?? "CO-01",
      title: current?.title ?? "",
      description: current?.description ?? "",
      amount: current ? String(fromMinor(current.amount_minor, exp)) : "5000",
      budget_delta:
        current?.budget_delta_minor != null
          ? String(fromMinor(current.budget_delta_minor, exp))
          : "0",
      days: String(current?.time_extension_days ?? 0),
      requested_date: current?.requested_date?.slice(0, 10) ?? "",
      effective_date: current?.effective_date?.slice(0, 10) ?? "",
    },
  });
  const action = useResourceAction();
  return (
    <FormDialog
      open
      title={current ? "Edit change order" : "Add change order"}
      description={`Variation amount in ${contract.currency}. Negative amounts reduce value; only approved variations change contract and budget totals.`}
      dirty={form.formState.isDirty}
      pending={action.pending}
      error={action.error}
      submitLabel="Save change order"
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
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
                  amount_minor: toMinor(Number(v.amount), exp),
                  budget_delta_minor: showCost
                    ? toMinor(Number(v.budget_delta), exp)
                    : 0,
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
        name="amount"
        label={`Contract value change (${contract.currency})`}
        inputProps={{ inputMode: "decimal" }}
      />
      {showCost && (
        <RHFField
          control={form.control}
          name="budget_delta"
          label={`Budget cost impact (${contract.currency})`}
          inputProps={{ inputMode: "decimal" }}
        />
      )}
      <div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-expanded={showAdvanced}
          onClick={() => setShowAdvanced((v) => !v)}
        >
          {showAdvanced ? "Hide advanced details" : "Show advanced details"}
        </Button>
      </div>
      {showAdvanced && (
        <>
          <RHFField control={form.control} name="description" label="Description" />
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
        </>
      )}
    </FormDialog>
  );
}
const tradeRateForm = z.object({
  trade: required,
  billing_unit: z.enum(["HOURLY", "DAILY", "MONTHLY"]),
  normal_rate: positive,
  overtime_rate: positive,
  holiday_rate: positive,
  extra_day_rate: positive,
  minimum_hours: positive,
});
export function TradeRateDialog({
  contract,
  current,
  close,
}: {
  contract: Contract;
  current?: TradeRate;
  close: () => void;
}) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const exp = exponentForCurrency(contract.currency);
  const form = useForm<z.infer<typeof tradeRateForm>>({
    resolver: zodResolver(tradeRateForm),
    defaultValues: {
      trade: current?.trade ?? "",
      billing_unit: current?.billing_unit ?? "HOURLY",
      normal_rate: current ? String(fromMinor(current.normal_rate_minor, exp)) : "0",
      overtime_rate: current ? String(fromMinor(current.overtime_rate_minor, exp)) : "0",
      holiday_rate: current ? String(fromMinor(current.holiday_rate_minor, exp)) : "0",
      extra_day_rate: current ? String(fromMinor(current.extra_day_rate_minor, exp)) : "0",
      minimum_hours: current ? String((current.minimum_hours_milli ?? 0) / 1000) : "0",
    },
  });
  const action = useResourceAction();
  return (
    <FormDialog
      open
      title={current ? "Edit trade rate" : "Add trade rate"}
      description={`Configurable selling rates in ${contract.currency}.`}
      dirty={form.formState.isDirty}
      pending={action.pending}
      error={action.error}
      submitLabel="Save rate"
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
      onSubmit={form.handleSubmit(async (v) => {
        const ok = await action.run(
          () =>
            billingApi.saveTradeRate(
              store.api,
              context,
              contract.id,
              {
                trade: v.trade.trim(),
                billing_unit: v.billing_unit,
                normal_rate_minor: toMinor(Number(v.normal_rate), exp),
                overtime_rate_minor: toMinor(Number(v.overtime_rate), exp),
                holiday_rate_minor: toMinor(Number(v.holiday_rate), exp),
                extra_day_rate_minor: toMinor(Number(v.extra_day_rate), exp),
                minimum_hours_milli: Math.round(Number(v.minimum_hours) * 1000),
                currency: contract.currency,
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
    >
      <RHFField control={form.control} name="trade" label="Trade" required />
      <RHFSelect
        control={form.control}
        name="billing_unit"
        label="Rate basis"
        options={[
          { value: "HOURLY", label: "Hourly" },
          { value: "DAILY", label: "Daily" },
          { value: "MONTHLY", label: "Monthly" },
        ]}
      />
      <RHFField
        control={form.control}
        name="normal_rate"
        label={`Normal rate (${contract.currency})`}
        inputProps={{ inputMode: "decimal" }}
      />
      <RHFField
        control={form.control}
        name="overtime_rate"
        label={`Overtime rate / hr (${contract.currency})`}
        inputProps={{ inputMode: "decimal" }}
      />
      <RHFField
        control={form.control}
        name="holiday_rate"
        label={`Holiday rate (${contract.currency})`}
        inputProps={{ inputMode: "decimal" }}
      />
      <RHFField
        control={form.control}
        name="extra_day_rate"
        label={`Extra day rate (${contract.currency})`}
        inputProps={{ inputMode: "decimal" }}
      />
      <RHFField
        control={form.control}
        name="minimum_hours"
        label="Minimum hours per shift"
        inputProps={{ inputMode: "decimal" }}
      />
    </FormDialog>
  );
}
