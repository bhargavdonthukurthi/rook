import { useSearchParams } from "react-router-dom";
import { Banknote } from "lucide-react";
import { ListHeader, type FilterChip } from "../../design-system";
import { ListPage } from "../../layouts";
import { paymentMethods } from "./model";
import { ALL_METHODS, PaymentSummary, PaymentsTable } from "./payments-table";

const METHOD_PARAM = "method";

export default function PaymentsPage() {
  const [search, setSearch] = useSearchParams();
  const requested = search.get(METHOD_PARAM);
  const method =
    requested && paymentMethods.includes(requested) ? requested : ALL_METHODS;
  function changeMethod(next: string) {
    const params = new URLSearchParams(search);
    if (next === ALL_METHODS) params.delete(METHOD_PARAM);
    else params.set(METHOD_PARAM, next);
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
  return (
    <ListPage
      title="Payments"
      description="View incoming transaction logs, payment methods, and reconcile customer balances."
      metrics={<PaymentSummary />}
      filters={
        <ListHeader
          icon={<Banknote />}
          objectLabel="Payments"
          title="All payments"
          chips={chips}
          onClearChips={() => changeMethod(ALL_METHODS)}
        />
      }
    >
      <PaymentsTable method={method} onMethodChange={changeMethod} />
    </ListPage>
  );
}
