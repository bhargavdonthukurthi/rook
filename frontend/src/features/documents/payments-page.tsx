import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Banknote, Split } from "lucide-react";
import { AllocatePaymentDialog } from "./allocate-payment-dialog";
import { CustomerCreditsDialog } from "./customer-credits-dialog";
import {
  Button,
  ButtonGroup,
  EmptyState,
  InlineAlert,
  ListHeader,
  buttonVariants,
  type FilterChip,
} from "../../design-system";
import { ListPage } from "../../layouts";
import { ModuleReportPage } from "../../layouts/module-report";
import { useWorkspaceCapabilities } from "../../app/capabilities";
import { useWorkspace } from "../../app/workspace-context";
import { dateOnly } from "../../domain/dates";
import { paymentMethods } from "./model";
import { ALL_METHODS, PaymentSummary, PaymentsTable } from "./payments-table";
import { ReceivedPayments } from "./received-table";
import {
  SOURCE_PARAM,
  receivedMethods,
  receivedSources,
  sourceLabels,
  type ReceivedSource,
} from "./received-model";

const METHOD_PARAM = "method";
const DATE_FROM_PARAM = "date_from";
const DATE_TO_PARAM = "date_to";

function readPaymentDateParam(params: URLSearchParams, name: string) {
  const raw = (params.get(name) ?? "").trim();
  if (!raw) return { raw: "", value: "", invalid: false };
  try {
    const valid = dateOnly(raw);
    const year = Number(valid.slice(0, 4));
    if (year < 1 || year > 9999) return { raw, value: "", invalid: true };
    return { raw, value: valid, invalid: false };
  } catch {
    return { raw, value: "", invalid: true };
  }
}

export default function PaymentsPage() {
  const [search, setSearch] = useSearchParams();
  const [allocateOpen, setAllocateOpen] = useState(false);
  const [creditsOpen, setCreditsOpen] = useState(false);
  const { context, role } = useWorkspace();
  const capabilities = useWorkspaceCapabilities();
  const hasInvoicePayments = capabilities.invoicePayments;
  const hasAccounts = capabilities.counterAccounts;
  const availableSources: ReceivedSource[] =
    hasInvoicePayments && hasAccounts
      ? [...receivedSources]
      : hasInvoicePayments
        ? ["invoices"]
        : hasAccounts
          ? ["accounts"]
          : [];
  const requestedSource = search.get(SOURCE_PARAM);
  const defaultSource: ReceivedSource =
    availableSources.length > 1
      ? "all"
      : (availableSources[0] ?? "invoices");
  const source: ReceivedSource = availableSources.includes(
    requestedSource as ReceivedSource,
  )
    ? (requestedSource as ReceivedSource)
    : defaultSource;

  const requested = search.get(METHOD_PARAM);
  const method =
    requested &&
    (hasAccounts && source !== "invoices" ? receivedMethods : paymentMethods).includes(
      requested,
    )
      ? requested
      : ALL_METHODS;
  const dateFromState = readPaymentDateParam(search, DATE_FROM_PARAM);
  const dateToState = readPaymentDateParam(search, DATE_TO_PARAM);
  const dateFrom = dateFromState.value;
  const dateTo = dateToState.value;
  const reversedDates = dateFrom !== "" && dateTo !== "" && dateFrom > dateTo;
  const invalidDateReasons: string[] = [];
  if (dateFromState.invalid)
    invalidDateReasons.push(`Start date "${dateFromState.raw}" is invalid.`);
  if (dateToState.invalid)
    invalidDateReasons.push(`End date "${dateToState.raw}" is invalid.`);
  if (reversedDates)
    invalidDateReasons.push("End date cannot be before start date.");
  const hasInvalidDates = invalidDateReasons.length > 0;
  function changeMethod(next: string) {
    const params = new URLSearchParams(search);
    if (next === ALL_METHODS) params.delete(METHOD_PARAM);
    else params.set(METHOD_PARAM, next);
    setSearch(params, { replace: true });
  }
  function changeDateRange(next: { dateFrom?: string; dateTo?: string }) {
    const params = new URLSearchParams(search);
    if (next.dateFrom !== undefined) {
      if (next.dateFrom) params.set(DATE_FROM_PARAM, next.dateFrom);
      else params.delete(DATE_FROM_PARAM);
    }
    if (next.dateTo !== undefined) {
      if (next.dateTo) params.set(DATE_TO_PARAM, next.dateTo);
      else params.delete(DATE_TO_PARAM);
    }
    if (params.has("table.page")) params.set("table.page", "0");
    setSearch(params, { replace: true });
  }
  function clearAll() {
    const params = new URLSearchParams(search);
    params.delete(METHOD_PARAM);
    params.delete(DATE_FROM_PARAM);
    params.delete(DATE_TO_PARAM);
    if (params.has("table.page")) params.set("table.page", "0");
    setSearch(params, { replace: true });
  }
  function changeSource(next: ReceivedSource) {
    const params = new URLSearchParams(search);
    if (next === defaultSource) params.delete(SOURCE_PARAM);
    else params.set(SOURCE_PARAM, next);
    setSearch(params, { replace: true });
  }
  const chips: FilterChip[] = [];
  if (method !== ALL_METHODS) {
    chips.push({
      id: METHOD_PARAM,
      label: `Method: ${method}`,
      onRemove: () => changeMethod(ALL_METHODS),
    });
  }
  if (dateFrom) {
    chips.push({
      id: DATE_FROM_PARAM,
      label: `From: ${dateFrom}`,
      onRemove: () => changeDateRange({ dateFrom: "" }),
    });
  } else if (dateFromState.invalid) {
    chips.push({
      id: DATE_FROM_PARAM,
      label: `From: invalid (${dateFromState.raw})`,
      onRemove: () => changeDateRange({ dateFrom: "" }),
    });
  }
  if (dateTo) {
    chips.push({
      id: DATE_TO_PARAM,
      label: `To: ${dateTo}`,
      onRemove: () => changeDateRange({ dateTo: "" }),
    });
  } else if (dateToState.invalid) {
    chips.push({
      id: DATE_TO_PARAM,
      label: `To: invalid (${dateToState.raw})`,
      onRemove: () => changeDateRange({ dateTo: "" }),
    });
  }

  if (availableSources.length === 0) {
    return (
      <ListPage
        operational
        title="Payments"
        description="Money received from service invoices and customer accounts."
      >
        <EmptyState
          title="No payment workflows enabled"
          description="Enable Invoices or Customer accounts under Apps & Features to view incoming payments."
        />
      </ListPage>
    );
  }

  const mergedSource =
    hasAccounts && source !== "invoices"
      ? (source as Exclude<ReceivedSource, "invoices">)
      : null;
  if (search.get("section") === "report")
    return (
      <ModuleReportPage title={mergedSource ? "Payments received report" : "Invoice payments report"}>
        {mergedSource ? (
          <ReceivedPayments source={mergedSource} method={method} onMethodChange={changeMethod} report />
        ) : <PaymentSummary />}
      </ModuleReportPage>
    );
  return (
    <ListPage
      operational
      title="Payments"
      description={
        hasInvoicePayments && hasAccounts
          ? "Money received from invoices and customer accounts, newest first."
          : hasAccounts
            ? "Money received from customer accounts, newest first."
            : "View incoming transaction logs, payment methods, and reconcile customer balances."
      }
      filters={
        <ListHeader
          icon={<Banknote />}
          objectLabel="Payments"
          title="All payments"
          chips={chips}
          onClearChips={clearAll}
          primaryAction={
            role !== "viewer" && (hasInvoicePayments || hasAccounts) ? (
              <div className="flex flex-wrap gap-2">
                {hasInvoicePayments && <Button variant="secondary" onClick={() => setCreditsOpen(true)}>Customer advances</Button>}
                {hasInvoicePayments && !mergedSource && (
                  <Button onClick={() => setAllocateOpen(true)}>
                    <Split aria-hidden="true" />
                    Allocate payment
                  </Button>
                )}
                {hasAccounts && (
                  <Link
                    to={`/org/${context.orgId}/customer_accounts`}
                    className={buttonVariants({
                      variant: hasInvoicePayments && !mergedSource ? "secondary" : "primary",
                    })}
                  >
                    Record payment
                  </Link>
                )}
              </div>
            ) : undefined
          }
          actions={
            availableSources.length > 1 ? (
              <div className="flex flex-wrap items-center gap-2">
                <ButtonGroup label="Payment source">
                  {availableSources.map((key) => (
                    <Button
                      key={key}
                      variant="secondary"
                      aria-pressed={source === key}
                      onClick={() => changeSource(key)}
                    >
                      {sourceLabels[key]}
                    </Button>
                  ))}
                </ButtonGroup>
              </div>
            ) : undefined
          }
        />
      }
    >
      {hasInvalidDates && (
        <div className="mb-3">
          <InlineAlert tone="warning">
            {invalidDateReasons.join(" ")} Remove or fix the date filter to load
            payments.
          </InlineAlert>
        </div>
      )}
      {mergedSource ? (
        <ReceivedPayments
          source={mergedSource}
          method={method}
          onMethodChange={changeMethod}
          dateFrom={dateFromState.raw}
          dateTo={dateToState.raw}
          onDateChange={changeDateRange}
          invalidDates={hasInvalidDates}
        />
      ) : (
        <PaymentsTable
          method={method}
          onMethodChange={changeMethod}
          dateFrom={dateFromState.raw}
          dateTo={dateToState.raw}
          onDateChange={changeDateRange}
          invalidDates={hasInvalidDates}
        />
      )}
      {hasInvoicePayments && (
        <AllocatePaymentDialog open={allocateOpen} onOpenChange={setAllocateOpen} />
      )}
      {creditsOpen && <CustomerCreditsDialog close={() => setCreditsOpen(false)} />}
    </ListPage>
  );
}
