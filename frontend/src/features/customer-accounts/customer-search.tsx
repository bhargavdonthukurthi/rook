import { forwardRef, useMemo, useState, type ComponentProps } from "react";
import { Link } from "react-router-dom";
import {
  buttonVariants,
  Combobox,
  type ComboboxOption,
} from "../../design-system";
import { useCustomerSearch, type AccountRow } from "../../api/accounts";
import { useWorkspace } from "../../app/workspace-context";
import { canEditRecords } from "../../auth/permissions";
import { formatMoney } from "../../domain/money";
import { useDebounced } from "./use-debounced";

/** How long typing in the customer box must pause before the server is asked. */
const CUSTOMER_SEARCH_DELAY_MS = 250;

export type CustomerChoice = {
  /** `String(client_id)`, the value of the combobox. */
  value: string;
  name: string;
  /** The row the server returned, when the customer came from a search (not for the walk-in option). */
  row?: AccountRow;
};

type ComboProps = Omit<
  ComponentProps<typeof Combobox>,
  | "options"
  | "value"
  | "onValueChange"
  | "filterOptions"
  | "onQueryChange"
  | "loading"
  | "footerText"
  | "emptyText"
  | "emptyAction"
>;

/** "Owes Rs 170", "Credit Rs 20" or "No balance": the muted second line of a customer option. */
export function balanceHint(balanceMinor: number, currency: string): string {
  if (balanceMinor > 0) return `Owes ${formatMoney(balanceMinor, currency)}`;
  if (balanceMinor < 0) return `Credit ${formatMoney(-balanceMinor, currency)}`;
  return "No balance";
}

/**
 * Searchable customer box. The server searches by name or phone as the user types (a page of 50, ordered by what they
 * owe) and returns each balance, so the box never loads every customer. Each option shows the name and, muted underneath,
 * the phone and the balance. A hint appears when more customers match than are listed, and with no customers at all the
 * list says so and offers a link to add one. The chosen customer stays in the list when a later search leaves them out.
 */
export const CustomerCombobox = forwardRef<
  HTMLInputElement,
  ComboProps & {
    value: string | null;
    onChoose: (choice: CustomerChoice | null) => void;
    currency: string;
    /** Where "Add a customer" goes (the Clients page). */
    clientsHref: string;
    /** An extra first option, such as the walk-in customer. */
    extra?: ComboboxOption | null;
    /** Optional preselected option when the chosen customer came from URL params and is not in the first search page yet. */
    preselected?: ComboboxOption | null;
  }
>(function CustomerCombobox(
  { value, onChoose, currency, clientsHref, extra, preselected, ...combo },
  ref,
) {
  const { role } = useWorkspace();
  const [typed, setTyped] = useState("");
  const search = useDebounced(typed, CUSTOMER_SEARCH_DELAY_MS);
  const query = useCustomerSearch(search);
  const rows = query.data?.data;
  const total = query.data?.total ?? 0;
  const [chosen, setChosen] = useState<ComboboxOption | null>(null);
  const options = useMemo<ComboboxOption[]>(() => {
    const list = (rows ?? []).map((row): ComboboxOption => ({
      value: String(row.client_id),
      label: row.name,
      description: [row.phone, balanceHint(row.balance_minor, currency)]
        .filter(Boolean)
        .join(" · "),
    }));
    if (chosen && !list.some((option) => option.value === chosen.value))
      list.unshift(chosen);
    else if (
      preselected &&
      !list.some((option) => option.value === preselected.value)
    )
      list.unshift(preselected);
    if (extra) list.unshift(extra);
    return list;
  }, [rows, chosen, preselected, extra, currency]);
  const typing = typed.trim() !== search.trim();
  const firstRun =
    query.isSuccess && total === 0 && search.trim() === "" && !typing;
  return (
    <Combobox
      {...combo}
      ref={ref}
      options={options}
      value={value}
      filterOptions={false}
      onQueryChange={setTyped}
      loading={typing || (query.isFetching && !rows)}
      footerText={
        rows && total > rows.length
          ? `Showing the first ${rows.length} of ${total} customers. Keep typing to narrow the list.`
          : undefined
      }
      emptyText={firstRun ? "No customers yet" : "No customers match"}
      emptyAction={
        firstRun && canEditRecords(role) ? (
          <Link
            to={clientsHref}
            className={buttonVariants({ variant: "secondary", size: "sm" })}
          >
            Add a customer
          </Link>
        ) : undefined
      }
      onValueChange={(next) => {
        const option = next
          ? options.find((candidate) => candidate.value === next)
          : undefined;
        setChosen(option && option !== extra ? option : null);
        onChoose(
          next && option
            ? {
                value: next,
                name: option.label,
                row: rows?.find((row) => String(row.client_id) === next),
              }
            : null,
        );
      }}
    />
  );
});
