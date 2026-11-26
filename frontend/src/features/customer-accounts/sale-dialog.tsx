import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Link } from "react-router-dom";
import {
  Controller,
  useForm,
  useWatch,
  type Control,
  type UseFormSetValue,
} from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  Banknote,
  Calendar,
  ChevronDown,
  CreditCard,
  FileClock,
  Hash,
  Landmark,
  Lock,
  QrCode,
  Store,
  Truck,
  User,
  UserRound,
} from "lucide-react";
import {
  Button,
  FormDialog,
  FormErrorSummary,
  InlineAlert,
  Input,
  MoneyInput,
  Popover,
  RHFCombobox,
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
import { canBackdate, canManage, canReadBackOffice } from "../../auth/permissions";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { today } from "../../domain/dates";
import { decimalMoney, exponentForCurrency } from "../../domain/money";
import {
  DEFAULT_SAMPLE_OUTLETS,
  parseRetailStaffConfig,
  resolveActiveOutlet,
  resolveActiveSalesperson,
  resolveActiveVehicle,
} from "../../domain/outlets-staff";
import { parsePaymentConfig } from "../../domain/payment-modes";
import { CreditNotice, NO_CREDIT_BLOCK, type CreditState } from "./credit-notice";
import { creditPolicyOf } from "./credit-model";
import { CustomerCombobox } from "./customer-search";
import {
  EntryDateField,
  EntrySummary,
  ModeToggle,
  NoteField,
} from "./entry-parts";
import { LineFields } from "./line-fields";
import {
  addDays,
  creditDaysFor,
  entryTotals,
  isWalkIn as isWalkInMeta,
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

function formatChipDate(iso: string | undefined): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return "Today";
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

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
 * The POS payment & live totals sidebar: 1-click payment modes, editable "Paid now" (supports partial payments),
 * conditional Due date (Credit or partial payment, disabled for walk-in), credit limit notice, and live totals.
 */
function PaymentSection({
  control,
  setValue,
  currency,
  tax,
  isWalkIn,
  dueDateSlot,
  creditNoticeSlot,
}: {
  control: Control<SaleForm>;
  setValue: UseFormSetValue<SaleForm>;
  currency: string;
  /** The organization charges sales tax: the summary shows the subtotal and the tax, and the total includes it. */
  tax: TaxContext | null;
  isWalkIn: boolean;
  dueDateSlot: ReactNode;
  creditNoticeSlot?: ReactNode;
}) {
  const [
    mode,
    lines,
    amount,
    paidNow,
    rate,
    method,
    billDiscount,
    billDiscIsPercent,
  ] = useWatch({
    control,
    name: [
      "mode",
      "lines",
      "amount_minor",
      "paid_now_minor",
      "tax_rate_milli",
      "method",
      "bill_discount_value",
      "bill_discount_is_percent",
    ],
  });
  const [showDiscount, setShowDiscount] = useState(
    billDiscount !== null && billDiscount !== undefined && billDiscount > 0,
  );
  const discountInputId = useId();
  const [autoPayFull, setAutoPayFull] = useState(false);
  const isGst = tax?.label?.trim().toUpperCase() === "GST";
  const isIndianGst = isGst && currency === "INR";
  const [isInterstate, setIsInterstate] = useState(false);
  const isPercent = billDiscIsPercent !== false;

  const totals = entryTotals(
    {
      mode: mode ?? "lines",
      lines: lines ?? [],
      amount_minor: amount ?? null,
      tax_rate_milli: rate ?? null,
      bill_discount_value: billDiscount ?? null,
      bill_discount_is_percent: isPercent,
    },
    tax,
  );
  const total = totals?.total_minor ?? null;
  const paid = paidNow ?? 0;
  const placeholder = decimalMoney(0, exponentForCurrency(currency));
  const { organization } = useWorkspace();
  const paymentConfig = useMemo(
    () => parsePaymentConfig(organization?.meta_json),
    [organization?.meta_json],
  );
  const isCredit = paid === 0;
  const prevWalkIn = useRef(isWalkIn);
  const prevTotal = useRef(total);

  // When Walk-in customer is selected, switch to Cash & auto-fill full payment; keep syncing while auto-pay is active.
  useEffect(() => {
    const justSwitchedToWalkIn = isWalkIn && !prevWalkIn.current;
    const justLeftWalkIn = !isWalkIn && prevWalkIn.current;
    prevWalkIn.current = isWalkIn;
    const totalChanged = total !== prevTotal.current;
    prevTotal.current = total;

    if (justLeftWalkIn) {
      setAutoPayFull(false);
      return;
    }

    if (justSwitchedToWalkIn) {
      setAutoPayFull(true);
      if (!method) {
        setValue("method", "cash", { shouldDirty: true, shouldValidate: true });
      }
      if (total !== null && total > 0) {
        setValue("paid_now_minor", total, {
          shouldDirty: true,
          shouldValidate: true,
        });
      }
      return;
    }

    if ((isWalkIn || autoPayFull) && totalChanged && total !== null) {
      setValue("paid_now_minor", total > 0 ? total : null, {
        shouldDirty: true,
        shouldValidate: true,
      });
    }
  }, [isWalkIn, autoPayFull, total, method, setValue]);

  // Due date is needed whenever Credit is chosen OR Paid now < Sale Total (never for Walk-in).
  const needsDueDate =
    !isWalkIn && (isCredit || (total !== null && total > 0 && paid < total));

  function pickInstantMode(targetMethod: "cash" | "upi" | "card" | "bank") {
    setAutoPayFull(true);
    setValue("method", targetMethod, { shouldDirty: true, shouldValidate: true });
    if (total !== null && total > 0) {
      setValue("paid_now_minor", total, {
        shouldDirty: true,
        shouldValidate: true,
      });
    }
  }

  return (
    <div className="pos-payment-panel">
      <div className="pos-mode-bar" role="group" aria-label="Payment mode">
        {paymentConfig.cash && (
          <Button
            type="button"
            size="xs"
            variant={!isCredit && method === "cash" ? "primary" : "secondary"}
            onClick={() => pickInstantMode("cash")}
          >
            <Banknote size={14} aria-hidden="true" />
            Cash
          </Button>
        )}
        {paymentConfig.upi && (
          <Button
            type="button"
            size="xs"
            variant={!isCredit && method === "upi" ? "primary" : "secondary"}
            onClick={() => pickInstantMode("upi")}
          >
            <QrCode size={14} aria-hidden="true" />
            UPI / QR
          </Button>
        )}
        {paymentConfig.card && (
          <Button
            type="button"
            size="xs"
            variant={!isCredit && method === "card" ? "primary" : "secondary"}
            onClick={() => pickInstantMode("card")}
          >
            <CreditCard size={14} aria-hidden="true" />
            Card
          </Button>
        )}
        {paymentConfig.bank && (
          <Button
            type="button"
            size="xs"
            variant={!isCredit && method === "bank" ? "primary" : "secondary"}
            onClick={() => pickInstantMode("bank")}
          >
            <Landmark size={14} aria-hidden="true" />
            Bank
          </Button>
        )}
        {paymentConfig.credit && (
          <Button
            type="button"
            size="xs"
            disabled={isWalkIn}
            title={
              isWalkIn
                ? "Credit is not available for walk-in customers"
                : undefined
            }
            variant={!isWalkIn && isCredit ? "primary" : "secondary"}
            onClick={() => {
              setAutoPayFull(false);
              setValue("paid_now_minor", 0, {
                shouldDirty: true,
                shouldValidate: true,
              });
            }}
          >
            <FileClock size={14} aria-hidden="true" />
            Credit (Unpaid)
          </Button>
        )}
      </div>

      <div className="pos-paid-grid">
        <RHFMoneyInput
          control={control}
          name="paid_now_minor"
          label={labels.paid_now_minor!}
          currency={currency}
          placeholder={placeholder}
          hint={
            isWalkIn
              ? "Walk-in sales require full payment."
              : "Leave empty for credit, or edit for partial payment."
          }
          onValueChange={(nextVal) => {
            setAutoPayFull(false);
            if ((nextVal ?? 0) > 0 && !method) {
              setValue("method", "cash");
            }
          }}
          labelAction={
            <Button
              className="entry-paid-action"
              variant="ghost"
              size="xs"
              disabled={total === null || total <= 0}
              onClick={() => {
                setAutoPayFull(true);
                setValue("paid_now_minor", total, {
                  shouldDirty: true,
                  shouldValidate: true,
                });
              }}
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
      </div>

      {paid > 0 && method !== "cash" && (
        <RHFField
          control={control}
          name="payment_reference"
          label="UTR / Reference #"
          inputProps={{ placeholder: "e.g. UTR / Auth / Cheque #" }}
        />
      )}

      {!showDiscount ? (
        <div className="pos-quick-links">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => {
              setShowDiscount(true);
              setValue("bill_discount_is_percent", true, { shouldDirty: true });
            }}
          >
            + Add discount
          </Button>
          {isIndianGst && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => setIsInterstate((prev) => !prev)}
            >
              GST: {isInterstate ? "Inter-State (IGST)" : "Intra-State (CGST+SGST)"}
            </Button>
          )}
        </div>
      ) : (
        <div className="pos-discount-box">
          <div className="form-field">
            <div className="field-label-row flex items-center justify-between">
              <label htmlFor={discountInputId} className="field-label">
                {isPercent ? "Discount %" : "Discount amount"}
              </label>
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant={isPercent ? "secondary" : "ghost"}
                  size="xs"
                  onClick={() => {
                    if (!isPercent) {
                      setValue("bill_discount_value", null, { shouldDirty: true });
                    }
                    setValue("bill_discount_is_percent", true, {
                      shouldDirty: true,
                    });
                  }}
                >
                  %
                </Button>
                <Button
                  type="button"
                  variant={!isPercent ? "secondary" : "ghost"}
                  size="xs"
                  onClick={() => {
                    if (isPercent) {
                      setValue("bill_discount_value", null, { shouldDirty: true });
                    }
                    setValue("bill_discount_is_percent", false, {
                      shouldDirty: true,
                    });
                  }}
                >
                  {currency}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => {
                    setShowDiscount(false);
                    setValue("bill_discount_value", null, {
                      shouldDirty: true,
                    });
                  }}
                >
                  Remove
                </Button>
              </div>
            </div>
            <Controller
              control={control}
              name="bill_discount_value"
              render={({ field }) =>
                isPercent ? (
                  <Input
                    id={discountInputId}
                    aria-label="Discount %"
                    type="number"
                    min={0}
                    max={100}
                    step="any"
                    placeholder="e.g. 10"
                    value={
                      field.value !== null && field.value !== undefined
                        ? String(field.value)
                        : ""
                    }
                    onChange={(e) => {
                      const raw = e.target.value.trim();
                      if (raw === "") {
                        field.onChange(null);
                        return;
                      }
                      const parsed = Number(raw);
                      if (!Number.isFinite(parsed)) return;
                      field.onChange(Math.max(0, Math.min(100, parsed)));
                    }}
                  />
                ) : (
                  <MoneyInput
                    id={discountInputId}
                    aria-label="Discount amount"
                    currency={currency}
                    placeholder={placeholder}
                    value={typeof field.value === "number" ? field.value : null}
                    onChange={(minor) =>
                      field.onChange(minor !== null ? Math.max(0, minor) : null)
                    }
                  />
                )
              }
            />
          </div>
          {isIndianGst && (
            <div className="pos-quick-links">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => setIsInterstate((prev) => !prev)}
              >
                GST: {isInterstate ? "Inter-State (IGST)" : "Intra-State (CGST+SGST)"}
              </Button>
            </div>
          )}
        </div>
      )}

      {needsDueDate && dueDateSlot}
      {creditNoticeSlot}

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
                        label: `Discount${billDiscount && isPercent ? ` (${billDiscount}%)` : ""}`,
                        minor: totals.discount_minor,
                      },
                    ]
                  : []),
                ...taxSummaryRows(totals, tax, "Sale total", {
                  isIndianGst,
                  isInterstate,
                }),
              ]
            : [
                ...(totals && totals.discount_minor > 0
                  ? [
                      { label: "Subtotal", minor: totals.gross_minor },
                      {
                        label: `Discount${billDiscount && isPercent ? ` (${billDiscount}%)` : ""}`,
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
 * Record a sale in a wide 2-column POS workspace: Customer & compact metadata strip at top,
 * Itemised/Single-total lines + Note on the left (65%), and 1-click Payment + Live Totals on the right (35%).
 * Everything stays visible at one glance with internal scrolling restricted to the line items list.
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
  const { store, session } = useAuth();
  const { context, organization, role } = useWorkspace();
  const currency = organization.currency;
  const toast = useOptionalToast();
  const creditPolicy = creditPolicyOf(organization);
  const [credit, setCredit] = useState<CreditState>(NO_CREDIT_BLOCK);
  const onCreditChange = useCallback((next: CreditState) => setCredit(next), []);
  const tax = useSalesTax();
  const fixed = clientId !== undefined;
  const [walkIn, setWalkIn] = useState<{ id: number; name: string } | null>(
    null,
  );
  const dueTouched = useRef(false);
  const [dueChosen, setDueChosen] = useState(false);
  const [pickedName, setPickedName] = useState("");
  const [pickedCreditDays, setPickedCreditDays] = useState<number | null>(null);
  const [dateOpen, setDateOpen] = useState(false);
  const [staffOpen, setStaffOpen] = useState(false);
  const [billOpen, setBillOpen] = useState(false);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const customerTitleId = useId();
  const noteTitleId = useId();
  const write = useWriteKey();

  const staffConfig = useMemo(
    () => parseRetailStaffConfig(organization.meta_json),
    [organization.meta_json],
  );

  const storedOutletKey = `rook:active_outlet:${organization.id}`;
  const storedSalespersonKey = `rook:active_salesperson:${organization.id}`;
  const storedVehicleKey = `rook:active_vehicle:${organization.id}`;

  const initialOutlet = useMemo(() => {
    try {
      const stored = localStorage.getItem(storedOutletKey);
      return resolveActiveOutlet(staffConfig, stored);
    } catch {
      return resolveActiveOutlet(staffConfig, null);
    }
  }, [staffConfig, storedOutletKey]);

  const initialSalesperson = useMemo(() => {
    try {
      const stored = localStorage.getItem(storedSalespersonKey);
      return resolveActiveSalesperson(staffConfig, stored);
    } catch {
      return resolveActiveSalesperson(staffConfig, null);
    }
  }, [staffConfig, storedSalespersonKey]);

  const initialVehicle = useMemo(() => {
    try {
      const stored = localStorage.getItem(storedVehicleKey);
      return resolveActiveVehicle(staffConfig, stored);
    } catch {
      return resolveActiveVehicle(staffConfig, null);
    }
  }, [staffConfig, storedVehicleKey]);

  const startDate = useMemo(() => today(organization), [organization]);
  const resolver = useMemo(
    () => zodResolver(saleFormSchema(!fixed, tax)),
    [fixed, tax],
  );

  const form = useForm<SaleForm>({
    resolver,
    defaultValues: {
      ...saleDefaults(
        startDate,
        addDays(
          startDate,
          creditDaysFor(undefined, organization.default_due_days),
        ),
      ),
      outlet: initialOutlet,
      salesperson: initialSalesperson,
      vehicle: initialVehicle,
      client_id: fixed ? String(clientId) : "",
    },
  });
  const action = useResourceAction(
    (error) => mapAccountErrors(error, form.setError),
    { waitForRefresh: false },
  );
  const walkInAction = useResourceAction();

  const [
    pickedClient,
    entryDate,
    dueDate,
    referenceNo,
    mode,
    watchedLines,
    watchedAmount,
    currentOutlet,
    currentSalesperson,
    currentVehicle,
  ] = useWatch({
    control: form.control,
    name: [
      "client_id",
      "entry_date",
      "due_date",
      "reference_no",
      "mode",
      "lines",
      "amount_minor",
      "outlet",
      "salesperson",
      "vehicle",
    ],
  });

  useEffect(() => {
    if (initialOutlet && !form.getValues("outlet")) {
      form.setValue("outlet", initialOutlet);
    }
  }, [initialOutlet, form]);

  useEffect(() => {
    if (initialSalesperson && !form.getValues("salesperson")) {
      form.setValue("salesperson", initialSalesperson);
    }
  }, [initialSalesperson, form]);

  useEffect(() => {
    if (initialVehicle && !form.getValues("vehicle")) {
      form.setValue("vehicle", initialVehicle);
    }
  }, [initialVehicle, form]);

  useEffect(() => {
    if (currentOutlet?.trim()) {
      try {
        localStorage.setItem(storedOutletKey, currentOutlet.trim());
      } catch {
        // ignore
      }
    }
  }, [currentOutlet, storedOutletKey]);

  useEffect(() => {
    if (currentSalesperson?.trim()) {
      try {
        localStorage.setItem(storedSalespersonKey, currentSalesperson.trim());
      } catch {
        // ignore
      }
    }
  }, [currentSalesperson, storedSalespersonKey]);

  useEffect(() => {
    if (currentVehicle?.trim()) {
      try {
        localStorage.setItem(storedVehicleKey, currentVehicle.trim());
      } catch {
        // ignore
      }
    }
  }, [currentVehicle, storedVehicleKey]);

  const outletOptions = useMemo(() => {
    const list =
      staffConfig.outlets.length > 0
        ? staffConfig.outlets
        : staffConfig.default_outlet
          ? [staffConfig.default_outlet]
          : DEFAULT_SAMPLE_OUTLETS;
    const set = new Set(list);
    if (initialOutlet) set.add(initialOutlet);
    if (currentOutlet?.trim()) set.add(currentOutlet.trim());
    return Array.from(set).map((name) => ({ value: name, label: name }));
  }, [staffConfig, initialOutlet, currentOutlet]);

  const salespersonOptions = useMemo(() => {
    const list = [...staffConfig.salespersons];
    if (
      staffConfig.default_salesperson &&
      !list.includes(staffConfig.default_salesperson)
    ) {
      list.unshift(staffConfig.default_salesperson);
    }
    const currentUserName =
      session?.user?.display_name || session?.user?.username;
    if (list.length === 0 && currentUserName) {
      list.push(currentUserName);
    }
    const set = new Set(list);
    if (initialSalesperson) set.add(initialSalesperson);
    if (currentSalesperson?.trim()) set.add(currentSalesperson.trim());
    return Array.from(set).map((name) => ({ value: name, label: name }));
  }, [staffConfig, initialSalesperson, currentSalesperson, session?.user]);

  const vehicleOptions = useMemo(() => {
    const list = staffConfig.vehicles.map((v) => v.name);
    const set = new Set(list);
    if (initialVehicle) set.add(initialVehicle);
    if (currentVehicle?.trim()) set.add(currentVehicle.trim());
    return Array.from(set).map((name) => {
      const match = staffConfig.vehicles.find((v) => v.name === name);
      return {
        value: name,
        label: match?.hint ? `${name} (${match.hint})` : name,
      };
    });
  }, [staffConfig, initialVehicle, currentVehicle]);

  const selectedId = fixed ? clientId : Number(pickedClient) || null;
  const customer = useClient(
    selectedId,
    !(walkIn !== null && selectedId === walkIn.id) && canReadBackOffice(role),
  );
  const isWalkIn =
    (walkIn !== null && selectedId === walkIn.id) ||
    (fixed && isWalkInMeta(customer.data?.meta_json));

  useEffect(() => {
    form.setValue("is_walk_in", isWalkIn);
  }, [isWalkIn, form]);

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

  function focusFirstItem() {
    queueMicrotask(() => {
      const itemInput = shellRef.current?.querySelector<HTMLElement>(
        'input[aria-label="Item 1 description"]',
      );
      itemInput?.focus();
    });
  }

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
    dueTouched.current = false;
    setDueChosen(false);
    form.setValue("is_walk_in", true);
    form.setValue("client_id", String(found.client_id), {
      shouldValidate: true,
    });
    focusFirstItem();
  }

  const hasLineItem = useMemo(() => {
    if (mode === "total") return (watchedAmount ?? 0) > 0;
    const lines = watchedLines ?? [];
    return (
      lines.length > 1 ||
      lines.some(
        (l) =>
          l.description.trim() !== "" ||
          l.item_id !== null ||
          l.unit_price_minor !== null,
      )
    );
  }, [mode, watchedLines, watchedAmount]);

  const submitDisabled =
    (credit.blocked && !credit.override) || credit.checking;

  const submitFormRef = useRef<(() => void) | null>(null);
  const handleSaleSubmit = form.handleSubmit(async (v) => {
    const target = fixed ? clientId : Number(v.client_id);
    await write.once(async () => {
      let result: SaleResult | undefined;
      const ok = await action.run(
        async () => {
          const body = salePayload(v, { tax });
          if (!dueChosen || isWalkIn) delete body.due_date;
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
      try {
        if (v.outlet?.trim())
          localStorage.setItem(storedOutletKey, v.outlet.trim());
        if (v.salesperson?.trim())
          localStorage.setItem(storedSalespersonKey, v.salesperson.trim());
      } catch {
        // ignore
      }
      write.renew();
      form.reset(v);
      close();
      if (result?.credit_warning)
        toast?.notify({
          tone: "warning",
          title: "Customer is over their credit limit",
        });
      if (result) onRecorded?.(result, clientName ?? pickedName);
    });
  });

  useEffect(() => {
    submitFormRef.current = () => {
      void handleSaleSubmit();
    };
  });

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (
        (event.ctrlKey || event.metaKey) &&
        event.key === "Enter" &&
        !event.isComposing
      ) {
        if (
          document.querySelector('[data-popover-open="true"]') ||
          document.querySelector('[data-combobox-open="true"]') ||
          document.querySelector(".combobox-popup")
        ) {
          return;
        }
        const el = shellRef.current;
        if (!el) return;
        const active = document.activeElement;
        if (active && !el.contains(active) && !el.closest('[role="dialog"]')?.contains(active)) {
          return;
        }
        if (!action.pending && !submitDisabled) {
          event.preventDefault();
          event.stopPropagation();
          const formEl = el.closest("form");
          const btn = formEl?.id
            ? document.querySelector<HTMLButtonElement>(
                `button[type="submit"][form="${formEl.id}"]`,
              )
            : null;
          if (btn) btn.click();
          else submitFormRef.current?.();
        }
      }
    }
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [action.pending, submitDisabled]);

  const title = clientName ? `Record sale for ${clientName}` : "Record sale";
  const amountPlaceholder = decimalMoney(0, exponentForCurrency(currency));
  const clientsHref = `/org/${context.orgId}/clients`;
  const cashierLocked = !canBackdate(role);

  const dueDateControl = (
    <div className="pos-due-box">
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
      <div className="entry-chips" role="group" aria-label="Quick due dates">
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
  );

  const creditNoticeControl =
    creditPolicy !== "off" ? (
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
    ) : undefined;

  return (
    <FormDialog
      open
      size="pos"
      className="entry-dialog dialog-pos"
      title={title}
      description="Add items on the left; payment and live totals stay in view on the right."
      submitLabel="Save sale"
      submitDisabled={submitDisabled}
      dirty={form.formState.isDirty || hasLineItem}
      preventOutsideClose={form.formState.isDirty || hasLineItem}
      pending={action.pending}
      error={action.error}
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
      onSubmit={handleSaleSubmit}
    >
      <div ref={shellRef} className="pos-shell">
        {form.formState.submitCount > 0 && (
          <FormErrorSummary
            errors={form.formState.errors}
            getLabel={fieldLabel}
          />
        )}
        {walkInAction.error && (
          <InlineAlert tone="error">{walkInAction.error}</InlineAlert>
        )}

        <div className="pos-top-bar">
          <div className="pos-customer-row">
            {fixed ? (
              <div className="pos-customer-fixed">
                <UserRound size={15} aria-hidden="true" />
                <span>{clientName ?? `Customer ${clientId}`}</span>
              </div>
            ) : (
              <div className="pos-customer-inline">
                <span id={customerTitleId} className="pos-customer-label">
                  Customer
                </span>
                <CustomerPicker
                  control={form.control}
                  titleId={customerTitleId}
                  walkIn={walkIn}
                  currency={currency}
                  clientsHref={clientsHref}
                  onValueChange={(id, name, creditDays) => {
                    setPickedName(name);
                    setPickedCreditDays(creditDays);
                    form.setValue(
                      "is_walk_in",
                      walkIn !== null && id === walkIn.id,
                    );
                    if (id !== null) focusFirstItem();
                  }}
                  onWalkIn={() => void chooseWalkIn()}
                  walkInPending={walkInAction.pending}
                />
              </div>
            )}
          </div>

          <div
            className="pos-meta-strip"
            role="group"
            aria-label="Sale details"
          >
            <Popover
              open={dateOpen}
              onOpenChange={setDateOpen}
              label="Date picker"
              trigger={
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  className="pos-meta-pill"
                  aria-expanded={dateOpen}
                  aria-label="Edit sale date"
                  onClick={() => {
                    setDateOpen((prev) => !prev);
                    setStaffOpen(false);
                    setBillOpen(false);
                  }}
                >
                  <Calendar size={13} aria-hidden="true" />
                  <span>{formatChipDate(entryDate)}</span>
                  {cashierLocked ? (
                    <Lock size={11} aria-hidden="true" />
                  ) : (
                    <ChevronDown size={12} aria-hidden="true" />
                  )}
                </Button>
              }
            >
              <EntryDateField
                control={form.control}
                name="entry_date"
                label={labels.entry_date!}
              />
            </Popover>

            <span className="pos-meta-dot" aria-hidden="true">
              •
            </span>

            <Popover
              open={staffOpen}
              onOpenChange={setStaffOpen}
              label="Counter and staff picker"
              trigger={
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  className="pos-meta-pill"
                  aria-expanded={staffOpen}
                  aria-label="Edit counter and salesperson"
                  onClick={() => {
                    setStaffOpen((prev) => !prev);
                    setDateOpen(false);
                    setBillOpen(false);
                  }}
                >
                  <Store size={13} aria-hidden="true" />
                  <span>{currentOutlet || "Default counter"}</span>
                  <span className="pos-meta-sep" aria-hidden="true">
                    /
                  </span>
                  <User size={13} aria-hidden="true" />
                  <span>{currentSalesperson || "Staff"}</span>
                  {currentVehicle && (
                    <>
                      <span className="pos-meta-sep" aria-hidden="true">
                        /
                      </span>
                      <Truck size={13} aria-hidden="true" />
                      <span>{currentVehicle}</span>
                    </>
                  )}
                  <ChevronDown size={12} aria-hidden="true" />
                </Button>
              }
            >
              <div className="pos-popover-fields">
                <RHFCombobox
                  control={form.control}
                  name="outlet"
                  label="Outlet / Counter"
                  placeholder="Select outlet or counter"
                  options={outletOptions}
                  hint={
                    currentOutlet && currentOutlet === initialOutlet
                      ? "Remembered on this device"
                      : staffConfig.default_outlet
                        ? `Default: ${staffConfig.default_outlet}`
                        : "Store location or billing counter"
                  }
                  onCreate={(query) => {
                    form.setValue("outlet", query, {
                      shouldDirty: true,
                      shouldValidate: true,
                    });
                  }}
                />
                <RHFCombobox
                  control={form.control}
                  name="salesperson"
                  label="Salesperson / Attendant"
                  placeholder="Select salesperson or attendant"
                  options={salespersonOptions}
                  hint={
                    currentSalesperson &&
                    currentSalesperson === initialSalesperson
                      ? "Remembered on this device"
                      : staffConfig.default_salesperson
                        ? `Default: ${staffConfig.default_salesperson}`
                        : "Staff member who assisted the customer"
                  }
                  onCreate={(query) => {
                    form.setValue("salesperson", query, {
                      shouldDirty: true,
                      shouldValidate: true,
                    });
                  }}
                />
                {vehicleOptions.length > 0 && (
                  <RHFCombobox
                    control={form.control}
                    name="vehicle"
                    label="Delivery Vehicle / Dispatch"
                    placeholder="Select delivery vehicle (optional)"
                    options={vehicleOptions}
                    onCreate={(query) => {
                      form.setValue("vehicle", query, {
                        shouldDirty: true,
                        shouldValidate: true,
                      });
                    }}
                  />
                )}
                <div className="pos-popover-footer">
                  <Link
                    to={`/org/${context.orgId}/settings/outlets`}
                    target="_blank"
                    rel="noreferrer"
                    className="pos-popover-link"
                  >
                    Configure Outlets & Staff ↗
                  </Link>
                </div>
              </div>
            </Popover>

            <span className="pos-meta-dot" aria-hidden="true">
              •
            </span>

            <Popover
              open={billOpen}
              onOpenChange={setBillOpen}
              label="Bill number picker"
              trigger={
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  className="pos-meta-pill"
                  aria-expanded={billOpen}
                  aria-label="Edit bill number"
                  onClick={() => {
                    setBillOpen((prev) => !prev);
                    setDateOpen(false);
                    setStaffOpen(false);
                  }}
                >
                  <Hash size={13} aria-hidden="true" />
                  <span>
                    {referenceNo?.trim()
                      ? `Bill #${referenceNo.trim()}`
                      : "Bill: Auto"}
                  </span>
                  <ChevronDown size={12} aria-hidden="true" />
                </Button>
              }
            >
              <RHFField
                control={form.control}
                name="reference_no"
                label={labels.reference_no!}
                hint="Leave empty to number it automatically."
                inputProps={{ placeholder: "Automatic" }}
              />
            </Popover>
          </div>
        </div>

        <div className="pos-grid">
          <section className="pos-main-col" aria-label="Items">
            <div className="entry-section-head">
              <h3 className="entry-section-title">Items</h3>
              <ModeToggle
                label={labels.mode!}
                value={mode ?? "lines"}
                onChange={(next) =>
                  form.setValue("mode", next, { shouldDirty: true })
                }
              />
            </div>

            <div className="pos-lines-scroll">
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
            </div>

            <div className="pos-note-bar">
              <h3 id={noteTitleId} className="sr-only">
                Note
              </h3>
              <NoteField
                control={form.control}
                name="note"
                labelId={noteTitleId}
                placeholder="Note: Anything to remember about this sale (optional)"
              />
            </div>
          </section>

          <section className="pos-side-col" aria-label="Payment and totals">
            <div className="entry-section-head">
              <h3 className="entry-section-title">Payment</h3>
              <span className="pos-shortcut-hint">Ctrl/Cmd+Enter to save</span>
            </div>

            <PaymentSection
              control={form.control}
              setValue={form.setValue}
              currency={currency}
              tax={tax}
              isWalkIn={isWalkIn}
              dueDateSlot={dueDateControl}
              creditNoticeSlot={creditNoticeControl}
            />
          </section>
        </div>
      </div>
    </FormDialog>
  );
}
