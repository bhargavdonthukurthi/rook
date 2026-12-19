import type { ReactNode } from "react";
import { X } from "lucide-react";
import { Button } from "./controls";
import { Select } from "./select";
import { cn } from "./utils";

export type ListView = { id: string; label: string };
export type FilterChip = {
  id: string;
  /** Full visible text, e.g. "Status: Open". */
  label: string;
  onRemove: () => void;
};

export type FilterChipsProps = {
  chips: readonly FilterChip[];
  onClearAll?: () => void;
  className?: string;
};

/** Removable chips for the active list filters. Renders nothing when there are none. */
export function FilterChips({
  chips,
  onClearAll,
  className,
}: FilterChipsProps) {
  if (chips.length === 0) return null;
  return (
    <div className={cn("filter-chips", className)}>
      <ul className="filter-chip-list" aria-label="Active filters">
        {chips.map((chip) => (
          <li key={chip.id} className="filter-chip">
            <span>{chip.label}</span>
            <button
              type="button"
              className="filter-chip-remove"
              aria-label={`Remove filter ${chip.label}`}
              onClick={chip.onRemove}
            >
              <X aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
      {onClearAll && (
        <Button variant="ghost" size="sm" onClick={onClearAll}>
          Clear all
        </Button>
      )}
    </div>
  );
}

export type ListHeaderProps = {
  /** Object icon (20px), decorative. */
  icon?: ReactNode;
  /** Small object label above the title, e.g. "Invoices". */
  objectLabel: string;
  title: string;
  /** Heading level of the title. Default 2: use 1 only when no PageHeader supplies the page h1. */
  headingLevel?: 1 | 2 | 3;
  /** List views (saved filters). A native select is rendered next to the title when provided. */
  views?: readonly ListView[];
  activeView?: string;
  onViewChange?: (viewId: string) => void;
  /** Hide the repeated title when the parent ListPage owns the page heading. */
  showHeading?: boolean;
  /** The single primary action (a Button). */
  primaryAction?: ReactNode;
  /** Secondary actions (ButtonGroup, menu, export). */
  actions?: ReactNode;
  /** Free-form line under the title, e.g. "42 items · Sorted by Date". Polite live region. */
  resultCount?: ReactNode;
  chips?: readonly FilterChip[];
  onClearChips?: () => void;
  className?: string;
};

/**
 * List-view header (design-standard 4.1). Composes into ListPage's `filters`/`metrics` slots:
 * `<ListPage title="…" filters={<ListHeader … />}>`.
 */
export function ListHeader({
  icon,
  objectLabel,
  title,
  headingLevel = 2,
  views,
  activeView,
  onViewChange,
  showHeading = true,
  primaryAction,
  actions,
  resultCount,
  chips = [],
  onClearChips,
  className,
}: ListHeaderProps) {
  const Heading = `h${headingLevel}` as const;
  const viewControl = views && views.length > 0 ? (
    <label className="list-header-views">
      <span className="sr-only">{`${objectLabel} list view`}</span>
      <Select
        value={activeView}
        onChange={(event) => onViewChange?.(event.target.value)}
      >
        {views.map((view) => (
          <option key={view.id} value={view.id}>
            {view.label}
          </option>
        ))}
      </Select>
    </label>
  ) : null;
  if (!showHeading && !viewControl && chips.length === 0 && !primaryAction && !actions &&
    (resultCount === undefined || resultCount === null)) return null;
  return (
    <div className={cn("list-header", className)}>
      <div className="list-header-top">
        {(showHeading || viewControl) && (
          <div className="list-header-title-block">
            {showHeading && (
              <>
                <p className="list-header-object">
                  {icon && (
                    <span className="list-header-icon" aria-hidden="true">
                      {icon}
                    </span>
                  )}
                  {objectLabel}
                </p>
                <div className="list-header-title-row">
                  <Heading className="list-header-title">{title}</Heading>
                  {viewControl}
                </div>
              </>
            )}
            {!showHeading && viewControl}
          </div>
        )}
        {(primaryAction || actions) && (
          <div className="list-header-actions">
            {primaryAction}
            {actions}
          </div>
        )}
      </div>
      {resultCount !== undefined && resultCount !== null && (
        <p className="list-header-count" aria-live="polite">
          {resultCount}
        </p>
      )}
      <FilterChips chips={chips} onClearAll={onClearChips} />
    </div>
  );
}
