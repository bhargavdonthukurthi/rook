import { useState } from "react";
import { Link } from "react-router-dom";
import { Button, buttonVariants, InlineAlert } from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import { canManage } from "../../auth/permissions";

/** The retail modules; the notice is for organizations that have none of them. */
const RETAIL_MODULES = [
  "price_book",
  "customer_accounts",
  "sales",
  "inventory",
  "goods_ledger",
] as const;

/** One dismissal per person per organization, kept in this browser only. */
const dismissedKey = (userId: number | null, orgId: number | null) =>
  `solohq-retail-notice-dismissed:${userId ?? "none"}:${orgId ?? "none"}`;

function wasDismissed(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function rememberDismissed(key: string) {
  try {
    window.localStorage.setItem(key, "1");
  } catch {
    // Storage can be blocked (private window, site data off); the card still closes for this visit.
  }
}

/**
 * "New: retail tools" card for organizations created before the retail modules existed. Only owners and admins see
 * it, only while no retail module is on, and never for a retail business (its dashboard already is the retail one).
 */
export function NewModulesNotice() {
  const { context, organization, modules, role } = useWorkspace();
  const key = dismissedKey(context.userId, context.orgId);
  const [dismissed, setDismissed] = useState(() => wasDismissed(key));
  if (
    dismissed ||
    !canManage(role) ||
    organization.business_type !== "custom" ||
    RETAIL_MODULES.some((id) => modules.includes(id))
  )
    return null;
  return (
    <section aria-label="New retail tools">
      <InlineAlert
        tone="info"
        title="New: retail tools"
        action={
          <>
            <Link
              className={buttonVariants({ variant: "primary" })}
              to={`/org/${context.orgId}/settings/modules`}
            >
              Choose modules
            </Link>
            <Button
              variant="ghost"
              onClick={() => {
                rememberDismissed(key);
                setDismissed(true);
              }}
            >
              Not now
            </Button>
          </>
        }
      >
        Track items and prices, customer credit statements, sales and stock.
      </InlineAlert>
    </section>
  );
}
