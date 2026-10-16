import { useWriteRecovery, financeRecoveryKey } from "./recovery";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  Dialog,
  Button,
  RHFField,
  RHFSelect,
  RHFTextarea,
  RHFCheckbox,
  InlineAlert,
  MoneyText,
} from "../../design-system";
import { FormPage } from "../../layouts";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { useProjects } from "../../api/resource-hooks";
import { financeApi, type FinanceActionBody } from "../../api/employee-finance";
import { localCalendarDate, dateOnlySchema } from "../../domain/dates";
import { toMinor, exponentForCurrency, decimalMoney } from "../../domain/money";
import { safeMessage } from "../../api/errors";
import { useOwnedAction } from "./hooks";
import {
  financeActions,
  financeDefaults,
  financeFormSchema,
  financePayload,
  financeCurrency,
  loanPreview,
  repaymentAmount,
  outstanding,
  recordText,
  advanceTypes,
  loanTypes,
  claimCategories,
  type FinanceKind,
  type FinanceRecord,
  type FinanceForm,
  type FinanceAction,
} from "./model";
const labels: Record<FinanceKind, string> = {
  advances: "advance",
  loans: "loan",
  reimbursements: "claim",
};
export function FinanceDialog({
  kind,
  employeeId,
  currency,
  current,
  close,
}: {
  kind: FinanceKind;
  employeeId: number;
  currency: string;
  current?: FinanceRecord;
  close: () => void;
}) {
  const { store } = useAuth(),
    { context, modules, role } = useWorkspace();
  const action = useOwnedAction(
    `${employeeId}:${kind}:${current?.id ?? "new"}:edit`,
  );
  const recovery = useWriteRecovery(financeRecoveryKey(employeeId, kind));
  const [row, setRow] = useState(current),
    [reconcile, setReconcile] = useState(recovery.state.required);
  const projects = useProjects(
    kind === "reimbursements" && modules.includes("projects"),
  );
  const form = useForm<FinanceForm>({
      resolver: zodResolver(financeFormSchema),
      defaultValues: financeDefaults(kind, currency, current),
    }),
    v = form.watch(),
    cur = financeCurrency(row, currency),
    noun = labels[kind];
  const reload = async () => {
    const version = recovery.recovery.snapshot().version;
    if (recovery.recovery.snapshot().pending) return;
    if (!row) {
      close();
      return;
    }
    try {
      const fresh = await financeApi.get(store.api, context, kind, row.id);
      if (
        !action.current() ||
        recovery.recovery.snapshot().pending ||
        recovery.recovery.snapshot().version !== version
      )
        return;
      if (fresh.employee_id !== employeeId)
        throw Error("This financial record is unavailable.");
      setRow(fresh);
      form.reset(financeDefaults(kind, currency, fresh));
      setReconcile(false);
      action.setError("");
    } catch (e) {
      if (action.current()) action.setError(safeMessage(e));
    }
  };
  const preview =
    kind === "loans"
      ? loanPreview(
          Number(v.amount) || 0,
          Number(v.interest_rate) || 0,
          Number(v.term_months) || 12,
        )
      : undefined;
  const available =
    !row ||
    financeActions(kind, role, row.status, outstanding(row)).includes("edit");
  const previewMinor = (() => {
    if (!preview) return undefined;
    try {
      return {
        emi: toMinor(preview.emi, exponentForCurrency(cur)),
        total: toMinor(preview.total, exponentForCurrency(cur)),
      };
    } catch {
      return null;
    }
  })();
  return (
    <Dialog
      open
      title={`${current ? "Edit" : "New"} ${noun}`}
      description={`Amounts in ${cur}. Saving uses authoritative server calculations.`}
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
    >
      <FormPage
        title={`${noun[0]!.toUpperCase() + noun.slice(1)} details`}
        unsaved={form.formState.isDirty}
        onSubmit={form.handleSubmit(async (values) => {
          if (kind !== "reimbursements" && !values.purpose.trim()) {
            form.setError("purpose", { message: "Please specify purpose." });
            return;
          }
          if (kind === "reimbursements" && !values.title.trim()) {
            form.setError("title", { message: "Claim title is required." });
            return;
          }
          const ok = await action.run(
            async () => {
              recovery.recovery.begin();
              try {
                return await financeApi.save(
                  store.api,
                  context,
                  kind,
                  employeeId,
                  financePayload(kind, employeeId, values, row),
                  row?.id,
                );
              } finally {
                recovery.recovery.settled();
              }
            },
            (saved) => {
              if (saved.employee_id !== employeeId)
                throw Error("Unexpected financial record.");
              form.reset(financeDefaults(kind, currency, saved));
              close();
            },
          );
          if (!ok && action.current()) setReconcile(true);
        })}
        saveActions={
          <>
            <Button
              type="submit"
              pending={action.pending}
              disabled={reconcile || !available}
            >
              Save {noun}
            </Button>
            <Button
              variant="secondary"
              disabled={action.pending}
              onClick={close}
            >
              Cancel
            </Button>
          </>
        }
      >
        <fieldset
          disabled={action.pending || reconcile || !available}
          className="field-stack"
        >
          <RHFField
            control={form.control}
            name="currency"
            label="Currency"
            inputProps={{ readOnly: true }}
          />
          <RHFSelect
            control={form.control}
            name="type"
            label={
              kind === "advances"
                ? "Advance type"
                : kind === "loans"
                  ? "Loan type"
                  : "Expense category"
            }
            options={(kind === "advances"
              ? advanceTypes
              : kind === "loans"
                ? loanTypes
                : claimCategories
            ).map((value) => ({ value, label: value.replaceAll("_", " ") }))}
          />
          <RHFField
            control={form.control}
            name="amount"
            label={
              kind === "loans" ? `Principal amount (${cur})` : `Amount (${cur})`
            }
            inputProps={{
              inputMode: "decimal",
              readOnly: kind === "loans" && !!current,
            }}
            hint={
              kind === "loans" && current
                ? "The server retains the original principal on existing loans. Create a separate request for a different principal."
                : undefined
            }
          />
          {kind === "advances" && (
            <>
              <RHFField
                control={form.control}
                name="request_date"
                label="Request date"
                inputProps={{ type: "date" }}
              />
              <RHFField
                control={form.control}
                name="needed_by_date"
                label="Needed by date"
                inputProps={{ type: "date" }}
              />
              <RHFSelect
                control={form.control}
                name="recovery_method"
                label="Recovery method"
                options={["NEXT_PAYROLL", "INSTALLMENTS", "DIRECT"].map(
                  (value) => ({ value, label: value.replaceAll("_", " ") }),
                )}
              />
              {v.recovery_method === "INSTALLMENTS" && (
                <RHFField
                  control={form.control}
                  name="installments_count"
                  label="Number of installments"
                  inputProps={{ inputMode: "numeric" }}
                />
              )}
            </>
          )}
          {kind === "loans" && (
            <>
              <RHFField
                control={form.control}
                name="interest_rate"
                label="Annual interest percent"
                inputProps={{ inputMode: "decimal" }}
              />
              <RHFField
                control={form.control}
                name="term_months"
                label="Term months"
                inputProps={{ inputMode: "numeric" }}
              />
              {previewMinor === null && (
                <InlineAlert tone="error">
                  Preview unavailable: amount exceeds safe minor units.
                </InlineAlert>
              )}
              {previewMinor && (
                <InlineAlert>
                  <p>
                    Informational EMI preview:{" "}
                    <MoneyText minor={previewMinor.emi} currency={cur} />
                  </p>
                  <p>
                    Preview total repayable:{" "}
                    <MoneyText minor={previewMinor.total} currency={cur} />
                  </p>
                  <p>
                    The server calculates saved installments separately.
                    Zero-rate installment division truncates minor units;
                    interest installments use server rounding. Repayments are
                    capped by the returned balance.
                  </p>
                </InlineAlert>
              )}
              <RHFField
                control={form.control}
                name="request_date"
                label="Request date"
                inputProps={{ type: "date" }}
              />
              <RHFField
                control={form.control}
                name="start_deduction_date"
                label="Start deduction date"
                inputProps={{ type: "date" }}
              />
            </>
          )}
          {kind !== "reimbursements" && (
            <RHFField
              control={form.control}
              name="purpose"
              label="Purpose"
              required
            />
          )}
          {kind === "reimbursements" && (
            <>
              <RHFField
                control={form.control}
                name="title"
                label="Claim title"
                required
              />
              <RHFField
                control={form.control}
                name="expense_date"
                label="Expense date"
                inputProps={{ type: "date" }}
              />
              <RHFSelect
                control={form.control}
                name="project"
                label="Attributed project"
                disabled={
                  !modules.includes("projects") ||
                  projects.isPending ||
                  projects.isError
                }
                options={[
                  { value: "", label: "General / Overhead" },
                  ...(projects.data ?? []).map((p) => ({
                    value: String(p.id),
                    label: p.name,
                  })),
                  ...(row &&
                  "project_id" in row &&
                  row.project_id &&
                  !projects.data?.some((p) => p.id === row.project_id)
                    ? [
                        {
                          value: String(row.project_id),
                          label: `Project #${row.project_id}`,
                        },
                      ]
                    : []),
                ]}
              />
              {!modules.includes("projects") && (
                <p className="text-secondary">
                  Enable Projects to change project attribution.
                </p>
              )}
              {projects.isError && (
                <InlineAlert tone="error">
                  {safeMessage(projects.error)}
                </InlineAlert>
              )}
              <RHFCheckbox
                control={form.control}
                name="is_billable"
                label="Billable to client"
              />
              <RHFField
                control={form.control}
                name="receipt_url"
                label="Receipt / invoice attachment URL"
              />
              <RHFTextarea
                control={form.control}
                name="description"
                label="Description / item details"
              />
              <p className="text-secondary">
                The current claim API does not store a separate notes field; use
                the supported description.
              </p>
            </>
          )}
          {kind !== "reimbursements" && (
            <RHFTextarea
              control={form.control}
              name="notes"
              label="Additional notes"
            />
          )}
        </fieldset>
        {!available && (
          <InlineAlert>
            This action is no longer available for the persisted status.
          </InlineAlert>
        )}
        {reconcile && (
          <InlineAlert tone="error">
            The save did not return a confirmed result.{" "}
            {row
              ? "Reload the persisted record before retrying."
              : "Close and review the financial records before creating another request."}
            <Button
              variant="secondary"
              disabled={recovery.state.pending}
              onClick={() => void reload()}
            >
              {row ? "Reload persisted record" : "Close and review records"}
            </Button>
          </InlineAlert>
        )}
        {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      </FormPage>
    </Dialog>
  );
}
const actionForm = z.object({
  amount: z.string(),
  date: z
    .string()
    .refine((v) => dateOnlySchema.safeParse(v).success, "Enter a valid date."),
  payment_method: z.enum(["DIRECT", "PAYROLL"]),
  notes: z.string(),
  reason: z.string(),
});
export function FinanceActionDialog({
  kind,
  employeeId,
  currency: fallbackCurrency,
  row: initial,
  operation,
  close,
}: {
  kind: FinanceKind;
  employeeId: number;
  currency: string;
  row: FinanceRecord;
  operation: Exclude<FinanceAction, "create" | "edit">;
  close: () => void;
}) {
  const { store } = useAuth(),
    { context, role } = useWorkspace();
  const action = useOwnedAction(
      `${employeeId}:${kind}:${initial.id}:${operation}`,
    ),
    [row, setRow] = useState(initial);
  const recovery = useWriteRecovery(financeRecoveryKey(employeeId, kind));
  const [reconcile, setReconcile] = useState(recovery.state.required);
  const currency = financeCurrency(row, fallbackCurrency),
    isRepay = operation === "repay",
    isDisburse = operation === "disburse",
    balance = outstanding(row),
    defaultMinor =
      kind === "reimbursements" ? balance : repaymentAmount(kind, row);
  const form = useForm<z.infer<typeof actionForm>>({
    resolver: zodResolver(actionForm),
    defaultValues: {
      amount: decimalMoney(defaultMinor, exponentForCurrency(currency)),
      date: localCalendarDate(new Date()),
      payment_method: "DIRECT",
      notes: "",
      reason: "",
    },
  });
  const reload = async () => {
    const version = recovery.recovery.snapshot().version;
    if (recovery.recovery.snapshot().pending) return;
    try {
      const fresh = await financeApi.get(store.api, context, kind, row.id);
      if (
        !action.current() ||
        recovery.recovery.snapshot().pending ||
        recovery.recovery.snapshot().version !== version
      )
        return;
      if (fresh.employee_id !== employeeId)
        throw Error("This financial record is unavailable.");
      setRow(fresh);
      setReconcile(false);
      form.reset({
        ...form.getValues(),
        amount: decimalMoney(
          kind === "reimbursements"
            ? outstanding(fresh)
            : repaymentAmount(kind, fresh),
          exponentForCurrency(financeCurrency(fresh, fallbackCurrency)),
        ),
      });
      action.setError("");
    } catch (e) {
      if (action.current()) action.setError(safeMessage(e));
    }
  };
  const available = financeActions(kind, role, row.status, balance).includes(
    operation,
  );
  return (
    <Dialog
      open
      title={`${operation[0]!.toUpperCase() + operation.slice(1)} ${labels[kind]}`}
      description={`Record #${row.id}. The server enforces the current status and balance.`}
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
    >
      <FormPage
        title="Action details"
        onSubmit={form.handleSubmit(async (v) => {
          let body: FinanceActionBody = {};
          if (isRepay) {
            let minor: number;
            try {
              minor = toMinor(Number(v.amount), exponentForCurrency(currency));
            } catch {
              form.setError("amount", { message: "Enter a valid amount." });
              return;
            }
            if (!Number.isFinite(Number(v.amount)) || minor <= 0) {
              form.setError("amount", { message: "Enter a positive amount." });
              return;
            }
            if (minor > balance) {
              form.setError("amount", {
                message: "Cannot exceed outstanding balance.",
              });
              return;
            }
            body = {
              amount_minor: minor,
              repayment_date: v.date,
              notes: v.notes.trim(),
            };
          } else if (isDisburse) body = { disbursed_date: v.date };
          else if (operation === "pay")
            body = {
              payment_method: v.payment_method,
              paid_date: v.date,
              notes: v.notes.trim(),
            };
          else if (operation === "reject") {
            if (!v.reason.trim()) {
              form.setError("reason", {
                message: "Rejection reason is required.",
              });
              return;
            }
            body = { reason: v.reason.trim() };
          }
          const ok = await action.run<FinanceRecord | void>(
            async () => {
              recovery.recovery.begin();
              try {
                return await (operation === "delete"
                  ? financeApi.remove(store.api, context, kind, row.id)
                  : financeApi.action(
                      store.api,
                      context,
                      kind,
                      row.id,
                      operation,
                      body,
                    ));
              } finally {
                recovery.recovery.settled();
              }
            },
            () => close(),
          );
          if (!ok && action.current()) setReconcile(true);
        })}
        saveActions={
          <>
            <Button
              type="submit"
              pending={action.pending}
              disabled={reconcile || !available}
            >
              Confirm {operation}
            </Button>
            <Button
              variant="secondary"
              disabled={action.pending}
              onClick={close}
            >
              Cancel
            </Button>
          </>
        }
      >
        {!available && (
          <InlineAlert>
            This action is no longer available for the persisted status.
          </InlineAlert>
        )}
        <p>Current status: {row.status}</p>
        {isRepay && (
          <p>
            Outstanding balance:{" "}
            <MoneyText minor={balance} currency={currency} />
          </p>
        )}
        <fieldset
          disabled={action.pending || reconcile || !available}
          className="field-stack"
        >
          {isRepay && (
            <RHFField
              control={form.control}
              name="amount"
              label={`Repayment amount (${currency})`}
              inputProps={{ inputMode: "decimal" }}
            />
          )}
          {(isRepay || isDisburse || operation === "pay") && (
            <RHFField
              control={form.control}
              name="date"
              label={
                isDisburse
                  ? "Disbursal date"
                  : isRepay
                    ? "Repayment date"
                    : "Paid date"
              }
              inputProps={{ type: "date" }}
            />
          )}
          {operation === "pay" && (
            <RHFSelect
              control={form.control}
              name="payment_method"
              label="Payment method"
              options={[
                { value: "DIRECT", label: "Direct bank transfer / cash" },
                { value: "PAYROLL", label: "Included in payroll" },
              ]}
            />
          )}
          {(isRepay || operation === "pay") && (
            <RHFTextarea control={form.control} name="notes" label="Notes" />
          )}
          {operation === "reject" && (
            <RHFTextarea
              control={form.control}
              name="reason"
              label="Rejection reason"
              required
            />
          )}
        </fieldset>
        {(isDisburse || isRepay || operation === "pay") && (
          <p className="text-secondary">
            Payment references are not stored by this action in the current
            backend.
          </p>
        )}
        {isDisburse && (
          <>
            <p className="text-secondary">
              Additional disbursal notes are not stored by the current backend.
            </p>
            {kind === "loans" && (
              <p>
                Start deduction date:{" "}
                {recordText(row, "start_deduction_date") || "Not set"}. This
                action cannot change the stored deduction date.
              </p>
            )}
          </>
        )}
        {operation === "delete" && (
          <p>
            Permanently delete this request? Disbursed, approved and paid audit
            history may prevent deletion.
          </p>
        )}
        {reconcile && (
          <InlineAlert tone="error">
            The action did not return a confirmed result. Reload persisted state
            before attempting another action.
            <Button
              variant="secondary"
              disabled={recovery.state.pending}
              onClick={() => void reload()}
            >
              Reload persisted record
            </Button>
          </InlineAlert>
        )}
        {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      </FormPage>
    </Dialog>
  );
}
