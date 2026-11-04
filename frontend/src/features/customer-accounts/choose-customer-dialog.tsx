import { Dialog } from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import type { AccountRow } from "../../api/accounts";
import { CustomerCombobox } from "./customer-search";

/**
 * The first step of "Record payment" from the customers list (a deep link or the header button): who is paying. The
 * payment dialog itself always has a fixed customer, so this picks one with the same server-searched box as the sale
 * dialog and hands the account row on.
 */
export function ChooseCustomerDialog({
  close,
  onChoose,
}: {
  close: () => void;
  onChoose: (row: AccountRow) => void;
}) {
  const { context, organization } = useWorkspace();
  return (
    <Dialog
      open
      title="Record payment"
      description="Choose the customer who is paying."
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <CustomerCombobox
        aria-label="Customer"
        placeholder="Search customers by name or phone"
        value={null}
        currency={organization.currency}
        clientsHref={`/org/${context.orgId}/clients`}
        onChoose={(choice) => {
          if (choice?.row) onChoose(choice.row);
        }}
      />
    </Dialog>
  );
}
