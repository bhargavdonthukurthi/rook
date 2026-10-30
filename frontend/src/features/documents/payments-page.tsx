import { Link, useSearchParams } from "react-router-dom";
import { Banknote } from "lucide-react";
import {
  Button,
  ButtonGroup,
  ListHeader,
  buttonVariants,
  type FilterChip,
} from "../../design-system";
import { ListPage } from "../../layouts";
import { useWorkspace } from "../../app/workspace-context";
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
  const { context, modules, role } = useWorkspace();
  // With Customer accounts on, money received from customers is listed here too (a payment recorded there is not an
  // invoice payment). With it off the page is exactly the invoice payments page.
  const withAccounts = modules.includes("customer_accounts");
  const requestedSource = search.get(SOURCE_PARAM);
  const source: ReceivedSource = !withAccounts
    ? "invoices"
    : (receivedSources.find((s) => s === requestedSource) ?? "all");
  const requested = search.get(METHOD_PARAM);
  const method =
    requested &&
    (withAccounts && source !== "invoices" ? receivedMethods : paymentMethods).includes(requested)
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
    if (next === "all") params.delete(SOURCE_PARAM);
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
  const mergedSource = withAccounts && source !== "invoices" ? source : null;
  return (
    <ListPage
      title="Payments"
      description={
        withAccounts
          ? "Money received from invoices and customer accounts, newest first."
          : "View incoming transaction logs, payment methods, and reconcile customer balances."
      }
      metrics={mergedSource ? undefined : <PaymentSummary />}
      filters={
        <ListHeader
          icon={<Banknote />}
          objectLabel="Payments"
          title="All payments"
          chips={chips}
          onClearChips={() => changeMethod(ALL_METHODS)}
          primaryAction={
            withAccounts && role !== "viewer" ? (
              <Link
                to={`/org/${context.orgId}/customer_accounts`}
                className={buttonVariants({ variant: "primary" })}
              >
                Record payment
              </Link>
            ) : undefined
          }
          actions={
            withAccounts ? (
              <ButtonGroup label="Payment source">
                {receivedSources.map((key) => (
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
            ) : undefined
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
    </ListPage>
  );
}
