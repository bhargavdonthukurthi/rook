import { EmptyState } from "../../design-system";
import { ListPage } from "../../layouts";

/** Placeholder until the inventory screens land. */
export default function StockPage() {
  return (
    <ListPage title="Inventory" description="Stock on hand and movements.">
      <EmptyState title="Coming soon" description="Stock on hand and movements." />
    </ListPage>
  );
}
