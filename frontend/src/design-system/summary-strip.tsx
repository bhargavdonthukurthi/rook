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
  onSelect,
  pressed,
  selectLabel,
}: {
  label: string;
  icon: LucideIcon;
  tone?: "info" | "success" | "neutral" | "warning" | "danger";
  pending?: boolean;
  value: ReactNode;
  scope: string;
  /** Makes the tile a filter toggle: the whole tile is one button that reports `pressed` with `aria-pressed`. */
  onSelect?: () => void;
  pressed?: boolean;
  /** Accessible name of that button, for example "Show only low stock items". */
  selectLabel?: string;
}) {
  return (
    <section className="summary-tile" aria-label={label}>
      {onSelect && (
        <button
          type="button"
          className="summary-tile-filter"
          aria-pressed={pressed ?? false}
          aria-label={selectLabel ?? `Show only ${label.toLowerCase()}`}
          onClick={onSelect}
        />
      )}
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
