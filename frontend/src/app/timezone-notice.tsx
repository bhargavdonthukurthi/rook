import { useState } from "react";
import { Link } from "react-router-dom";
import { Button, buttonVariants, InlineAlert } from "../design-system";
import { canManage } from "../auth/permissions";
import { browserTimeZone } from "../domain/timezones";
import { useWorkspace } from "./workspace-context";

/** One dismissal per person per organization, kept in this browser only. */
const dismissedKey = (userId: number | null, orgId: number | null) =>
  `solohq-timezone-notice-dismissed:${userId ?? "none"}:${orgId ?? "none"}`;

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
    // Storage can be blocked (private window, site data off); the notice still closes for this visit.
  }
}

/**
 * Shown to owners and admins while the organization timezone is still the default UTC but this device is somewhere
 * else, because daily totals and overdue days follow the organization's timezone, not the device's. `inSettings` is
 * the variant on the settings page itself (no link back to it).
 */
export function TimezoneNotice({ inSettings = false }: { inSettings?: boolean }) {
  const { context, organization, role } = useWorkspace();
  const key = dismissedKey(context.userId, context.orgId);
  const [dismissed, setDismissed] = useState(() => wasDismissed(key));
  const stored = organization.timezone?.trim() || "UTC";
  if (dismissed || !canManage(role) || stored !== "UTC") return null;
  if (browserTimeZone() === "UTC") return null;
  return (
    <section aria-label="Organization timezone">
      <InlineAlert
        tone="warning"
        action={
          <>
            {!inSettings && (
              <Link
                className={buttonVariants({ variant: "primary" })}
                to={`/org/${context.orgId}/settings/profile`}
              >
                Set timezone
              </Link>
            )}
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
        Your organization timezone is UTC. Set it so daily totals match your day.
        {inSettings ? " Choose it under Business details & regional preferences." : ""}
      </InlineAlert>
    </section>
  );
}
