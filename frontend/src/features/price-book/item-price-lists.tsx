import { Link } from "react-router-dom";
import { Badge, MoneyText } from "../../design-system";
import {
  useItemPricesByList,
  usePriceLists,
} from "../../api/price-lists";
import type { Item } from "../../api/items";
import { useWorkspace } from "../../app/workspace-context";

/** Lists shown at most (the server's page maximum; a shop has a handful). */
const LIST_LIMIT = 200;

/**
 * Read-only "Prices by list" for one item: what each active price list charges for it, with a link to change it in that
 * list. Shown on the item dialog in edit mode; renders nothing while there are no active lists.
 */
export function ItemPricesByList({ item }: { item: Item }) {
  const { context, organization } = useWorkspace();
  const lists = usePriceLists({ limit: LIST_LIMIT });
  const active = lists.data?.data ?? [];
  const prices = useItemPricesByList(item.id, active, active.length > 0);
  if (active.length === 0) return null;
  const search = item.sku ?? item.name;
  return (
    <section
      className="detail-panel sm:col-span-2"
      aria-label="Prices by list"
    >
      <h3 className="field-label">Prices by list</h3>
      <ul className="price-customers">
        {active.map((list, index) => {
          const price = prices[index]?.data;
          const href = `/org/${context.orgId}/price_book/price-lists/${list.id}?${new URLSearchParams({ "table.q": search })}`;
          return (
            <li key={list.id} className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{list.name}</span>
              {price?.effective_price_minor === undefined ? (
                <span className="text-secondary">Loading</span>
              ) : (
                <>
                  <MoneyText
                    minor={price.effective_price_minor}
                    currency={organization.currency}
                  />
                  <Badge tone={price.price_source === "list" ? "info" : "neutral"}>
                    {price.price_source === "list" ? "List price" : "Base price"}
                  </Badge>
                </>
              )}
              <Link to={href}>
                Edit in price list
                <span className="sr-only">{` ${list.name}`}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
