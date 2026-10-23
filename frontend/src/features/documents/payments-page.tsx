import { ListPage } from "../../layouts";
import { PaymentsTable } from "./payments-table";

export default function PaymentsPage() {
  return (
    <ListPage
      title="Payments"
      description="View incoming transaction logs, payment methods, and reconcile customer balances."
    >
      <PaymentsTable />
    </ListPage>
  );
}
