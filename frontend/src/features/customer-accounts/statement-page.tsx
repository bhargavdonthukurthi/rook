import { EmptyState } from "../../design-system";
import { ListPage } from "../../layouts";

/** Placeholder until the customer statement screens land. */
export default function StatementPage() {
  return (
    <ListPage title="Customer statement" description="Statement of account.">
      <EmptyState title="Coming soon" description="Statement of account." />
    </ListPage>
  );
}
