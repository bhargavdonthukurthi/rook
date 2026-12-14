import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Controller, useForm, useWatch, type Control } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Banknote, Landmark, Plus, ReceiptText, Trash2, Undo2 } from "lucide-react";
import {
  Button,
  ConfirmDialog,
  DateField,
  DateText,
  ErrorState,
  FilterField,
  IconButton,
  InlineAlert,
  MoneyInput,
  MoneyText,
  RHFTextarea,
  SummaryStrip,
  SummaryTile,
} from "../../design-system";
import { safeMessage } from "../../api/errors";
import { useAuth } from "../../auth/provider";
import { useResourceAction } from "../../api/resource-hooks";
import { settingsApi } from "../../api/settings";
import { operatingExpensesApi, useOperatingExpenses } from "../../api/expenses";
import { organizationPayload } from "../settings/public";
import {
  deleteDailyExpense,
  expenseCategoryLabel,
  expensesForDate,
  normalizeExpenseCategory,
  parseDailyExpenses,
  totalExpensesMinor,
} from "../../domain/daily-expenses";
import { LogExpenseDialog } from "./log-expense-dialog";
import {
  closeMethods,
  useCloseDay,
  useDailyClose,
  type CloseMethod,
  type DailyClose,
  type DayMethod,
} from "../../api/reports";
import { useWorkspace } from "../../app/workspace-context";
import { can } from "../../auth/permissions";
import { dateOnly, today as shopToday } from "../../domain/dates";
import { formatMoney } from "../../domain/money";
import { formatNumber } from "../../domain/number-format";
import { CloseHistory } from "./close-history";
import {
  DATE_PARAM,
  TILL_LABEL,
  closeFormSchema,
  closeMethodLabel,
  countedPayload,
  dayText,
  emptyCloseForm,
  methodRows,
  varianceOf,
  type CloseForm,
} from "./model";
import { ReopenDialog } from "./reopen-dialog";
import "./reports.css";

/** How long the counted amounts must stop changing before the summary is announced to a screen reader. */
const ANNOUNCE_DELAY_MS = 800;

const plural = (count: number, one: string, many: string) =>
  `${formatNumber(count)} ${count === 1 ? one : many}`;

/** A valid `YYYY-MM-DD` from the URL, or "" (today). */
function readDate(raw: string | null): string {
  try {
    return raw ? dateOnly(raw) : "";
  } catch {
    return "";
  }
}

function Variance({ minor, currency }: { minor: number; currency: string }) {
  const variance = varianceOf(minor, currency);
  return (
    <span className="close-variance" data-kind={variance.kind}>
      {variance.text}
    </span>
  );
}

/** What this method took and gave back, in one small line under its name. */
function methodFacts(row: DayMethod, currency: string): string {
  const parts: string[] = [];
  if (row.from_sales_minor > 0)
    parts.push(`${formatMoney(row.from_sales_minor, currency)} from sales`);
  if (row.from_payments_minor > 0)
    parts.push(`${formatMoney(row.from_payments_minor, currency)} from payments received`);
  if (row.refunded_minor > 0)
    parts.push(`${formatMoney(row.refunded_minor, currency)} paid back`);
  return parts.length > 0 ? parts.join(", ") : "Nothing today";
}

/** Live difference under a method's counted amount: empty until something is entered. */
function LiveVariance({
  control,
  method,
  expected,
  currency,
}: {
  control: Control<CloseForm>;
  method: CloseMethod;
  expected: number;
  currency: string;
}) {
  const counted = useWatch({ control, name: method });
  // Not a live region: the form announces one debounced summary instead of one line per key press.
  return (
    <div>
      {counted === null || counted === undefined ? (
        <span className="text-secondary">Not counted</span>
      ) : (
        <Variance minor={counted - expected} currency={currency} />
      )}
    </div>
  );
}

/** The money of the day, method by method: expected, and (for a closed day or while counting) counted and the difference. */
function CloseGrid({
  data,
  currency,
  control,
  pettyCashOutMinor = 0,
}: {
  data: DailyClose;
  currency: string;
  /** Present while the day is being counted. */
  control?: Control<CloseForm>;
  pettyCashOutMinor?: number;
}) {
  const record = data.close?.status === "closed" ? data.close : null;
  return (
    <div className="close-grid" role="group" aria-label="Money by payment method">
      <div className="close-row close-head" aria-hidden="true">
        <span>Payment method</span>
        <span>Expected</span>
        <span>{control || record ? "Counted" : ""}</span>
        <span>{control || record ? "Difference" : ""}</span>
      </div>
      {methodRows(data.methods).map((row) => {
        const method = row.method as CloseMethod;
        const rawExpected = record?.expected[method] ?? row.expected_minor;
        const isCash = method === "cash";
        const expected = isCash
          ? Math.max(0, rawExpected - pettyCashOutMinor)
          : rawExpected;
        const name = closeMethodLabel(method);
        return (
          <div className="close-row" key={method}>
            <span className="close-method">
              {name}
              <small>
                {methodFacts(row, currency)}
                {isCash && pettyCashOutMinor > 0
                  ? `, less ${formatMoney(pettyCashOutMinor, currency)} petty cash out`
                  : ""}
              </small>
            </span>
            <span>
              <span className="close-cell-label">Expected</span>
              <MoneyText minor={expected} currency={currency} />
            </span>
            {control ? (
              <>
                <span>
                  <span className="close-cell-label">Counted</span>
                  <Controller
                    control={control}
                    name={method}
                    render={({ field }) => (
                      <MoneyInput
                        name={field.name}
                        ref={field.ref}
                        onBlur={field.onBlur}
                        aria-label={`Counted ${name}`}
                        currency={currency}
                        value={field.value}
                        onChange={field.onChange}
                      />
                    )}
                  />
                </span>
                <LiveVariance control={control} method={method} expected={expected} currency={currency} />
              </>
            ) : record ? (
              <>
                <span>
                  <span className="close-cell-label">Counted</span>
                  {record.counted[method] === undefined ? (
                    <span className="text-secondary">Not counted</span>
                  ) : (
                    <MoneyText minor={record.counted[method]} currency={currency} />
                  )}
                </span>
                {record.variance[method] === undefined ? (
                  <span />
                ) : (
                  <Variance minor={record.variance[method]} currency={currency} />
                )}
              </>
            ) : (
              <>
                <span />
                <span />
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** The counting form of an open day: counted amount per method, a note, and Close day (with a confirmation about the lock). */
function CountForm({
  data,
  currency,
  pettyCashOutMinor = 0,
}: {
  data: DailyClose;
  currency: string;
  pettyCashOutMinor?: number;
}) {
  const closeDay = useCloseDay();
  const [confirming, setConfirming] = useState(false);
  const form = useForm<CloseForm>({
    resolver: zodResolver(closeFormSchema),
    defaultValues: emptyCloseForm,
  });
  const watched = useWatch({ control: form.control });
  const rawExpectedCash = methodRows(data.methods)[0]!.expected_minor;
  const expectedCash = Math.max(0, rawExpectedCash - pettyCashOutMinor);
  const countedCash = watched.cash ?? null;
  const countedAny = closeMethods.filter((m) => watched[m] !== null && watched[m] !== undefined);
  const lock =
    "Closing locks this day: nobody can record or void a sale, payment or return dated this day until an owner or admin reopens it.";
  const heard =
    countedCash !== null
      ? `Cash counted ${formatMoney(countedCash, currency)} against ${formatMoney(expectedCash, currency)} expected.`
      : countedAny.length > 0
        ? `You counted ${plural(countedAny.length, "payment method", "payment methods")}.`
        : "";
  const [announced, setAnnounced] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setAnnounced(heard), ANNOUNCE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [heard]);
  const summary =
    countedCash !== null
      ? ` Money in the till should be ${formatMoney(expectedCash, currency)} and you counted ${formatMoney(countedCash, currency)}.`
      : countedAny.length > 0
        ? ` You counted ${plural(countedAny.length, "payment method", "payment methods")}.`
        : "";
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void form.trigger().then((ok) => {
          if (ok) setConfirming(true);
        });
      }}
    >
      <CloseGrid
        data={data}
        currency={currency}
        control={form.control}
        pettyCashOutMinor={pettyCashOutMinor}
      />
      <p role="status" className="sr-only">
        {announced}
      </p>
      {form.formState.errors.cash?.message && (
        <p role="alert" className="field-error">
          {form.formState.errors.cash.message}
        </p>
      )}
      <RHFTextarea
        control={form.control}
        name="note"
        label="Note"
        hint="Optional. For example why the drawer is short."
      />
      <div className="close-actions">
        <Button type="submit">Close day</Button>
      </div>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        destructive={false}
        title={`Close ${dayText(data.date)}?`}
        description={`${lock}${summary}`}
        confirmLabel="Close day"
        onConfirm={async () => {
          const values = form.getValues();
          await closeDay({
            date: data.date,
            counted: countedPayload(values),
            note: values.note.trim() || undefined,
          });
        }}
      />
    </form>
  );
}

/**
 * Day close. At the end of the day an owner or admin counts what is in the till (and what came in by UPI, card and bank
 * transfer), sees the difference from what the books expect and closes the day: that locks every sale, payment and return
 * dated that day until it is reopened. Everyone who reads reports sees the day's figures and its history; a cashier sees
 * only today's totals.
 */
export function DayClosePanel() {
  const { store } = useAuth();
  const { context, organization, role } = useWorkspace();
  const action = useResourceAction();
  const cashier = role === "cashier";
  const manager = can(role, "closeDay");
  const currency = organization.currency;
  const [params, setParams] = useSearchParams();
  const today = shopToday(organization);
  const picked = cashier ? "" : readDate(params.get(DATE_PARAM));
  const query = useDailyClose(picked || undefined);
  const data = query.data;
  const [reopening, setReopening] = useState(false);
  const [loggingExpense, setLoggingExpense] = useState(false);
  const [removingExpense, setRemovingExpense] = useState<{
    id: string;
    sqlId?: number;
    note: string;
  } | null>(null);
  const failed = query.isError ? safeMessage(query.error) : undefined;
  const reportCurrency = data?.currency || currency;

  const sqlExpensesQuery = useOperatingExpenses(
    { source: "day_close", date: data?.date },
    Boolean(data?.date),
  );
  const sqlExpenses = sqlExpensesQuery.data ?? [];
  const migratedLegacyIds = new Set(
    sqlExpenses
      .map((e) => e.meta_json?.legacy_id)
      .filter((v): v is string => typeof v === "string" && v.length > 0),
  );
  const legacyDayExpenses = data
    ? expensesForDate(parseDailyExpenses(organization.meta_json), data.date).filter(
        (e) => !migratedLegacyIds.has(e.id),
      )
    : [];
  const dayExpenses = [
    ...sqlExpenses.map((e) => ({
      id: `sql-${e.id}`,
      sqlId: e.id,
      date: e.expense_date,
      category: normalizeExpenseCategory(e.category),
      amount_minor: e.amount_minor,
      vehicle: e.vehicle || undefined,
      staff: e.staff || undefined,
      note: e.note,
      created_at: e.created_at || "",
    })),
    ...legacyDayExpenses.map((e) => ({
      ...e,
      sqlId: undefined as number | undefined,
    })),
  ];
  const totalDayExpenses = totalExpensesMinor(dayExpenses);
  const unbookedPettyCashMinor = Math.max(
    0,
    totalDayExpenses - (data?.cash_expenses_minor ?? 0),
  );

  async function handleDeleteExpense(expense: {
    id: string;
    sqlId?: number;
  }) {
    if (expense.sqlId !== undefined) {
      await action.run(
        () => operatingExpensesApi.remove(store.api, context, expense.sqlId!),
        ["operating-expenses", "daily-close"],
        "Expense removed.",
      );
      return;
    }
    const nextMeta = deleteDailyExpense(organization.meta_json, expense.id);
    await action.run(
      () =>
        settingsApi.saveOrganization(
          store.api,
          context,
          organizationPayload(organization, { meta_json: nextMeta }),
        ),
      ["organization"],
      "Expense removed.",
    );
  }

  function pick(value: string) {
    const updated = new URLSearchParams(params);
    if (!value || value === today) updated.delete(DATE_PARAM);
    else updated.set(DATE_PARAM, value);
    setParams(updated, { replace: true });
  }

  const picker = !cashier && (
    <div className="reports-filters">
      <FilterField label="Day">
        <DateField value={picked || today} max={today} onValueChange={pick} />
      </FilterField>
    </div>
  );
  if (failed && !data)
    return (
      <>
        {picker}
        <ErrorState
          title="The day's figures are unavailable"
          description={failed}
          onRetry={() => void query.refetch()}
        />
      </>
    );

  const pending = query.isPending || query.isPlaceholderData;
  const record = data?.close ?? null;
  const locked = data?.locked ?? false;
  // Nothing can be counted or closed against figures that belong to another day.
  const canCount =
    manager && data !== undefined && !pending && !locked && !data.is_future;
  const noteForReaders =
    data && !cashier && !manager && !locked && !data.is_future
      ? "Only an owner or admin can close the day."
      : "";
  return (
    <>
      {picker}
      {data?.is_future && (
        <InlineAlert tone="info">This day has not happened yet.</InlineAlert>
      )}
      {data && locked && record && (
        <InlineAlert
          tone="success"
          title="This day is closed"
          action={
            manager ? (
              <Button variant="secondary" size="sm" onClick={() => setReopening(true)}>
                Reopen day
              </Button>
            ) : undefined
          }
        >
          <div className="close-banner-lines">
            <span>
              Closed by {record.closed_by_name || "someone"}
              {record.closed_at ? (
                <>
                  {" on "}
                  <DateText value={record.closed_at} kind="timestamp" />
                </>
              ) : null}
              . Sales, payments and returns dated this day are locked.
            </span>
            {Object.keys(record.counted).length > 0 && (
              <span>
                Counted against what the books expected:{" "}
                <Variance minor={record.variance_total_minor} currency={reportCurrency} />.
              </span>
            )}
            {record.note && <span>{`Note: ${record.note}`}</span>}
          </div>
        </InlineAlert>
      )}
      {data && record?.status === "reopened" && (
        <InlineAlert tone="warning" title="This day was reopened">
          {`Reopened by ${record.reopened_by_name || "someone"}${record.reopen_reason ? `: ${record.reopen_reason}` : ""}. Close it again when you are done.`}
        </InlineAlert>
      )}
      <div className="reports-strip" data-tiles="4" aria-busy={pending || undefined}>
        <SummaryStrip label={cashier ? "Today's totals" : "Totals for the day"}>
          <SummaryTile
            label="Sales"
            icon={ReceiptText}
            tone="info"
            pending={pending}
            value={<MoneyText minor={data?.sales.total_minor ?? 0} currency={reportCurrency} />}
            scope={
              data
                ? `${plural(data.sales.count, "sale", "sales")} · ${formatMoney(data.sales.credit_sales_minor, reportCurrency)} of them with nothing paid at the time`
                : ""
            }
          />
          <SummaryTile
            label="Money in"
            icon={Landmark}
            tone="success"
            pending={pending}
            value={<MoneyText minor={data?.totals.received_minor ?? 0} currency={reportCurrency} />}
            scope="Taken at sale and payments received"
          />
          <SummaryTile
            label="Money out"
            icon={Undo2}
            tone="neutral"
            pending={pending}
            value={<MoneyText minor={data?.totals.refunded_minor ?? 0} currency={reportCurrency} />}
            scope="Refunds paid back"
          />
          <SummaryTile
            label={TILL_LABEL}
            icon={Banknote}
            tone="warning"
            pending={pending}
            value={<MoneyText minor={data?.expected_cash_minor ?? 0} currency={reportCurrency} />}
            scope={
              totalDayExpenses > 0
                ? "Cash taken, less cash paid back & petty cash out"
                : "Cash taken, less cash paid back"
            }
          />
        </SummaryStrip>
      </div>
      {data && data.unclassified_count > 0 && (
        <p className="reports-note">
          {`${plural(data.unclassified_count, "payment", "payments")} with an older or missing payment method ${data.unclassified_count === 1 ? "is" : "are"} not counted in the till figures (${formatMoney(data.totals.unclassified_minor, reportCurrency)} net).`}
        </p>
      )}
      {data && (
        <div className="daily-expenses-panel">
          <div className="daily-expenses-head">
            <div>
              <h3 className="daily-expenses-title">
                <Banknote className="h-4 w-4" />
                Daily Shop Expenses / Petty Cash Out
              </h3>
              <p className="daily-expenses-sub">
                Cash paid from the drawer for vehicle fuel, loading labor, tea or maintenance.
              </p>
            </div>
            <div className="daily-expense-details">
              {totalDayExpenses > 0 && (
                <span className="font-semibold text-sm">
                  Total Out: <MoneyText minor={totalDayExpenses} currency={reportCurrency} />
                </span>
              )}
              {manager && !locked && (
                <Button size="sm" variant="secondary" onClick={() => setLoggingExpense(true)}>
                  <Plus aria-hidden="true" />
                  Log Cash Out
                </Button>
              )}
            </div>
          </div>

          {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}

          {dayExpenses.length === 0 ? (
            <p className="daily-expenses-empty">
              No cash expenses logged for this day. All expected cash remains in the till.
            </p>
          ) : (
            <div className="daily-expenses-list">
              {dayExpenses.map((exp) => (
                <div key={exp.id} className="daily-expense-row">
                  <div className="daily-expense-meta">
                    <span className="daily-expense-badge">
                      {expenseCategoryLabel(exp.category)}
                    </span>
                    <span>{exp.note}</span>
                    {exp.vehicle && (
                      <span className="text-secondary text-xs">({exp.vehicle})</span>
                    )}
                    {exp.staff && (
                      <span className="text-secondary text-xs">· {exp.staff}</span>
                    )}
                  </div>
                  <div className="daily-expense-details">
                    <span className="font-medium">
                      <MoneyText minor={exp.amount_minor} currency={reportCurrency} />
                    </span>
                    {manager && !locked && (
                      <IconButton
                        label={`Remove ${exp.note}`}
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          setRemovingExpense({
                            id: exp.id,
                            sqlId: exp.sqlId,
                            note: exp.note,
                          })
                        }
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </IconButton>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      {data && (
        <ul className="close-facts">
          <li>{`Returns: ${plural(data.returns.count, "return", "returns")}, ${formatMoney(data.returns.total_minor, reportCurrency)}`}</li>
          <li>{`Cancelled: ${plural(data.voided.count, "entry", "entries")}, ${formatMoney(data.voided.total_minor, reportCurrency)}`}</li>
        </ul>
      )}
      {data &&
        (canCount ? (
          // A new form for each day and each state of its record, so nothing typed for one day leaks into another.
          <CountForm
            key={`${data.date}:${data.close?.id ?? 0}:${data.close?.status ?? "open"}`}
            data={data}
            currency={reportCurrency}
            pettyCashOutMinor={unbookedPettyCashMinor}
          />
        ) : (
          <CloseGrid
            data={data}
            currency={reportCurrency}
            pettyCashOutMinor={unbookedPettyCashMinor}
          />
        ))}
      {noteForReaders && <p className="reports-note">{noteForReaders}</p>}
      {!cashier && <CloseHistory />}
      {reopening && data && (
        <ReopenDialog
          date={data.date}
          dateText={dayText(data.date)}
          close={() => setReopening(false)}
        />
      )}
      {loggingExpense && data && (
        <LogExpenseDialog
          date={data.date}
          currency={reportCurrency}
          open
          onClose={() => setLoggingExpense(false)}
        />
      )}
      {removingExpense && (
        <ConfirmDialog
          open
          title="Remove daily expense?"
          description={`This removes "${removingExpense.note}" from the daily close petty-cash log.`}
          confirmLabel="Confirm removal"
          onOpenChange={(open) => {
            if (!open) setRemovingExpense(null);
          }}
          onConfirm={async () => {
            await handleDeleteExpense(removingExpense);
            setRemovingExpense(null);
          }}
        />
      )}
    </>
  );
}
