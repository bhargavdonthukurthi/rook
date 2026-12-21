import { useId, useState, type ReactNode } from "react";
import { Button } from "./controls";
import { cn } from "./utils";
import { RecordStatusContext } from "./display";

/** Lightning-style record header: object icon, record name (the page h1), status, actions. */
export type RecordHeaderProps = {
  /** Decorative object icon, e.g. `<FileText />`. */
  icon?: ReactNode;
  /** Small object label above the name, e.g. "Invoice". */
  objectLabel?: string;
  /** Record name. Rendered as the page `h1`. */
  title: string;
  /** Usually a `StatusBadge`. */
  status?: ReactNode;
  /** Primary actions (state-driven by the caller from server transitions). */
  actions?: ReactNode;
  /** Overflow menu (e.g. a `DropdownMenu` trigger). */
  overflow?: ReactNode;
};
export function RecordHeader({
  icon,
  objectLabel,
  title,
  status,
  actions,
  overflow,
}: RecordHeaderProps) {
  return (
    <div className="record-header">
      <div className="record-header-main">
        {icon && (
          <span className="record-header-icon" aria-hidden="true">
            {icon}
          </span>
        )}
        <div className="record-header-heading">
          {objectLabel && <p className="record-header-object">{objectLabel}</p>}
          <div className="record-header-title">
            <h1>{title}</h1>
            {status && <RecordStatusContext.Provider value={true}><span className="record-header-status">{status}</span></RecordStatusContext.Provider>}
          </div>
        </div>
      </div>
      {(actions || overflow) && (
        <div className="record-header-actions">
          {actions}
          {overflow}
        </div>
      )}
    </div>
  );
}

export type HighlightField = {
  label: string;
  value: ReactNode;
  emphasis?: boolean;
  /** Financial values keep digits together and receive their own flexible grid space. */
  kind?: "text" | "financial";
  /** Optional metadata disappears from the summary when blank; it stays in details/editing. */
  omitWhenEmpty?: boolean;
};
export type HighlightsPanelProps = RecordHeaderProps & {
  /** Up to seven key fields; essential financial values are always retained. */
  fields?: HighlightField[];
  className?: string;
};
export const MAX_HIGHLIGHT_FIELDS = 7;
/** Fields still visible on narrow screens before "Show more". */
export const NARROW_HIGHLIGHT_FIELDS = 3;

const isBlank = (value: ReactNode) =>
  value === null || value === undefined || value === false || (typeof value === "string" && value.trim() === "");

export function HighlightsPanel({
  fields = [],
  className,
  ...header
}: HighlightsPanelProps) {
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const candidates = fields.filter((field) => !(field.omitWhenEmpty && isBlank(field.value)));
  let optionalSlots = Math.max(0, MAX_HIGHLIGHT_FIELDS - candidates.filter((field) => field.kind === "financial").length);
  const visible = candidates.filter((field) => field.kind === "financial" || optionalSlots-- > 0);
  const collapsible = visible.some((field, index) => index >= NARROW_HIGHLIGHT_FIELDS && field.kind !== "financial");
  return (
    <section
      className={cn("highlights-panel", className)}
      aria-label={`${header.title} summary`}
      data-expanded={expanded}
    >
      <RecordHeader {...header} />
      {visible.length > 0 && (
        <dl className="highlights-fields" id={listId}>
          {visible.map((field, index) => (
            <div
              key={`${field.label}-${index}`}
              className={cn(
                "highlights-field",
                index >= NARROW_HIGHLIGHT_FIELDS && field.kind !== "financial" && "highlights-field-extra",
              )}
              data-emphasis={field.emphasis || undefined}
              data-financial={field.kind === "financial" || undefined}
            >
              <dt>{field.label}</dt>
              <dd>
                {isBlank(field.value) ? (
                  <>
                    <span aria-hidden="true">{"—"}</span>
                    <span className="sr-only">Not set</span>
                  </>
                ) : (
                  field.value
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {collapsible && (
        <Button
          variant="ghost"
          size="sm"
          className="highlights-toggle"
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={() => setExpanded((open) => !open)}
        >
          {expanded ? "Show less" : "Show more"}
        </Button>
      )}
    </section>
  );
}

/**
 * Shared record-action hierarchy: one contextual primary, a small set of secondary actions,
 * and an overflow supplied by the module's existing `RowActions`.
 */
export function RecordActions({
  primary,
  secondary,
  overflow,
}: {
  primary?: ReactNode;
  secondary?: ReactNode;
  overflow?: ReactNode;
}) {
  return (
    <div className="record-actions">
      {primary && <span className="record-action-primary">{primary}</span>}
      {secondary && <span className="record-action-secondary">{secondary}</span>}
      {overflow}
    </div>
  );
}
