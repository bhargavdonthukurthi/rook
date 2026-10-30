import { EmptyState } from "../../design-system";
import { ListPage } from "../../layouts";

/** Placeholder until the goods held screens land. */
export default function GoodsPage() {
  return (
    <ListPage title="Goods held" description="Goods held for customers.">
      <EmptyState title="Coming soon" description="Goods held for customers." />
    </ListPage>
  );
}
