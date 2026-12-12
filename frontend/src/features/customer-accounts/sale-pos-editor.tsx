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
  ArrowLeft,
  Banknote,
  Calendar,
  ChevronDown,
  CreditCard,
  FileClock,
  Hash,
  Landmark,
  Lock,
  PauseCircle,
  PlayCircle,
  Plus,
  QrCode,
  Split,
  Store,
  Trash2,
  Truck,
  User,
  UserRound,
} from "lucide-react";
import {
  Badge,
  Button,
  DateText,
  FormErrorSummary,
  InlineAlert,
  Input,
  MoneyInput,
  MoneyText,
  Popover,
  RHFCombobox,
  RHFField,
  RHFMoneyInput,
  RHFSelect,
  Select,
  useOptionalToast,
} from "../../design-system";
import {
  accountResources,
  accountsApi,
  type PaymentMethod,
  type SaleResult,
} from "../../api/accounts";
import { useClient } from "../../api/clients";
import { useWriteKey } from "../../api/idempotency";
import { useResourceAction } from "../../api/resource-hooks";
import { canBackdate, canManage, canReadBackOffice } from "../../auth/permissions";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { today } from "../../domain/dates";
import {
  currencyPrefix,
  decimalMoney,
  exponentForCurrency,
} from "../../domain/money";
import {
  DEFAULT_SAMPLE_OUTLETS,
  parseRetailStaffConfig,
  resolveActiveOutlet,
  resolveActiveSalesperson,
  resolveActiveVehicle,
} from "../../domain/outlets-staff";
import { parsePaymentConfig } from "../../domain/payment-modes";
import { orgTaxJurisdiction } from "../../domain/sales-tax";
import { CreditNotice, NO_CREDIT_BLOCK, type CreditState } from "./credit-notice";
import { PosShiftDialog } from "./pos-shift-dialog";
import { creditPolicyOf } from "./credit-model";
import { CustomerCombobox } from "./customer-search";
import { EntryDateField, ModeToggle, NoteField } from "./entry-parts";
import { LineFields } from "./line-fields";
import {
  addDays,
  creditDaysFor,
  customerName,
  entryTotals,
  isWalkIn as isWalkInMeta,
  methodOptions,
  type TaxContext,
} from "./model";
import { useSalesTax } from "./sales-tax";
import { TaxRateField } from "./tax-parts";
import {
  fieldLabel,
  mapAccountErrors,
  saleDefaults,
  saleFormSchema,
  salePayload,
  type SaleForm,
} from "./schemas";
import "./sale.css";
import "./sale-pos.css";

export type SaleSaveAction = "receipt" | "new";

export type SaleSavedEvent = {
  result: SaleResult;
  customer: {
    name: string;
    phone: string;
    gstin?: string;
    tax_id?: string;
  };
  action: SaleSaveAction;
  wasWalkIn: boolean;
};

export type SplitTenderRow = {
  method: PaymentMethod;
  amount_minor: number | null;
  payment_reference: string;
};

type HeldCart = {
  id: string;
  heldAt: string;
  clientName: string;
  totalMinor: number;
  itemCount: number;
  form: SaleForm;
};

function readHeldCarts(key: string): HeldCart[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as HeldCart[]) : [];
  } catch {
    return [];
  }
}

function writeHeldCarts(key: string, carts: HeldCart[]) {
  try {
    localStorage.setItem(key, JSON.stringify(carts));
  } catch {
    /* ignore storage quota errors */
  }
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
  const [, m, d] = iso.split("-");
  const [y] = iso.split("-");
  return `${d}/${m}/${y}`;
}

function readStoredPref(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStoredPref(key: string, value: string | undefined) {
  if (!value?.trim()) return;
  try {
    localStorage.setItem(key, value.trim());
  } catch {
    // ignore storage failures
  }
}

/** Customer box with editable preselection and the Walk-in toggle shortcut. */
function CustomerPicker({
  control,
  titleId,
  walkIn,
  preselected,
  currency,
  clientsHref,
  onValueChange,
  onWalkIn,
  walkInPending,
  isWalkIn,
}: {
  control: Control<SaleForm>;
  titleId: string;
  walkIn: { id: number; name: string } | null;
  preselected: { value: string; label: string } | null;
  currency: string;
  clientsHref: string;
  onValueChange: (
    id: number | null,
    name: string,
    creditDays: number | null,
    phone?: string,
  ) => void;
  onWalkIn: () => void;
  walkInPending: boolean;
  isWalkIn: boolean;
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
              preselected={preselected}
              value={field.value ? field.value : null}
              onChoose={(choice) => {
                field.onChange(choice?.value ?? "");
                onValueChange(
                  choice ? Number(choice.value) : null,
                  choice?.name ?? "",
                  choice?.row?.credit_days ?? null,
                  choice?.row?.phone ?? "",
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
        variant={isWalkIn ? "primary" : "secondary"}
        aria-pressed={isWalkIn}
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
 * Checkout panel: pinned Total Payable + one-line subtotal/GST summary on top, scrollable payment controls
 * (equal-width mode grid with Cash/UPI/Credit, Paid now, discount/GST, conditional due date & credit notice),
 * and pinned Save & Receipt / Save & New footer.
 */
function CheckoutPanel({
  control,
  setValue,
  currency,
  tax,
  isWalkIn,
  dueDateSlot,
  creditNoticeSlot,
  splitTenders,
  onSplitTendersChange,
  pending,
  submitDisabled,
  onSaveReceipt,
  onSaveNew,
}: {
  control: Control<SaleForm>;
  setValue: UseFormSetValue<SaleForm>;
  currency: string;
  tax: TaxContext | null;
  isWalkIn: boolean;
  dueDateSlot: ReactNode;
  creditNoticeSlot?: ReactNode;
  splitTenders: SplitTenderRow[] | null;
  onSplitTendersChange: (next: SplitTenderRow[] | null) => void;
  pending: boolean;
  submitDisabled: boolean;
  onSaveReceipt: () => void;
  onSaveNew: () => void;
}) {
  const [
    mode,
    lines,
    amount,
    paidNow,
    rate,
    method,
    paymentMode,
    billDiscount,
    billDiscIsPercent,
    isInterstateWatched,
  ] = useWatch({
    control,
    name: [
      "mode",
      "lines",
      "amount_minor",
      "paid_now_minor",
      "tax_rate_milli",
      "method",
      "payment_mode",
      "bill_discount_value",
      "bill_discount_is_percent",
      "is_interstate",
    ],
  });
  const [showDiscount, setShowDiscount] = useState(
    billDiscount !== null && billDiscount !== undefined && billDiscount > 0,
  );
  const discountInputId = useId();
  const [autoPayFull, setAutoPayFull] = useState(false);
  const [cashTenderedMinor, setCashTenderedMinor] = useState<number | null>(
    null,
  );
  const cashTenderInputId = useId();
  const { organization } = useWorkspace();
  const jurisdiction = orgTaxJurisdiction(organization);
  const isUae = jurisdiction === "uae";
  const isGst = !isUae && tax?.label?.trim().toUpperCase() === "GST";
  const isIndianGst =
    isGst && (jurisdiction === "india" || currency === "INR");
  const isInterstate = Boolean(isInterstateWatched);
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
  const balanceDue = total !== null ? Math.max(0, total - paid) : 0;
  const placeholder = decimalMoney(0, exponentForCurrency(currency));
  const prefix = currencyPrefix(currency);
  const paymentConfig = useMemo(
    () => parsePaymentConfig(organization?.meta_json),
    [organization?.meta_json],
  );
  const availableMethods = useMemo(
    () =>
      isUae ? methodOptions.filter((opt) => opt.value !== "upi") : methodOptions,
    [isUae],
  );
  const fallbackInstantMode: "cash" | "upi" | "card" | "bank" = paymentConfig.cash
    ? "cash"
    : !isUae && paymentConfig.upi
      ? "upi"
      : paymentConfig.card
        ? "card"
        : paymentConfig.bank
          ? "bank"
          : "cash";
  const defaultMode: NonNullable<SaleForm["payment_mode"]> = paymentConfig.credit
    ? "credit"
    : fallbackInstantMode;
  const selectedMode = paymentMode ?? defaultMode;
  const isCreditMode = selectedMode === "credit";
  const modeCount = [
    paymentConfig.cash,
    !isUae && paymentConfig.upi,
    paymentConfig.card,
    paymentConfig.bank,
    paymentConfig.credit,
  ].filter(Boolean).length;
  const modeCols = modeCount <= 1 ? 1 : modeCount === 2 || modeCount === 4 ? 2 : 3;
  const prevWalkIn = useRef(isWalkIn);
  const prevTotal = useRef(total);

  // Sync Walk-in full payment automatically when switching to walk-in or when total changes under autoPayFull.
  useEffect(() => {
    const justSwitchedToWalkIn = isWalkIn && !prevWalkIn.current;
    const justLeftWalkIn = !isWalkIn && prevWalkIn.current;
    prevWalkIn.current = isWalkIn;
    const totalChanged = total !== prevTotal.current;
    prevTotal.current = total;

    if (justLeftWalkIn) {
      setAutoPayFull(false);
      if (paymentConfig.credit) {
        setValue("payment_mode", "credit", { shouldDirty: false });
        setValue("paid_now_minor", null, {
          shouldDirty: false,
          shouldValidate: true,
        });
      }
      return;
    }

    if (justSwitchedToWalkIn) {
      setAutoPayFull(true);
      const nextMethod =
        method && method !== "credit" ? method : fallbackInstantMode;
      setValue("payment_mode", nextMethod as SaleForm["payment_mode"], {
        shouldDirty: false,
      });
      setValue("method", nextMethod, {
        shouldDirty: false,
        shouldValidate: true,
      });
      if (total !== null && total > 0) {
        setValue("paid_now_minor", total, {
          shouldDirty: true,
          shouldValidate: true,
        });
      }
      return;
    }

    if ((isWalkIn || (autoPayFull && !isCreditMode)) && totalChanged && total !== null) {
      setValue("paid_now_minor", total > 0 ? total : null, {
        shouldDirty: total > 0,
        shouldValidate: true,
      });
    }
  }, [
    isWalkIn,
    autoPayFull,
    isCreditMode,
    total,
    method,
    fallbackInstantMode,
    paymentConfig.credit,
    setValue,
  ]);

  const needsDueDate =
    !isWalkIn && (isCreditMode || (total !== null && total > 0 && paid < total));

  function pickInstantMode(targetMethod: "cash" | "upi" | "card" | "bank") {
    setAutoPayFull(true);
    setValue("payment_mode", targetMethod, { shouldDirty: true });
    setValue("method", targetMethod, { shouldDirty: true, shouldValidate: true });
    if (total !== null && total > 0) {
      setValue("paid_now_minor", total, {
        shouldDirty: true,
        shouldValidate: true,
      });
    }
  }

  return (
    <>
      <div className="pos-total-card" aria-label="Sale summary" aria-live="polite">
        {totals === null ? (
          <p role="status" className="entry-summary-note">
            Check the amounts
          </p>
        ) : (
          <>
            <div className="pos-total-row">
              <span className="pos-total-label">Total Payable</span>
              <span className="pos-total-amount" data-testid="pos-total-payable">
                <MoneyText currency={currency} minor={totals.total_minor} />
              </span>
            </div>
            <p className="pos-total-sub">
              {tax ? (
                <>
                  Subtotal <MoneyText currency={currency} minor={totals.subtotal_minor} />
                  {" · "}
                  {isIndianGst
                    ? isInterstate
                      ? "IGST "
                      : "CGST+SGST "
                    : `${tax.label} `}
                  <MoneyText currency={currency} minor={totals.tax_minor} />
                  {totals.discount_minor > 0 && (
                    <>
                      {" · "}Disc -<MoneyText currency={currency} minor={totals.discount_minor} />
                    </>
                  )}
                </>
              ) : totals.discount_minor > 0 ? (
                <>
                  Gross <MoneyText currency={currency} minor={totals.gross_minor} />
                  {" · "}Discount{billDiscount && isPercent ? ` (${billDiscount}%)` : ""} -
                  <MoneyText currency={currency} minor={totals.discount_minor} />
                </>
              ) : (
                <>
                  {mode === "total"
                    ? "Single total entry"
                    : `${(lines ?? []).filter((l) => l.description.trim() !== "").length} ${(lines ?? []).filter((l) => l.description.trim() !== "").length === 1 ? "item" : "items"}`}
                </>
              )}
            </p>
            {(balanceDue > 0 || (total !== null && total > 0 && paid > 0)) && (
              <div
                className={balanceDue > 0 ? "pos-balance-banner" : "pos-total-row"}
                data-owing={balanceDue > 0 ? "" : undefined}
              >
                <span>{balanceDue > 0 ? "Balance due" : "Paid"}</span>
                <span>
                  <MoneyText
                    currency={currency}
                    minor={balanceDue > 0 ? balanceDue : paid}
                  />
                </span>
              </div>
            )}
          </>
        )}
      </div>

      <div className="pos-side-scroll">
        <div className="pos-payment-panel">
          <div
            className="pos-mode-bar"
            data-cols={modeCols}
            role="group"
            aria-label="Payment mode"
          >
            {paymentConfig.cash && (
              <Button
                type="button"
                size="xs"
                aria-pressed={selectedMode === "cash"}
                variant={selectedMode === "cash" ? "primary" : "secondary"}
                onClick={() => pickInstantMode("cash")}
              >
                <Banknote size={14} aria-hidden="true" />
                Cash
              </Button>
            )}
            {!isUae && paymentConfig.upi && (
              <Button
                type="button"
                size="xs"
                aria-pressed={selectedMode === "upi"}
                variant={selectedMode === "upi" ? "primary" : "secondary"}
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
                aria-pressed={selectedMode === "card"}
                variant={selectedMode === "card" ? "primary" : "secondary"}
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
                aria-pressed={selectedMode === "bank"}
                variant={selectedMode === "bank" ? "primary" : "secondary"}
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
                aria-pressed={!isWalkIn && selectedMode === "credit"}
                title={
                  isWalkIn
                    ? "Credit is not available for walk-in customers"
                    : undefined
                }
                variant={!isWalkIn && selectedMode === "credit" ? "primary" : "secondary"}
                onClick={() => {
                  setAutoPayFull(false);
                  setValue("payment_mode", "credit", { shouldDirty: true });
                  setValue("paid_now_minor", null, {
                    shouldDirty: true,
                    shouldValidate: true,
                  });
                }}
              >
                <FileClock size={14} aria-hidden="true" />
                Credit
              </Button>
            )}
          </div>

        <div className="pos-paid-grid">
          <RHFMoneyInput
            control={control}
            name="paid_now_minor"
            label="Paid now"
            currency={currency}
            currencyPosition="prefix"
            currencyLabel={prefix}
            placeholder={placeholder}
            hint={
              isWalkIn
                ? "Walk-in sales require full payment."
                : "Leave empty for credit, or edit for partial payment."
            }
            onValueChange={(nextVal) => {
              setAutoPayFull(false);
              if ((nextVal ?? 0) > 0) {
                const activeMethod =
                  method && (method === "cash" || method === "upi" || method === "card" || method === "bank")
                    ? method
                    : fallbackInstantMode;
                if (!method) setValue("method", activeMethod);
                if (selectedMode === "credit") {
                  setValue("payment_mode", activeMethod, { shouldDirty: true });
                }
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
                  const target =
                    selectedMode === "credit" ? fallbackInstantMode : selectedMode;
                  setValue("payment_mode", target, { shouldDirty: true });
                  setValue("method", target, { shouldDirty: true });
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
              label="Payment method"
              options={availableMethods}
              onValueChange={(nextMethod) => {
                if (
                  nextMethod === "cash" ||
                  nextMethod === "upi" ||
                  nextMethod === "card" ||
                  nextMethod === "bank"
                ) {
                  setValue("payment_mode", nextMethod, { shouldDirty: true });
                }
              }}
            />
          )}
        </div>

        {paid > 0 && !splitTenders && method !== "cash" && (
          <RHFField
            control={control}
            name="payment_reference"
            label={isUae ? "Reference #" : "UTR / Reference #"}
            inputProps={{
              placeholder: isUae
                ? "e.g. Auth / Transfer / Cheque #"
                : "e.g. UTR / Auth / Cheque #",
            }}
          />
        )}

        <div className="pos-split-bar">
          <Button
            type="button"
            variant={splitTenders ? "secondary" : "ghost"}
            size="xs"
            aria-pressed={Boolean(splitTenders)}
            onClick={() => {
              if (splitTenders) {
                onSplitTendersChange(null);
                return;
              }
              const firstMethod: PaymentMethod =
                method === "cash" ||
                method === "upi" ||
                method === "card" ||
                method === "bank"
                  ? method
                  : fallbackInstantMode;
              const secondMethod: PaymentMethod =
                firstMethod === "cash"
                  ? isUae
                    ? "card"
                    : "upi"
                  : "cash";
              const initialFirst = paid > 0 ? paid : (total ?? 0);
              onSplitTendersChange([
                {
                  method: firstMethod,
                  amount_minor: initialFirst > 0 ? initialFirst : null,
                  payment_reference: "",
                },
                {
                  method: secondMethod,
                  amount_minor: null,
                  payment_reference: "",
                },
              ]);
              if (initialFirst > 0) {
                setValue("payment_mode", firstMethod, { shouldDirty: true });
                setValue("method", firstMethod, { shouldDirty: true });
                setValue("paid_now_minor", initialFirst, {
                  shouldDirty: true,
                  shouldValidate: true,
                });
              }
            }}
          >
            <Split size={13} aria-hidden="true" />
            {splitTenders ? "Single payment" : "Split payment"}
          </Button>
        </div>

        {splitTenders && (
          <div className="pos-split-list" role="group" aria-label="Split tenders">
            {splitTenders.map((row, idx) => (
              <div key={idx} className="pos-split-row">
                <div className="pos-split-row-top">
                  <Select
                    aria-label={`Tender ${idx + 1} method`}
                    value={row.method}
                    onChange={(e) => {
                      const nextMethod = e.target.value as PaymentMethod;
                      const next = splitTenders.map((item, i) =>
                        i === idx ? { ...item, method: nextMethod } : item,
                      );
                      onSplitTendersChange(next);
                    }}
                  >
                    {availableMethods.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </Select>
                  <MoneyInput
                    aria-label={`Tender ${idx + 1} amount`}
                    currency={currency}
                    currencyPosition="prefix"
                    currencyLabel={prefix}
                    placeholder={placeholder}
                    value={row.amount_minor}
                    onChange={(val) => {
                      const next = splitTenders.map((item, i) =>
                        i === idx ? { ...item, amount_minor: val } : item,
                      );
                      onSplitTendersChange(next);
                      const sum = next.reduce(
                        (acc, t) => acc + (t.amount_minor ?? 0),
                        0,
                      );
                      const firstActive =
                        next.find((t) => (t.amount_minor ?? 0) > 0)?.method ??
                        next[0]?.method ??
                        fallbackInstantMode;
                      if (
                        firstActive === "cash" ||
                        firstActive === "upi" ||
                        firstActive === "card" ||
                        firstActive === "bank"
                      ) {
                        setValue("payment_mode", firstActive, {
                          shouldDirty: true,
                        });
                        setValue("method", firstActive, { shouldDirty: true });
                      }
                      setValue("paid_now_minor", sum > 0 ? sum : null, {
                        shouldDirty: true,
                        shouldValidate: true,
                      });
                    }}
                  />
                  {splitTenders.length > 2 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      aria-label={`Remove tender ${idx + 1}`}
                      onClick={() => {
                        const next = splitTenders.filter((_, i) => i !== idx);
                        onSplitTendersChange(next);
                        const sum = next.reduce(
                          (acc, t) => acc + (t.amount_minor ?? 0),
                          0,
                        );
                        setValue("paid_now_minor", sum > 0 ? sum : null, {
                          shouldDirty: true,
                          shouldValidate: true,
                        });
                      }}
                    >
                      <Trash2 size={13} aria-hidden="true" />
                    </Button>
                  )}
                </div>
                {row.method !== "cash" && (
                  <Input
                    aria-label={`Tender ${idx + 1} reference`}
                    placeholder="Ref / UTR # (optional)"
                    value={row.payment_reference}
                    onChange={(e) => {
                      const val = e.target.value;
                      onSplitTendersChange(
                        splitTenders.map((item, i) =>
                          i === idx ? { ...item, payment_reference: val } : item,
                        ),
                      );
                    }}
                  />
                )}
              </div>
            ))}
            <div className="pos-split-footer">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() =>
                  onSplitTendersChange([
                    ...splitTenders,
                    {
                      method: fallbackInstantMode,
                      amount_minor:
                        total !== null && total > paid ? total - paid : null,
                      payment_reference: "",
                    },
                  ])
                }
              >
                <Plus size={13} aria-hidden="true" />
                Add tender
              </Button>
            </div>
          </div>
        )}

        {(() => {
          const cashDue = splitTenders
            ? splitTenders
                .filter((t) => t.method === "cash")
                .reduce((acc, t) => acc + (t.amount_minor ?? 0), 0)
            : paid > 0 && method === "cash"
              ? paid
              : 0;
          if (cashDue <= 0) return null;
          const tendered = cashTenderedMinor ?? 0;
          const changeDue = tendered > cashDue ? tendered - cashDue : 0;
          const cashShort = tendered > 0 && tendered < cashDue ? cashDue - tendered : 0;
          return (
            <div className="pos-cash-tender-box">
              <div className="form-field">
                <div className="field-label-row flex items-center justify-between">
                  <label htmlFor={cashTenderInputId} className="field-label">
                    Cash tendered
                  </label>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() => setCashTenderedMinor(cashDue)}
                  >
                    Exact
                  </Button>
                </div>
                <MoneyInput
                  id={cashTenderInputId}
                  currency={currency}
                  currencyPosition="prefix"
                  currencyLabel={prefix}
                  placeholder={placeholder}
                  value={cashTenderedMinor}
                  onChange={setCashTenderedMinor}
                />
              </div>
              {tendered > 0 && (
                <div className="pos-change-row" aria-live="polite">
                  <span className="pos-change-label">
                    {cashShort > 0 ? "Cash short" : "Change due"}
                  </span>
                  <span
                    className={
                      cashShort > 0
                        ? "pos-change-value is-short"
                        : "pos-change-value"
                    }
                  >
                    <MoneyText
                      minor={cashShort > 0 ? cashShort : changeDue}
                      currency={currency}
                    />
                  </span>
                </div>
              )}
            </div>
          );
        })()}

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
                aria-pressed={isInterstate}
                onClick={() =>
                  setValue("is_interstate", !isInterstate, { shouldDirty: true })
                }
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
                  aria-pressed={isInterstate}
                  onClick={() =>
                    setValue("is_interstate", !isInterstate, { shouldDirty: true })
                  }
                >
                  GST: {isInterstate ? "Inter-State (IGST)" : "Intra-State (CGST+SGST)"}
                </Button>
              </div>
            )}
          </div>
        )}

        {needsDueDate && dueDateSlot}
        {creditNoticeSlot}
        </div>
      </div>

      <div className="pos-checkout-actions">
        <Button
          type="button"
          className="pos-action-primary"
          pending={pending}
          disabled={submitDisabled}
          onClick={onSaveReceipt}
        >
          <span>Save &amp; Receipt</span>
          <span className="pos-action-hint">Ctrl/Cmd+Enter</span>
        </Button>
        <Button
          type="button"
          variant="secondary"
          disabled={pending || submitDisabled}
          onClick={onSaveNew}
        >
          Save &amp; New
        </Button>
      </div>
    </>
  );
}

/**
 * Dedicated full-screen Retail POS editor: compact top strip (Back, Customer, Walk-in, Date/Counter/Bill popovers),
 * flexible line table + Note on the left, and pinned 340px checkout rail on the right.
 */
export function SalePosEditor({
  initialClientId = null,
  initialClientLabel,
  initialWalkIn = false,
  receiptOpen = false,
  focusTick = 0,
  onBack,
  onClearClientParam,
  onDirtyChange,
  onSaved,
}: {
  initialClientId?: number | null;
  initialClientLabel?: string;
  initialWalkIn?: boolean;
  receiptOpen?: boolean;
  focusTick?: number;
  onBack: () => void;
  onClearClientParam?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onSaved: (event: SaleSavedEvent) => void;
}) {
  const { store, session } = useAuth();
  const { context, organization, role } = useWorkspace();
  const currency = organization.currency;
  const toast = useOptionalToast();
  const creditPolicy = creditPolicyOf(organization);
  const [credit, setCredit] = useState<CreditState>(NO_CREDIT_BLOCK);
  const onCreditChange = useCallback((next: CreditState) => setCredit(next), []);
  const tax = useSalesTax();
  const [walkIn, setWalkIn] = useState<{ id: number; name: string } | null>(
    null,
  );
  const dueTouched = useRef(false);
  const [dueChosen, setDueChosen] = useState(false);
  const [pickedName, setPickedName] = useState(initialClientLabel ?? "");
  const [pickedPhone, setPickedPhone] = useState("");
  const [resetSeq, setResetSeq] = useState(0);
  const [pickedCreditDays, setPickedCreditDays] = useState<number | null>(null);
  const [dateOpen, setDateOpen] = useState(false);
  const [staffOpen, setStaffOpen] = useState(false);
  const [billOpen, setBillOpen] = useState(false);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const customerTitleId = useId();
  const noteTitleId = useId();
  const write = useWriteKey();
  const saveActionRef = useRef<SaleSaveAction>("receipt");
  const submittingRef = useRef(false);

  const staffConfig = useMemo(
    () => parseRetailStaffConfig(organization.meta_json),
    [organization.meta_json],
  );

  const storedOutletKey = `rook:active_outlet:${organization.id}`;
  const storedSalespersonKey = `rook:active_salesperson:${organization.id}`;
  const storedVehicleKey = `rook:active_vehicle:${organization.id}`;
  const heldCartsKey = `rook:pos_held:${organization.id}:${session?.user?.id ?? "anon"}`;

  const [splitTenders, setSplitTenders] = useState<SplitTenderRow[] | null>(
    null,
  );
  const [heldCarts, setHeldCarts] = useState<HeldCart[]>(() =>
    readHeldCarts(heldCartsKey),
  );
  const [heldOpen, setHeldOpen] = useState(false);
  const [shiftOpen, setShiftOpen] = useState(false);

  const initialOutlet = useMemo(
    () => resolveActiveOutlet(staffConfig, readStoredPref(storedOutletKey)),
    [staffConfig, storedOutletKey],
  );
  const initialSalesperson = useMemo(
    () =>
      resolveActiveSalesperson(
        staffConfig,
        readStoredPref(storedSalespersonKey),
      ),
    [staffConfig, storedSalespersonKey],
  );
  const initialVehicle = useMemo(
    () => resolveActiveVehicle(staffConfig, readStoredPref(storedVehicleKey)),
    [staffConfig, storedVehicleKey],
  );

  const startDate = useMemo(() => today(organization), [organization]);
  const defaultDueDate = useMemo(
    () =>
      addDays(
        startDate,
        creditDaysFor(undefined, organization.default_due_days),
      ),
    [startDate, organization.default_due_days],
  );
  const resolver = useMemo(
    () => zodResolver(saleFormSchema(true, tax)),
    [tax],
  );

  const initialPaymentConfig = useMemo(
    () => parsePaymentConfig(organization?.meta_json),
    [organization?.meta_json],
  );
  const initialIsUae = orgTaxJurisdiction(organization) === "uae";
  const initialInstantMethod: "cash" | "upi" | "card" | "bank" =
    initialPaymentConfig.cash
      ? "cash"
      : !initialIsUae && initialPaymentConfig.upi
        ? "upi"
        : initialPaymentConfig.card
          ? "card"
          : initialPaymentConfig.bank
            ? "bank"
            : "cash";
  const initialDefaultMode: NonNullable<SaleForm["payment_mode"]> =
    initialPaymentConfig.credit ? "credit" : initialInstantMethod;

  const form = useForm<SaleForm>({
    resolver,
    defaultValues: {
      ...saleDefaults(startDate, defaultDueDate),
      outlet: initialOutlet,
      salesperson: initialSalesperson,
      vehicle: initialVehicle,
      client_id: initialClientId ? String(initialClientId) : "",
      payment_mode: initialDefaultMode,
      method: initialInstantMethod,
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
    writeStoredPref(storedOutletKey, currentOutlet);
  }, [currentOutlet, storedOutletKey]);

  useEffect(() => {
    writeStoredPref(storedSalespersonKey, currentSalesperson);
  }, [currentSalesperson, storedSalespersonKey]);

  useEffect(() => {
    writeStoredPref(storedVehicleKey, currentVehicle);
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

  const selectedId = Number(pickedClient) || null;
  const customer = useClient(
    selectedId,
    !(walkIn !== null && selectedId === walkIn.id) && canReadBackOffice(role),
  );
  const isWalkIn =
    (walkIn !== null && selectedId === walkIn.id) ||
    isWalkInMeta(customer.data?.meta_json);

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

  const focusFirstRow = useCallback(() => {
    queueMicrotask(() => {
      const codeInput = shellRef.current?.querySelector<HTMLElement>(
        'input[aria-label="Item 1 code"]',
      );
      if (codeInput) {
        codeInput.focus();
        return;
      }
      const itemInput = shellRef.current?.querySelector<HTMLElement>(
        'input[aria-label="Item 1 description"]',
      );
      itemInput?.focus();
    });
  }, []);

  const [postResetFocusTick, setPostResetFocusTick] = useState(0);
  // Auto-focus row 1 Code/Item on mount, after Save & New reset, and when requested (e.g. receipt close).
  useEffect(() => {
    focusFirstRow();
  }, [focusFirstRow, focusTick, postResetFocusTick]);

  // One-time Walk-in initialization when arriving via `?mode=walkin`.
  const walkInActionRef = useRef(walkInAction);
  useEffect(() => {
    walkInActionRef.current = walkInAction;
  });
  const walkInInitialized = useRef(false);
  useEffect(() => {
    if (!initialWalkIn || walkInInitialized.current) return;
    walkInInitialized.current = true;
    let active = true;
    void walkInActionRef.current.run(
      async () => {
        const found = await accountsApi.walkIn(store.api, context);
        if (!active || !store.isCurrent(context)) return;
        setWalkIn({ id: found.client_id, name: found.name });
        setPickedName(found.name);
        setPickedPhone("");
        form.setValue("is_walk_in", true, { shouldDirty: false });
        form.setValue("client_id", String(found.client_id), {
          shouldDirty: false,
          shouldValidate: true,
        });
        focusFirstRow();
      },
      [],
      "",
    );
    return () => {
      active = false;
      walkInInitialized.current = false;
    };
  }, [initialWalkIn, store, context, form, focusFirstRow]);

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
    setPickedName(found.name);
    setPickedPhone("");
    dueTouched.current = false;
    setDueChosen(false);
    form.setValue("is_walk_in", true);
    form.setValue("client_id", String(found.client_id), {
      shouldValidate: true,
    });
    focusFirstRow();
  }

  const hasLineItem = useMemo(() => {
    if (mode === "total") return (watchedAmount ?? 0) > 0;
    const lines = watchedLines ?? [];
    return (
      lines.length > 1 ||
      lines.some(
        (l) =>
          l.description.trim() !== "" ||
          (l.sku ?? "").trim() !== "" ||
          l.item_id !== null ||
          l.unit_price_minor !== null,
      )
    );
  }, [mode, watchedLines, watchedAmount]);

  const dirty = form.formState.isDirty || hasLineItem;
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const submitDisabled =
    (credit.blocked && !credit.override) || credit.checking;

  const resetAfterSave = useCallback(
    (savedForm: SaleForm) => {
      writeStoredPref(storedOutletKey, savedForm.outlet);
      writeStoredPref(storedSalespersonKey, savedForm.salesperson);
      writeStoredPref(storedVehicleKey, savedForm.vehicle);

      write.renew();
      dueTouched.current = false;
      setDueChosen(false);
      setCredit(NO_CREDIT_BLOCK);
      setPickedCreditDays(null);

      const keepWalkIn = initialWalkIn && walkIn !== null;
      if (keepWalkIn && walkIn) {
        setPickedName(walkIn.name);
      } else {
        setPickedName("");
      }
      setPickedPhone("");

      const fresh = saleDefaults(startDate, defaultDueDate);
      form.reset({
        ...fresh,
        outlet: savedForm.outlet ?? initialOutlet,
        salesperson: savedForm.salesperson ?? initialSalesperson,
        vehicle: savedForm.vehicle ?? initialVehicle,
        client_id: keepWalkIn && walkIn ? String(walkIn.id) : "",
        is_walk_in: keepWalkIn,
        payment_mode: keepWalkIn
          ? initialInstantMethod
          : initialDefaultMode,
        method: initialInstantMethod,
      });
      setResetSeq((n) => n + 1);
      setSplitTenders(null);
      onClearClientParam?.();
    },
    [
      storedOutletKey,
      storedSalespersonKey,
      storedVehicleKey,
      write,
      initialWalkIn,
      walkIn,
      startDate,
      defaultDueDate,
      form,
      initialOutlet,
      initialSalesperson,
      initialVehicle,
      initialDefaultMode,
      initialInstantMethod,
      onClearClientParam,
    ],
  );

  const effectivePickedName =
    pickedName ||
    (initialClientId !== null && selectedId === initialClientId
      ? (initialClientLabel ?? "")
      : "");

  const submitSale = useCallback(
    (actionKind: SaleSaveAction) => {
      if (action.pending || submittingRef.current || submitDisabled) return;
      saveActionRef.current = actionKind;
      void form.handleSubmit(async (v) => {
        if (submittingRef.current) return;
        submittingRef.current = true;
        try {
          const target = Number(v.client_id);
          const chosenAction = saveActionRef.current;
          const wasWalkIn = isWalkIn;
          const customerMeta =
            customer.data?.meta_json &&
            typeof customer.data.meta_json === "object"
              ? (customer.data.meta_json as Record<string, unknown>)
              : null;
          const resolvedName =
            (customer.data ? customerName(customer.data) : "") ||
            effectivePickedName ||
            (wasWalkIn ? "Walk-in customer" : `Customer ${target}`);
          const resolvedPhone = customer.data?.phone || pickedPhone || "";
          const resolvedGstin =
            typeof customerMeta?.gstin === "string"
              ? customerMeta.gstin
              : typeof customerMeta?.tax_id === "string"
                ? customerMeta.tax_id
                : undefined;

          await write.once(async () => {
            let result: SaleResult | undefined;
            const ok = await action.run(
              async () => {
                const body = salePayload(v, { tax });
                if (!dueChosen || isWalkIn) delete body.due_date;
                if (credit.blocked && credit.override)
                  body.override_credit_limit = true;
                if (splitTenders) {
                  const activeTenders = splitTenders
                    .filter((t) => (t.amount_minor ?? 0) > 0)
                    .map((t) => ({
                      method: t.method,
                      amount_minor: t.amount_minor as number,
                      ...(t.payment_reference.trim()
                        ? { payment_reference: t.payment_reference.trim() }
                        : {}),
                    }));
                  if (activeTenders.length > 0) {
                    body.tenders = activeTenders;
                    body.paid_now_minor = activeTenders.reduce(
                      (acc, t) => acc + t.amount_minor,
                      0,
                    );
                    body.method = activeTenders[0]!.method;
                  }
                }
                result = await accountsApi.recordSale(
                  store.api,
                  context,
                  target,
                  body,
                  { idempotencyKey: write.key() },
                );
              },
              accountResources,
              "",
            );
            if (!ok || !result) return;
            resetAfterSave(v);
            if (result.credit_warning) {
              toast?.notify({
                tone: "warning",
                title: "Customer is over their credit limit",
              });
            }
            onSaved({
              result,
              customer: {
                name: resolvedName,
                phone: resolvedPhone,
                gstin: resolvedGstin,
              },
              action: chosenAction,
              wasWalkIn,
            });
            if (chosenAction === "new") {
              setPostResetFocusTick((n) => n + 1);
            }
          });
        } finally {
          submittingRef.current = false;
        }
      })();
    },
    [
      action,
      submitDisabled,
      form,
      isWalkIn,
      customer.data,
      effectivePickedName,
      pickedPhone,
      write,
      tax,
      dueChosen,
      credit,
      splitTenders,
      store.api,
      context,
      resetAfterSave,
      toast,
      onSaved,
    ],
  );

  const submitFormRef = useRef<((actionKind: SaleSaveAction) => void) | null>(
    null,
  );
  useEffect(() => {
    submitFormRef.current = submitSale;
  }, [submitSale]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (
        (event.ctrlKey || event.metaKey) &&
        event.key === "Enter" &&
        !event.isComposing
      ) {
        if (
          receiptOpen ||
          document.querySelector('[data-popover-open="true"]') ||
          document.querySelector('[data-combobox-open="true"]') ||
          document.querySelector(".combobox-popup") ||
          document.querySelector('[role="dialog"]')
        ) {
          return;
        }
        const el = shellRef.current;
        if (!el) return;
        const active = document.activeElement;
        if (active && active !== document.body && !el.contains(active)) {
          return;
        }
        if (!action.pending && !submitDisabled && !submittingRef.current) {
          event.preventDefault();
          event.stopPropagation();
          // Check secondary chord (Ctrl/Cmd+Shift+Enter) first.
          submitFormRef.current?.(event.shiftKey ? "new" : "receipt");
        }
      }
    }
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [action.pending, submitDisabled, receiptOpen]);

  const amountPlaceholder = decimalMoney(0, exponentForCurrency(currency));
  const clientsHref = `/org/${context.orgId}/clients`;
  const cashierLocked = !canBackdate(role);

  const preselectedOption = useMemo(() => {
    if (!initialClientId) return null;
    const label =
      (customer.data && customer.data.id === initialClientId
        ? customerName(customer.data)
        : "") ||
      initialClientLabel ||
      `Customer ${initialClientId}`;
    return { value: String(initialClientId), label };
  }, [initialClientId, initialClientLabel, customer.data]);

  const dueDateControl = (
    <div className="pos-due-box">
      <RHFField
        control={form.control}
        name="due_date"
        label="Due date"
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
        customerName={effectivePickedName}
        policy={creditPolicy}
        canOverride={canManage(role)}
        onChange={onCreditChange}
      />
    ) : undefined;

  return (
    <form
      className="pos-form"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        submitFormRef.current?.(saveActionRef.current);
      }}
    >
      <div ref={shellRef} className="pos-shell">
        <h1 className="sr-only">New sale</h1>
        {form.formState.submitCount > 0 && (
          <FormErrorSummary
            errors={form.formState.errors}
            getLabel={fieldLabel}
          />
        )}
        {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
        {walkInAction.error && (
          <InlineAlert tone="error">{walkInAction.error}</InlineAlert>
        )}

        <div className="pos-top-bar">
          <div className="pos-top-left">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="pos-back-btn"
              onClick={onBack}
            >
              <ArrowLeft aria-hidden="true" />
              Back
            </Button>

            <div className="pos-customer-row">
              <div className="pos-customer-inline">
                <span id={customerTitleId} className="pos-customer-label">
                  Customer
                </span>
                <CustomerPicker
                  control={form.control}
                  titleId={customerTitleId}
                  walkIn={walkIn}
                  preselected={preselectedOption}
                  currency={currency}
                  clientsHref={clientsHref}
                  isWalkIn={isWalkIn}
                  onValueChange={(id, name, creditDays, phone) => {
                    setPickedName(name);
                    setPickedPhone(phone ?? "");
                    setPickedCreditDays(creditDays);
                    form.setValue(
                      "is_walk_in",
                      walkIn !== null && id === walkIn.id,
                    );
                    if (id !== null) focusFirstRow();
                  }}
                  onWalkIn={() => void chooseWalkIn()}
                  walkInPending={walkInAction.pending}
                />
              </div>
            </div>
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
                  aria-label={`Edit sale date: ${formatChipDate(entryDate)}`}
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
                label="Sale date"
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
                  aria-label={`Edit counter and salesperson: ${currentOutlet || "Default counter"} ${currentSalesperson || "Staff"}${currentVehicle ? ` ${currentVehicle}` : ""}`}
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
                    Configure Outlets &amp; Staff ↗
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
                  aria-label={`Edit bill number: ${referenceNo?.trim() ? `Bill #${referenceNo.trim()}` : "Bill: Auto"}`}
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
                label="Bill number"
                hint="Leave empty to number it automatically."
                inputProps={{ placeholder: "Automatic" }}
              />
            </Popover>

            <span className="pos-meta-dot" aria-hidden="true">
              •
            </span>

            <Button
              type="button"
              variant="secondary"
              size="xs"
              className="pos-meta-pill"
              disabled={!hasLineItem && selectedId === null}
              onClick={() => {
                const values = form.getValues();
                const totalsNow = entryTotals(
                  {
                    mode: values.mode ?? "lines",
                    lines: values.lines ?? [],
                    amount_minor: values.amount_minor ?? null,
                    tax_rate_milli: values.tax_rate_milli ?? null,
                    bill_discount_value: values.bill_discount_value ?? null,
                    bill_discount_is_percent:
                      values.bill_discount_is_percent !== false,
                  },
                  tax,
                );
                const itemCount =
                  values.mode === "total"
                    ? 1
                    : (values.lines ?? []).filter(
                        (l) =>
                          l.description.trim() !== "" ||
                          l.item_id !== null ||
                          l.unit_price_minor !== null,
                      ).length;
                const nextHeld: HeldCart = {
                  id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                  heldAt: new Date().toISOString(),
                  clientName:
                    effectivePickedName ||
                    (values.is_walk_in ? "Walk-in customer" : "Draft cart"),
                  totalMinor: totalsNow?.total_minor ?? 0,
                  itemCount,
                  form: values,
                };
                const updated = [nextHeld, ...heldCarts].slice(0, 12);
                setHeldCarts(updated);
                writeHeldCarts(heldCartsKey, updated);
                resetAfterSave(values);
                toast?.notify({
                  tone: "info",
                  title: "Cart parked",
                  description: `${nextHeld.clientName} (${itemCount} item${itemCount === 1 ? "" : "s"})`,
                });
              }}
            >
              <PauseCircle size={13} aria-hidden="true" />
              <span>Hold</span>
            </Button>

            <Button
              type="button"
              variant="secondary"
              size="xs"
              className="pos-meta-pill"
              onClick={() => setShiftOpen(true)}
            >
              <Lock size={13} aria-hidden="true" />
              <span>Shift</span>
            </Button>

            {heldCarts.length > 0 && (
              <Popover
                open={heldOpen}
                onOpenChange={setHeldOpen}
                label="Parked carts"
                trigger={
                  <Button
                    type="button"
                    variant="secondary"
                    size="xs"
                    className="pos-meta-pill"
                    aria-expanded={heldOpen}
                    aria-label="Open parked carts"
                    onClick={() => {
                      setHeldOpen((prev) => !prev);
                      setDateOpen(false);
                      setStaffOpen(false);
                      setBillOpen(false);
                    }}
                  >
                    <PlayCircle size={13} aria-hidden="true" />
                    <span>Parked</span>
                    <Badge tone="neutral">{heldCarts.length}</Badge>
                  </Button>
                }
              >
                <div className="pos-held-list">
                  {heldCarts.map((cart) => (
                    <div key={cart.id} className="pos-held-row">
                      <div className="pos-held-info">
                        <div className="pos-held-name">{cart.clientName}</div>
                        <div className="pos-held-meta">
                          <DateText value={cart.heldAt} kind="timestamp" /> ·{" "}
                          {cart.itemCount} item
                          {cart.itemCount === 1 ? "" : "s"} ·{" "}
                          <MoneyText
                            minor={cart.totalMinor}
                            currency={currency}
                          />
                        </div>
                      </div>
                      <div className="pos-held-actions">
                        <Button
                          type="button"
                          variant="primary"
                          size="xs"
                          onClick={() => {
                            form.reset(cart.form);
                            setPickedName(cart.clientName);
                            setSplitTenders(null);
                            setResetSeq((n) => n + 1);
                            const remaining = heldCarts.filter(
                              (c) => c.id !== cart.id,
                            );
                            setHeldCarts(remaining);
                            writeHeldCarts(heldCartsKey, remaining);
                            setHeldOpen(false);
                          }}
                        >
                          Resume
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          aria-label={`Discard parked cart ${cart.clientName}`}
                          onClick={() => {
                            const remaining = heldCarts.filter(
                              (c) => c.id !== cart.id,
                            );
                            setHeldCarts(remaining);
                            writeHeldCarts(heldCartsKey, remaining);
                            if (remaining.length === 0) setHeldOpen(false);
                          }}
                        >
                          <Trash2 size={13} aria-hidden="true" />
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              </Popover>
            )}
          </div>
        </div>

        <div className="pos-grid">
          <section className="pos-main-col" aria-label="Items">
            <div className="entry-section-head">
              <h2 className="entry-section-title">Items</h2>
              <ModeToggle
                label="Enter sale as"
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
                        ? "Sale total (incl. tax)"
                        : "Sale total"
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
                  variant="pos"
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
              <h2 id={noteTitleId} className="sr-only">
                Note
              </h2>
              <NoteField
                control={form.control}
                name="note"
                labelId={noteTitleId}
                placeholder="Note: Anything to remember about this sale (optional)"
              />
            </div>
          </section>

          <section className="pos-side-col" aria-label="Payment and totals">
            <CheckoutPanel
              key={resetSeq}
              control={form.control}
              setValue={form.setValue}
              currency={currency}
              tax={tax}
              isWalkIn={isWalkIn}
              dueDateSlot={dueDateControl}
              creditNoticeSlot={creditNoticeControl}
              splitTenders={splitTenders}
              onSplitTendersChange={setSplitTenders}
              pending={action.pending}
              submitDisabled={submitDisabled}
              onSaveReceipt={() => submitSale("receipt")}
              onSaveNew={() => submitSale("new")}
            />
          </section>
        </div>
      </div>
      <PosShiftDialog
        open={shiftOpen}
        onOpenChange={setShiftOpen}
        outlet={currentOutlet}
      />
    </form>
  );
}
