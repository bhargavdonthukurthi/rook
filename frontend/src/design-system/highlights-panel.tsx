import { useId, useState, type ReactNode } from "react";
import { Button } from "./controls";
import { cn } from "./utils";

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
          <h1>{title}</h1>
        </div>
        {status && <span className="record-header-status">{status}</span>}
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

export type HighlightField = { label: string; value: ReactNode; emphasis?: boolean };
export type HighlightsPanelProps = RecordHeaderProps & {
  /** Key fields. Only the first 7 are rendered. */
  fields?: HighlightField[];
  className?: string;
};
export const MAX_HIGHLIGHT_FIELDS = 7;
/** Fields still visible on narrow screens before "Show more". */
export const NARROW_HIGHLIGHT_FIELDS = 3;

const isBlank = (value: ReactNode) =>
  value === null || value === undefined || value === "" || value === false;

export function HighlightsPanel({
  fields = [],
  className,
  ...header
}: HighlightsPanelProps) {
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const visible = fields.slice(0, MAX_HIGHLIGHT_FIELDS);
  const collapsible = visible.length > NARROW_HIGHLIGHT_FIELDS;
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
                index >= NARROW_HIGHLIGHT_FIELDS && "highlights-field-extra",
              )}
              data-emphasis={field.emphasis || undefined}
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
