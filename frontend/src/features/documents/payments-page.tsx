import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Banknote, Split } from "lucide-react";
import { AllocatePaymentDialog } from "./allocate-payment-dialog";
import {
  Button,
  ButtonGroup,
  EmptyState,
  ListHeader,
  buttonVariants,
  type FilterChip,
} from "../../design-system";
import { ListPage } from "../../layouts";
import { ModuleReportLink, ModuleReportPage } from "../../layouts/module-report";
import { useWorkspaceCapabilities } from "../../app/capabilities";
import { useWorkspace } from "../../app/workspace-context";
import { ExportButton } from "../exports/public";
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

export default function PaymentsPage() {
  const [search, setSearch] = useSearchParams();
  const [allocateOpen, setAllocateOpen] = useState(false);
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
  function changeMethod(next: string) {
    const params = new URLSearchParams(search);
    if (next === ALL_METHODS) params.delete(METHOD_PARAM);
    else params.set(METHOD_PARAM, next);
    setSearch(params, { replace: true });
  }
  function changeSource(next: ReceivedSource) {
    const params = new URLSearchParams(search);
    if (next === defaultSource) params.delete(SOURCE_PARAM);
    else params.set(SOURCE_PARAM, next);
    setSearch(params, { replace: true });
  }
  const chips: FilterChip[] =
    method === ALL_METHODS
      ? []
      : [
          {
            id: METHOD_PARAM,
            label: `Method: ${method}`,
            onRemove: () => changeMethod(ALL_METHODS),
          },
        ];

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
          onClearChips={() => changeMethod(ALL_METHODS)}
          primaryAction={
            role !== "viewer" && (hasInvoicePayments || hasAccounts) ? (
              <div className="flex flex-wrap gap-2">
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
            <div className="flex flex-wrap items-center gap-2">
              <ModuleReportLink />
              {!mergedSource && hasInvoicePayments && (
                <ExportButton
                  spec={{
                    route: "payments/export",
                    name: "invoice-payments",
                  }}
                />
              )}
              {availableSources.length > 1 && (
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
              )}
            </div>
          }
        />
      }
    >
      {mergedSource ? (
        <ReceivedPayments
          source={mergedSource}
          method={method}
          onMethodChange={changeMethod}
        />
      ) : (
        <PaymentsTable method={method} onMethodChange={changeMethod} />
      )}
      {hasInvoicePayments && (
        <AllocatePaymentDialog open={allocateOpen} onOpenChange={setAllocateOpen} />
      )}
    </ListPage>
  );
}
