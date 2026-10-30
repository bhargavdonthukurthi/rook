import { EmptyState } from "../../design-system";
import { ListPage } from "../../layouts";

/** Placeholder until the customer accounts screens land. */
export default function AccountsPage() {
  return (
    <ListPage title="Customer accounts" description="Credit sales, payments and statements.">
      <EmptyState title="Coming soon" description="Credit sales, payments and statements." />
    </ListPage>
  );
}
