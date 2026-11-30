import { useWorkspace } from "../../app/workspace-context";
import { canEditNonRetail } from "../../auth/permissions";
import { ForbiddenPage, UnavailablePage } from "../../layouts";
import { PageHeader } from "../../layouts/page-templates";
import { NotificationsSection } from "../settings/activity-sections";

const NOTIFICATION_MODULES = [
  "invoices",
  "quotes",
  "sales",
  "customer_accounts",
  "clients",
] as const;

export default function NotificationsPage() {
  const { context, modules, role } = useWorkspace();
  const returnTo = {
    to: `/org/${context.orgId}`,
    label: "Return to workspace",
  };

  if (!canEditNonRetail(role)) {
    return (
      <ForbiddenPage
        description="Draft review notifications are unavailable for viewer or cashier accounts."
        returnTo={returnTo}
      />
    );
  }

  const anyEnabled = NOTIFICATION_MODULES.some((m) => modules.includes(m));
  if (!anyEnabled) {
    return (
      <UnavailablePage
        description="Enable Clients, Quotes, Invoices, Sales, or Customer Accounts to use notifications."
        returnTo={returnTo}
      />
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Notifications"
        description="Client email & SMS drafts, customer receipts & automated outbox."
      />
      <NotificationsSection />
    </div>
  );
}
