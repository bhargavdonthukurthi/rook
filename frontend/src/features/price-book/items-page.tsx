import { EmptyState } from "../../design-system";
import { ListPage } from "../../layouts";

/** Placeholder until the price book screens land. */
export default function ItemsPage() {
  return (
    <ListPage title="Price book" description="Items, prices and categories.">
      <EmptyState title="Coming soon" description="Items, prices and categories." />
    </ListPage>
  );
}
