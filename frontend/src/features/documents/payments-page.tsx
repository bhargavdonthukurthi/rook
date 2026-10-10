import { ListPage } from "../../layouts";
import { PaymentsTable } from "./payments-table";
export default function PaymentsPage() {
  return (
    <ListPage title="Payments">
      <PaymentsTable />
    </ListPage>
  );
}
