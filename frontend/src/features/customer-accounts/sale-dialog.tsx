import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  Controller,
  useForm,
  useWatch,
  type Control,
  type UseFormSetValue,
} from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { UserRound } from "lucide-react";
import {
  Button,
  FormDialog,
  FormErrorSummary,
  InlineAlert,
  RHFField,
  RHFMoneyInput,
  RHFSelect,
  useOptionalToast,
} from "../../design-system";
import {
  accountResources,
  accountsApi,
  type SaleResult,
} from "../../api/accounts";
import { useClient } from "../../api/clients";
import { useWriteKey } from "../../api/idempotency";
import { useResourceAction } from "../../api/resource-hooks";
import { canManage, canReadBackOffice } from "../../auth/permissions";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { today } from "../../domain/dates";
import { decimalMoney, exponentForCurrency } from "../../domain/money";
import { CreditNotice, NO_CREDIT_BLOCK, type CreditState } from "./credit-notice";
import { creditPolicyOf } from "./credit-model";
import { CustomerCombobox } from "./customer-search";
import {
  EntryDateField,
  EntrySection,
  EntrySummary,
  ModeToggle,
  NoteField,
} from "./entry-parts";
import { LineFields } from "./line-fields";
import {
  addDays,
  creditDaysFor,
  entryTotals,
  methodOptions,
  type TaxContext,
} from "./model";
import { useSalesTax } from "./sales-tax";
import { TaxRateField, taxSummaryRows } from "./tax-parts";
import {
  mapAccountErrors,
  saleDefaults,
  saleFormSchema,
  salePayload,
  type SaleForm,
} from "./schemas";
import "./sale.css";

const labels: Record<string, string> = {
  client_id: "Customer",
  entry_date: "Sale date",
  due_date: "Due date",
  reference_no: "Bill number",
  note: "Note",
  mode: "Enter sale as",
  lines: "Lines",
  amount_minor: "Sale total",
  paid_now_minor: "Paid now",
  method: "Payment method",
  tax_rate_milli: "Tax %",
};
export function fieldLabel(path: string): string {
  const line = /^lines\.(\d+)\.(\w+)$/.exec(path);
  if (line) {
    const what =
      line[2] === "description"
        ? "description"
        : line[2] === "quantity_milli"
          ? "quantity"
          : line[2] === "tax_rate_milli"
            ? "tax rate"
            : "unit price";
    return `Item ${Number(line[1]) + 1} ${what}`;
  }
  return labels[path] ?? (path === "lines.root" ? labels.lines! : path);
}

/** Quick due dates next to the field: days after the sale date. */
const DUE_CHIPS = [
  { label: "Today", days: 0 },
  { label: "7 days", days: 7 },
  { label: "15 days", days: 15 },
  { label: "30 days", days: 30 },
] as const;

/** The customer box of the sale form (server search, see CustomerCombobox) with the walk-in shortcut next to it. */
function CustomerPicker({
  control,
  titleId,
  walkIn,
  currency,
  clientsHref,
  onValueChange,
  onWalkIn,
  walkInPending,
}: {
  control: Control<SaleForm>;
  titleId: string;
  walkIn: { id: number; name: string } | null;
  currency: string;
  clientsHref: string;
  /** `creditDays`: the picked customer's credit days from the search row (a cashier cannot read the customer record). */
  onValueChange: (
    id: number | null,
    name: string,
    creditDays: number | null,
  ) => void;
  onWalkIn: () => void;
  walkInPending: boolean;
}) {
  const errorId = useId();
  const extra = useMemo(
    () =>
      walkIn
        ? {
            value: String(walkIn.id),
            label: "Walk-in customer",
            description: "No account",
          }
        : null,
    [walkIn],
  );
  return (
    <div className="entry-customer">
      <Controller
        control={control}
        name="client_id"
        render={({ field, fieldState }) => (
          <div className="entry-customer-field">
            <CustomerCombobox
              name={field.name}
              ref={field.ref}
              onBlur={field.onBlur}
              aria-labelledby={titleId}
              aria-required
              aria-describedby={fieldState.error ? errorId : undefined}
              invalid={!!fieldState.error}
              placeholder="Search customers by name or phone"
              currency={currency}
              clientsHref={clientsHref}
              extra={extra}
              value={field.value ? field.value : null}
              onChoose={(choice) => {
                field.onChange(choice?.value ?? "");
                onValueChange(
                  choice ? Number(choice.value) : null,
                  choice?.name ?? "",
                  choice?.row?.credit_days ?? null,
                );
              }}
            />
            {fieldState.error && (
              <p id={errorId} className="field-error">
                {fieldState.error.message}
              </p>
            )}
          </div>
        )}
      />
      <Button
        className="entry-customer-action"
        variant="secondary"
        pending={walkInPending}
        onClick={onWalkIn}
      >
        <UserRound aria-hidden="true" />
        Walk-in customer (no account)
      </Button>
    </div>
  );
}

/**
 * The payment block: "Paid now", the method (only when something is paid) and the live totals. It watches the lines
 * itself, so typing in a line re-renders this block and the line, not the whole dialog.
 */
function PaymentSection({
  control,
  setValue,
  currency,
  tax,
}: {
  control: Control<SaleForm>;
  setValue: UseFormSetValue<SaleForm>;
  currency: string;
  /** The organization charges sales tax: the summary shows the subtotal and the tax, and the total includes it. */
  tax: TaxContext | null;
}) {
  const [mode, lines, amount, paidNow, rate, method, billDiscount] = useWatch({
    control,
    name: [
      "mode",
      "lines",
      "amount_minor",
      "paid_now_minor",
      "tax_rate_milli",
      "method",
      "bill_discount_value",
    ],
  });
  const [showDiscount, setShowDiscount] = useState(
    billDiscount !== null && billDiscount !== undefined && billDiscount > 0,
  );
  const totals = entryTotals(
    {
      mode: mode ?? "lines",
      lines: lines ?? [],
      amount_minor: amount ?? null,
      tax_rate_milli: rate ?? null,
      bill_discount_value: billDiscount ?? null,
    },
    tax,
  );
  const total = totals?.total_minor ?? null;
  const paid = paidNow ?? 0;
  const placeholder = decimalMoney(0, exponentForCurrency(currency));
  return (
    <div className="entry-payment">
      <div className="entry-grid entry-grid-2">
        <RHFMoneyInput
          control={control}
          name="paid_now_minor"
          label={labels.paid_now_minor!}
          currency={currency}
          placeholder={placeholder}
          hint="Leave empty for a credit sale."
          labelAction={
            <Button
              className="entry-paid-action"
              variant="ghost"
              size="xs"
              disabled={total === null || total <= 0}
              onClick={() =>
                setValue("paid_now_minor", total, {
                  shouldDirty: true,
                  shouldValidate: true,
                })
              }
            >
              Paid in full
            </Button>
          }
        />
        {paid > 0 && (
          <RHFSelect
            control={control}
            name="method"
            label={labels.method!}
            options={methodOptions}
          />
        )}
        {paid > 0 && method !== "cash" && (
          <RHFField
            control={control}
            name="payment_reference"
            label="UTR / Reference #"
            inputProps={{ placeholder: "e.g. UTR / Auth / Cheque #" }}
            hint="Optional transaction reference"
          />
        )}
      </div>
      {!showDiscount ? (
        <div className="pt-2">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => setShowDiscount(true)}
          >
            + Add discount
          </Button>
        </div>
      ) : (
        <div className="entry-grid entry-grid-2 pt-2">
          <RHFField
            control={control}
            name="bill_discount_value"
            label="Discount %"
            inputProps={{
              type: "number",
              min: 0,
              max: 100,
              placeholder: "e.g. 10",
              onChange: (e) => {
                const val =
                  e.target.value === "" ? null : Number(e.target.value);
                setValue("bill_discount_value", val, {
                  shouldDirty: true,
                  shouldValidate: true,
                });
              },
            }}
            hint="Percentage discount on entire sale"
          />
        </div>
      )}
      <EntrySummary
        label="Sale summary"
        currency={currency}
        unavailable={totals === null}
        rows={[
          ...(tax && totals
            ? [
                ...(totals.discount_minor > 0
                  ? [
                      { label: "Gross subtotal", minor: totals.gross_minor },
                      {
                        label: `Discount${billDiscount ? ` (${billDiscount}%)` : ""}`,
                        minor: totals.discount_minor,
                      },
                    ]
                  : []),
                ...taxSummaryRows(totals, tax, "Sale total"),
              ]
            : [
                ...(totals && totals.discount_minor > 0
                  ? [
                      { label: "Subtotal", minor: totals.gross_minor },
                      {
                        label: `Discount${billDiscount ? ` (${billDiscount}%)` : ""}`,
                        minor: totals.discount_minor,
                      },
                    ]
                  : []),
                {
                  label: "Sale total",
                  minor: total ?? 0,
                  emphasis: "total" as const,
                },
              ]),
          { label: "Paid now", minor: paid },
          {
            label: "Balance due",
            minor: Math.max(0, (total ?? 0) - paid),
            emphasis: "due",
          },
        ]}
      />
    </div>
  );
}

/**
 * Record a sale. With `clientId` the customer is fixed (statement page); without it the dialog asks for one, and offers
 * the walk-in customer shortcut. "Paid now" turns it into a cash sale (a linked payment is created by the server).
 * `onRecorded` receives the saved sale; the dialog confirms with a toast unless `quiet` (the caller announces it).
 */
export function SaleDialog({
  clientId,
  clientName,
  close,
  onRecorded,
  quiet = false,
}: {
  clientId?: number;
  clientName?: string;
  close: () => void;
  onRecorded?: (result: SaleResult, customerName: string) => void;
  /** No "Sale recorded" toast from the dialog: the caller announces it (with a receipt action) in `onRecorded`. */
  quiet?: boolean;
}) {
  const { store } = useAuth();
  const { context, organization, role } = useWorkspace();
  const currency = organization.currency;
  const toast = useOptionalToast();
  // The credit-limit policy (Settings): "off" changes nothing about the dialog. The notice reports back whether Save is blocked.
  const creditPolicy = creditPolicyOf(organization);
  const [credit, setCredit] = useState<CreditState>(NO_CREDIT_BLOCK);
  const onCreditChange = useCallback((next: CreditState) => setCredit(next), []);
  // Null while the organization does not charge sales tax: nothing about the dialog changes then.
  const tax = useSalesTax();
  const fixed = clientId !== undefined;
  const [walkIn, setWalkIn] = useState<{ id: number; name: string } | null>(
    null,
  );
  const dueTouched = useRef(false);
  // Whether the user chose the due date (a render-visible copy of the ref): only a chosen date is sent.
  const [dueChosen, setDueChosen] = useState(false);
  // The picked customer's name, for the confirmation after saving.
  const [pickedName, setPickedName] = useState("");
  // The picked customer's credit days as the search row carries them: the only source for a cashier.
  const [pickedCreditDays, setPickedCreditDays] = useState<number | null>(null);
  const customerTitleId = useId();
  const noteTitleId = useId();
  const write = useWriteKey();

  const startDate = useMemo(() => today(organization), [organization]);
  const form = useForm<SaleForm>({
    resolver: zodResolver(saleFormSchema(!fixed, tax)),
    defaultValues: {
      ...saleDefaults(
        startDate,
        addDays(
          startDate,
          creditDaysFor(undefined, organization.default_due_days),
        ),
      ),
      client_id: fixed ? String(clientId) : "",
    },
  });
  const action = useResourceAction(
    (error) => mapAccountErrors(error, form.setError),
    { waitForRefresh: false },
  );
  const walkInAction = useResourceAction();
  // Only what drives this shell; the lines and the totals are watched by their own components.
  const [pickedClient, entryDate, dueDate, mode] = useWatch({
    control: form.control,
    name: ["client_id", "entry_date", "due_date", "mode"],
  });
  const selectedId = fixed ? clientId : Number(pickedClient) || null;
  const isWalkIn = walkIn !== null && selectedId === walkIn.id;

  // The due date follows the customer's credit days (else the organization default) and the sale date, until the user
  // sets it. The customer's credit days arrive after the dialog opens, so this runs again when they do.
  // The customer record is a back-office read a cashier cannot make; the cashier's days come from the search row. This is only
  // the date shown: the sale is sent without a due date until the user sets one, so the server applies the customer's terms.
  const customer = useClient(selectedId, !isWalkIn && canReadBackOffice(role));
  const days = isWalkIn
    ? 0
    : creditDaysFor(
        customer.data?.meta_json,
        organization.default_due_days,
        customer.data ? customer.data.credit_days : pickedCreditDays,
      );
  useEffect(() => {
    if (dueTouched.current || !/^\d{4}-\d{2}-\d{2}$/.test(entryDate ?? ""))
      return;
    form.setValue("due_date", addDays(entryDate ?? startDate, days));
  }, [entryDate, days, form, startDate]);

  async function chooseWalkIn() {
    let found: { client_id: number; name: string } | undefined;
    const done = await walkInAction.run(
      async () => {
        found = await accountsApi.walkIn(store.api, context);
      },
      [],
      "",
    );
    if (!done || !found) return;
    setWalkIn({ id: found.client_id, name: found.name });
    form.setValue("client_id", String(found.client_id), {
      shouldValidate: true,
    });
  }

  const title = clientName ? `Record sale for ${clientName}` : "Record sale";
  const amountPlaceholder = decimalMoney(0, exponentForCurrency(currency));
  const clientsHref = `/org/${context.orgId}/clients`;
  return (
    <FormDialog
      open
      size="lg"
      className="entry-dialog"
      title={title}
      description="Add what was sold. Enter an amount in Paid now to record a cash sale."
      submitLabel="Save sale"
      submitDisabled={(credit.blocked && !credit.override) || credit.checking}
      dirty={form.formState.isDirty}
      pending={action.pending}
      error={action.error}
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
      onSubmit={form.handleSubmit(async (v) => {
        const target = fixed ? clientId : Number(v.client_id);
        // One request per attempt even if Save is hit twice before the dialog re-renders; a retry after a failure
        // reuses the key, so the server replays the first outcome instead of recording a second sale.
        await write.once(async () => {
          let result: SaleResult | undefined;
          const ok = await action.run(
            async () => {
              const body = salePayload(v, { tax });
              // The server defaults the due date from the customer's credit days (else the organization's); only a date the user
              // chose, or the walk-in customer's same-day due date, is sent.
              if (!dueChosen && !isWalkIn) delete body.due_date;
              // Only an owner or admin who ticked "Allow this sale anyway" while the limit blocks it.
              if (credit.blocked && credit.override)
                body.override_credit_limit = true;
              result = await accountsApi.recordSale(
                store.api,
                context,
                target,
                body,
                { idempotencyKey: write.key() },
              );
            },
            accountResources,
            quiet
              ? ""
              : (v.paid_now_minor ?? 0) > 0
                ? "Cash sale recorded."
                : "Sale recorded.",
          );
          if (!ok) return;
          write.renew();
          form.reset(v);
          close();
          // "warn" policy: the sale is recorded and the server says how far over the limit the customer now is.
          if (result?.credit_warning)
            toast?.notify({
              tone: "warning",
              title: "Customer is over their credit limit",
            });
          if (result) onRecorded?.(result, clientName ?? pickedName);
        });
      })}
    >
      <div className="entry-form">
        {form.formState.submitCount > 0 && (
          <FormErrorSummary
            errors={form.formState.errors}
            getLabel={fieldLabel}
          />
        )}
        {walkInAction.error && (
          <InlineAlert tone="error">{walkInAction.error}</InlineAlert>
        )}
        <EntrySection title="Customer" titleId={customerTitleId}>
          {fixed ? (
            <p className="entry-readonly">
              {clientName ?? `Customer ${clientId}`}
            </p>
          ) : (
            <CustomerPicker
              control={form.control}
              titleId={customerTitleId}
              walkIn={walkIn}
              currency={currency}
              clientsHref={clientsHref}
              onValueChange={(_id, name, creditDays) => {
                setPickedName(name);
                setPickedCreditDays(creditDays);
              }}
              onWalkIn={() => void chooseWalkIn()}
              walkInPending={walkInAction.pending}
            />
          )}
        </EntrySection>

        <EntrySection title="Details">
          <div className="entry-grid entry-grid-3">
            <EntryDateField
              control={form.control}
              name="entry_date"
              label={labels.entry_date!}
            />
            <div className="entry-due">
              <RHFField
                control={form.control}
                name="due_date"
                label={labels.due_date!}
                hint="Defaults from the customer's credit days."
                inputProps={{ type: "date" }}
                onValueChange={() => {
                  dueTouched.current = true;
                  setDueChosen(true);
                }}
              />
              <div
                className="entry-chips"
                role="group"
                aria-label="Quick due dates"
              >
                {DUE_CHIPS.map((chip) => {
                  const date = /^\d{4}-\d{2}-\d{2}$/.test(entryDate ?? "")
                    ? addDays(entryDate ?? startDate, chip.days)
                    : "";
                  return (
                    <Button
                      key={chip.label}
                      variant="secondary"
                      size="xs"
                      aria-pressed={date !== "" && dueDate === date}
                      disabled={date === ""}
                      onClick={() => {
                        dueTouched.current = true;
                        setDueChosen(true);
                        form.setValue("due_date", date, {
                          shouldDirty: true,
                          shouldValidate: true,
                        });
                      }}
                    >
                      {chip.label}
                    </Button>
                  );
                })}
              </div>
            </div>
            <RHFField
              control={form.control}
              name="reference_no"
              label={labels.reference_no!}
              hint="Leave empty to number it automatically."
              inputProps={{ placeholder: "Automatic" }}
            />
          </div>
        </EntrySection>

        <EntrySection
          title="Items"
          action={
            <ModeToggle
              label={labels.mode!}
              value={mode ?? "lines"}
              onChange={(next) =>
                form.setValue("mode", next, { shouldDirty: true })
              }
            />
          }
        >
          {mode === "total" ? (
            <div className="entry-grid entry-grid-2">
              <RHFMoneyInput
                control={form.control}
                name="amount_minor"
                label={
                  tax?.inclusive
                    ? `${labels.amount_minor!} (incl. tax)`
                    : labels.amount_minor!
                }
                currency={currency}
                placeholder={amountPlaceholder}
                required
              />
              {tax && (
                <TaxRateField
                  control={form.control}
                  name="tax_rate_milli"
                  tax={tax}
                />
              )}
            </div>
          ) : (
            <LineFields
              control={form.control}
              setValue={form.setValue}
              getValues={form.getValues}
              errors={form.formState.errors}
              currency={currency}
              clientId={selectedId}
              stockWarning
              tax={tax}
            />
          )}
        </EntrySection>

        <EntrySection title="Payment">
          <PaymentSection
            control={form.control}
            setValue={form.setValue}
            currency={currency}
            tax={tax}
          />
          {creditPolicy !== "off" && (
            <CreditNotice
              control={form.control}
              tax={tax}
              currency={currency}
              customerId={isWalkIn ? null : selectedId}
              customerName={clientName ?? pickedName}
              policy={creditPolicy}
              canOverride={canManage(role)}
              onChange={onCreditChange}
            />
          )}
        </EntrySection>

        <EntrySection title="Note" titleId={noteTitleId}>
          <NoteField
            control={form.control}
            name="note"
            labelId={noteTitleId}
            placeholder="Anything to remember about this sale (optional)"
          />
        </EntrySection>
      </div>
    </FormDialog>
  );
}
