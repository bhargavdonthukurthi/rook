import { EmptyState } from "../../design-system";
import { ListPage } from "../../layouts";

/** Placeholder until the item stock screens land. */
export default function ItemStockPage() {
  return (
    <ListPage title="Item stock" description="Stock movements for one item.">
      <EmptyState title="Coming soon" description="Stock movements for one item." />
    </ListPage>
  );
}
