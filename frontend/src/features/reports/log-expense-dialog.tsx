import { useForm, Controller } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  Button,
  Dialog,
  InlineAlert,
  MoneyInput,
  RHFCombobox,
  RHFField,
} from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { useResourceAction } from "../../api/resource-hooks";
import { settingsApi } from "../../api/settings";
import { organizationPayload } from "../settings/schemas";
import {
  EXPENSE_CATEGORIES,
  addDailyExpense,
  type ExpenseCategory,
} from "../../domain/daily-expenses";
import { parseRetailStaffConfig } from "../../domain/outlets-staff";

const expenseSchema = z.object({
  category: z.enum([
    "fuel",
    "loading",
    "refreshments",
    "maintenance",
    "supplies",
    "other",
  ]),
  amount_minor: z
    .number({ message: "Enter an amount" })
    .min(1, "Amount must be greater than zero"),
  note: z.string().trim().min(1, "Enter a description or note"),
  vehicle: z.string().optional(),
  staff: z.string().optional(),
});
type ExpenseFormData = z.infer<typeof expenseSchema>;

export function LogExpenseDialog({
  date,
  currency,
  open,
  onClose,
}: {
  date: string;
  currency: string;
  open: boolean;
  onClose: () => void;
}) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const action = useResourceAction();
  const staffConfig = parseRetailStaffConfig(organization.meta_json);

  const vehicleOptions = staffConfig.vehicles.map((v) => ({
    value: v.name,
    label: v.hint ? `${v.name} (${v.hint})` : v.name,
  }));

  const staffOptions = staffConfig.salespersons.map((s) => ({
    value: s,
    label: s,
  }));

  const form = useForm<ExpenseFormData>({
    resolver: zodResolver(expenseSchema),
    defaultValues: {
      category: "fuel",
      amount_minor: undefined as unknown as number,
      note: "",
      vehicle: staffConfig.default_vehicle || "",
      staff: "",
    },
  });

  async function onSubmit(data: ExpenseFormData) {
    const { nextMeta } = addDailyExpense(organization.meta_json, {
      date,
      category: data.category as ExpenseCategory,
      amount_minor: data.amount_minor,
      note: data.note,
      vehicle: data.vehicle?.trim() || undefined,
      staff: data.staff?.trim() || undefined,
    });

    const ok = await action.run(
      () =>
        settingsApi.saveOrganization(
          store.api,
          context,
          organizationPayload(organization, { meta_json: nextMeta }),
        ),
      ["organization"],
      "Cash out expense logged.",
    );

    if (ok) {
      form.reset();
      onClose();
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(isOpen) => !isOpen && onClose()}
      title="Log Daily Expense / Petty Cash Out"
      description={`Record cash paid out of the drawer on ${date} for vehicle fuel, loading wages, or store maintenance.`}
      size="md"
    >
      <form onSubmit={form.handleSubmit(onSubmit)} className="field-stack">
        {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}

        <RHFCombobox
          control={form.control}
          name="category"
          label="Expense Category"
          options={EXPENSE_CATEGORIES.map((c) => ({
            value: c.value,
            label: c.label,
          }))}
        />

        <div className="field-group">
          <label className="field-label" htmlFor="expense-amount">
            Amount Paid Out
          </label>
          <Controller
            control={form.control}
            name="amount_minor"
            render={({ field }) => (
              <MoneyInput
                id="expense-amount"
                name={field.name}
                ref={field.ref}
                currency={currency}
                value={field.value ?? null}
                onChange={field.onChange}
                onBlur={field.onBlur}
              />
            )}
          />
          {form.formState.errors.amount_minor && (
            <p className="field-error">
              {form.formState.errors.amount_minor.message}
            </p>
          )}
        </div>

        <RHFField
          control={form.control}
          name="note"
          label="Reason / Description"
          inputProps={{
            placeholder: "e.g. 15L Diesel for Tata Ace, labor for unloading",
          }}
        />

        {vehicleOptions.length > 0 && (
          <RHFCombobox
            control={form.control}
            name="vehicle"
            label="Associated Vehicle (Optional)"
            placeholder="Select vehicle if applicable"
            options={vehicleOptions}
          />
        )}

        {staffOptions.length > 0 && (
          <RHFCombobox
            control={form.control}
            name="staff"
            label="Paid to / Authorized by (Optional)"
            placeholder="Select staff member"
            options={staffOptions}
          />
        )}

        <div className="dialog-actions flex justify-end gap-2 pt-4">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" pending={action.pending}>
            Save Expense
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
