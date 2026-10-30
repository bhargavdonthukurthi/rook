import { useState } from "react";
import { Select } from "../../design-system";
import {
  useAssignCustomerPriceList,
  usePriceList,
  usePriceLists,
} from "../../api/price-lists";
import { useWorkspace } from "../../app/workspace-context";
import { canEditRecords } from "../../auth/permissions";

/** Lists offered at once (the server's page maximum; a shop has a handful). */
const LIST_LIMIT = 200;
const STANDARD = "";

/**
 * Chooses a customer's default price list. For another screen to mount, for example in the customer statement header or
 * the customers list:
 *
 *   <PriceListSelect clientId={number} value={number | null} disabled?={boolean} />
 *
 * - `clientId` is the customer; `value` is their current list id (`null` = Standard, base prices). Read it from
 *   `usePriceListAssignments({ client_id })` in `api/price-lists`.
 * - Choosing an option saves it at once (`PUT /customer-accounts/{id}/price-list`) and shows the outcome in a toast; the
 *   shown value follows the saved choice even if the parent does not refresh `value`.
 * - Renders nothing unless the organization has the price book. Viewers (and `disabled`) see the list name as text.
 * - Archived lists cannot be chosen. A customer still on an archived list sees it named "(archived)" until changed.
 */
export function PriceListSelect({
  clientId,
  value,
  disabled = false,
  label = "Price list",
}: {
  clientId: number;
  value: number | null;
  disabled?: boolean;
  /** Accessible name of the control. */
  label?: string;
}) {
  const { role, modules } = useWorkspace();
  const enabled = modules.includes("price_book");
  const assign = useAssignCustomerPriceList();
  const lists = usePriceLists({ limit: LIST_LIMIT }, enabled);
  const [selected, setSelected] = useState(value);
  // Follow the parent when it learns a different value (another tab, a refetch).
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    setSelected(value);
  }
  const active = lists.data?.data ?? [];
  const missing =
    selected !== null &&
    lists.isSuccess &&
    !active.some((list) => list.id === selected);
  // A list that is no longer active still needs a name, so ask for it by id.
  const current = usePriceList(selected ?? 0, enabled && missing);
  if (!enabled) return null;

  const name =
    selected === null
      ? "Standard (base prices)"
      : (active.find((list) => list.id === selected)?.name ??
        (current.data
          ? `${current.data.name}${current.data.archived_at ? " (archived)" : ""}`
          : "Price list"));
  // Assigning a price list is a record edit: a cashier and a viewer only see which list the customer uses.
  const readOnly = disabled || !canEditRecords(role);
  if (readOnly) return <span>{name}</span>;

  async function choose(next: string) {
    const id = next === STANDARD ? null : Number(next);
    const previous = selected;
    setSelected(id);
    const saved = await assign.run(clientId, id);
    if (!saved) setSelected(previous);
  }

  return (
    <div className="price-list-select">
      <Select
        aria-label={label}
        value={selected === null ? STANDARD : String(selected)}
        disabled={assign.pending || lists.isPending}
        onChange={(event) => void choose(event.target.value)}
      >
        <option value={STANDARD}>Standard (base prices)</option>
        {active.map((list) => (
          <option key={list.id} value={list.id}>
            {list.name}
          </option>
        ))}
        {missing && current.data && (
          <option value={current.data.id} disabled>
            {name}
          </option>
        )}
      </Select>
    </div>
  );
}
