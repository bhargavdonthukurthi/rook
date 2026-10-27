import type { ReactNode } from "react";
import { Button } from "./controls";
import { cn } from "./utils";

export type BulkActionBarProps = {
  /** Number of selected records; the bar renders nothing for 0. */
  count: number;
  /** Bulk action buttons. */
  children?: ReactNode;
  onClear: () => void;
  /** Accessible name of the region. */
  label?: string;
  className?: string;
};

/** Appears while records are selected: "N selected", the bulk actions, and Clear. */
export function BulkActionBar({
  count,
  children,
  onClear,
  label = "Bulk actions",
  className,
}: BulkActionBarProps) {
  if (count < 1) return null;
  return (
    <div
      role="region"
      aria-label={label}
      className={cn("bulk-action-bar", className)}
    >
      <span className="bulk-action-count" aria-live="polite">
        {count} selected
      </span>
      <div className="bulk-action-actions">{children}</div>
      <Button variant="ghost" onClick={onClear}>
        Clear selection
      </Button>
    </div>
  );
}
