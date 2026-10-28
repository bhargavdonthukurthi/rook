import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { LoadingState } from "./display";

/** One card holding a few headline figures; use instead of a row of separate stat boxes. */
export function SummaryStrip({
  children,
  label,
}: {
  children: ReactNode;
  /** Accessible name for the group when the figures describe one filtered scope. */
  label?: string;
}) {
  return (
    <div className="summary-strip" role={label ? "group" : undefined} aria-label={label}>
      {children}
    </div>
  );
}

/** One figure in a SummaryStrip: tinted icon, label, big value and one line of context. */
export function SummaryTile({
  label,
  icon: Icon,
  tone = "neutral",
  pending = false,
  value,
  scope,
}: {
  label: string;
  icon: LucideIcon;
  tone?: "info" | "success" | "neutral" | "warning" | "danger";
  pending?: boolean;
  value: ReactNode;
  scope: string;
}) {
  return (
    <section className="summary-tile" aria-label={label}>
      <span className={`summary-tile-icon tone-${tone}`}>
        <Icon aria-hidden="true" />
      </span>
      <div className="summary-tile-body">
        <p className="summary-tile-label">{label}</p>
        {pending ? (
          <LoadingState label={`Loading ${label}`} rows={1} />
        ) : (
          <div className="summary-tile-value">{value}</div>
        )}
        <p className="summary-tile-scope">{scope}</p>
      </div>
    </section>
  );
}
